// Rehearsal of the upgrade on a copy of the LIVE pool: all accounts of the program are read from mainnet, the upgrade itself is a real one, with a break in the middle.
// Then the services that are on the server now (another folder) and the new ones work with the new program, notes made before the upgrade are spent, and the old code is put back.
// Nothing is sent to mainnet.
//   node scripts/upgrade-live.ts <new zqash.so> <old zqash.so> <folder with the released code> <account key with old notes>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { vaultAddress } from "../../packages/account/src/index.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { Rpc, RpcChain, decodeChunk, poolConfig, type FeedIndex, type PoolFile } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep } from "../src/log.ts";
import { say, send, sol } from "./_common.ts";

const [so, oldSo, released, oldAccount] = process.argv.slice(2) as [string, string, string, string];
if (!oldAccount) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/upgrade-live"), keys = join(run, "keys"), accounts = join(run, "accounts"), LOCAL = "http://127.0.0.1:8899", FEED = "http://127.0.0.1:8761", RELAY = "http://127.0.0.1:8760";
rmSync(run, { recursive: true, force: true });
for (const d of [keys, accounts, join(run, "logs"), join(run, "data/feed")]) mkdirSync(d, { recursive: true });
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex"), key = (n: string) => loadKey(join(keys, n + ".json")), [bank, authority, relayer, user] = [key("bank"), key("authority"), key("relayer"), key("user")];
const poolPath = join(root, "deploy/pool.mainnet.json"), real = JSON.parse(readFileSync(poolPath, "utf8")) as PoolFile, pool = poolConfig(real);
const mainnet = new Rpc(["https://api.mainnet.solana.com", "https://api.mainnet-beta.solana.com"], { paceMs: 400 });

// 1. Everything the program owns, and the vaults.
const mine = await mainnet.call<{ pubkey: string; account: { lamports: number; owner: string; data: [string, string] } }[]>("getProgramAccounts", [real.program, { encoding: "base64", commitment: "finalized" }]), sol1 = vaultAddress(pool, 1).toBase58(), more = [sol1, vaultAddress(pool, 2).toBase58(), real.mints[0]!];
const r = await mainnet.call("getMultipleAccounts", [more, { encoding: "base64", commitment: "finalized" }]), all = [...mine, ...more.map((pubkey, i) => ({ pubkey, account: r.value[i] }))];
const before = new Map<string, string>();
for (const { pubkey, account: x } of all) {
  const n = Buffer.from(x.data[0], "base64").length;
  // The minimum balance is higher on a local node: the SOL vault gets the difference, the others are filled up.
  writeFileSync(join(accounts, pubkey + ".json"), JSON.stringify({ pubkey, account: { ...x, executable: false, rentEpoch: 0, space: n, lamports: pubkey === sol1 ? x.lamports + 890_880 - 329_600 : Math.max(x.lamports, (n + 128) * 6960) } }));
  before.set(pubkey, x.data[0]);
}
const remote = "https://relay.zqash.xyz/main/feed", folder = join(run, "data/feed"), index = (await (await fetch(remote + "/index.json")).json()) as FeedIndex, known = new Set<string>();
for (let n = 0; n * index.size < index.count; n++) {
  const name = String(n).padStart(6, "0") + ".json", b = new Uint8Array(await (await fetch(`${remote}/${name}`)).arrayBuffer());
  writeFileSync(join(folder, name), b);
  for (const e of decodeChunk(b)) known.add(e.signature);
}
writeFileSync(join(folder, "index.json"), JSON.stringify(index));

// 2. The node with the old program, then the upgrade by the same script as on mainnet.
const children: ChildProcess[] = [];
process.on("exit", () => children.forEach((c) => c.kill("SIGKILL")));
const start = (name: string, cmd: string, args: string[], env = {}, cwd = root) => {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }), out = createWriteStream(join(run, "logs", name + ".log"), { flags: "a" });
  p.stdout!.pipe(out, { end: false });
  p.stderr!.pipe(out, { end: false });
  children.push(p);
  return p;
};
start("validator", "solana-test-validator", ["--reset", "--quiet", "--ledger", join(run, "ledger"), "--account-dir", accounts, "--mint", bank.publicKey.toBase58(), "--upgradeable-program", real.program, oldSo, authority.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -30, () => false)); i++, await sleep(500)) if (i > 200) throw new Error("the node did not start");
const give = (to: PublicKey, x: bigint) => send(chain, "fund " + sol(x), [bank], [SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: to, lamports: x })]);
await give(authority.publicKey, 3_000_000_000n);
await give(relayer.publicKey, 3_000_000_000n);
await give(user.publicKey, 1_000_000_000n);
const h0 = await poolHealth(chain, pool);
say(`COPY of the live pool: ${mine.length} accounts of the program, ${index.count} events, owes ${sol(h0.assets[0]!.total)}, root number ${h0.rootSeq}`);
const file = join(run, "pool.json"), genesis = await chain.rpc.call<string>("getGenesisHash");
// The network name stays: keys of the account and the context of a proof depend on it.
writeFileSync(file, JSON.stringify({ ...real, genesis }));
const same = async (name: string) => {
  const list = [...before.keys()].map((k) => new PublicKey(k)), now = [...(await chain.accounts(list.slice(0, 100))), ...(await chain.accounts(list.slice(100)))];
  [...before.entries()].forEach(([k, d], i) => assert.equal(Buffer.from(now[i]!.data).toString("base64"), d, `${name}: ${k} has changed`));
  say(`${name}: all ${before.size} accounts are byte for byte as before`);
};
const upgrade = (buffer: string, from: string, to: string) => spawnSync("bash", ["scripts/upgrade-program.sh", LOCAL, real.program, join(keys, "authority.json"), join(keys, buffer), sha(from), sha(to), to], { cwd: root, encoding: "utf8", env: { ...process.env, ZQASH_PRIORITY: "20000" } });
const log = openSync(join(run, "logs/first.log"), "w"), first = spawn("bash", ["scripts/upgrade-program.sh", LOCAL, real.program, join(keys, "authority.json"), join(keys, "buffer.json"), sha(oldSo), sha(so), so], { cwd: root, detached: true, stdio: ["ignore", log, log] });
// The buffer is there and only a part of the code is in it.
for (let i = 0; first.exitCode === null && i < 400; i++, await sleep(50)) {
  if (!existsSync(join(keys, "buffer.json"))) continue;
  const [b] = await chain.accounts([key("buffer").publicKey]);
  if (b && b.data.subarray(37).some((x) => x)) break;
}
assert.equal(first.exitCode, null, readFileSync(join(run, "logs/first.log"), "utf8"));
process.kill(-first.pid!, "SIGKILL");
await sleep(1500);
const half = spawnSync("solana", ["program", "show", "-u", LOCAL, "--buffers", "--buffer-authority", authority.publicKey.toBase58()], { encoding: "utf8" }).stdout.trim();
say("BREAK in the middle, buffers:", half.split("\n").slice(-1)[0]!);
await same("after the break");
const up = upgrade("buffer.json", oldSo, so);
console.log((up.stdout + up.stderr).replace(/^/gm, "    "));
assert.equal(up.status, 0);
const left = spawnSync("solana", ["program", "show", "-u", LOCAL, "--buffers", "--buffer-authority", authority.publicKey.toBase58()], { encoding: "utf8" }).stdout.trim().split("\n").slice(2);
assert.deepEqual(left, [], "a buffer is left");
await same("AFTER THE UPGRADE");

// 3. The services of the server and the new ones.
createServer(async (q, r) => {
  const parts: Buffer[] = [];
  for await (const c of q) parts.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(parts).toString());
  if (known.has(body.params?.[1]?.until)) delete body.params[1].until;
  r.writeHead(200, { "content-type": "application/json" }).end(await (await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).text());
}).listen(8897, "127.0.0.1");
async function path(name: string, where: string, env = {}) {
  const e = { ZQASH_POOL: file, ZQASH_DATA: join(run, "data"), ZQASH_RPC: LOCAL, ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, "relayer.json"), ZQASH_FEED_URL: FEED, ZQASH_FEED_PORT: "8761", ZQASH_RELAY_PORT: "8760", ZQASH_POLL_MS: "1000", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_PARALLEL: "1", ZQASH_PRIORITY: "20000", ...env };
  const on = ["indexer", "relayer"].map((n) => start(name + "-" + n, process.execPath, [join(where, "src/bin", n + ".ts")], { ...e, ...(n === "indexer" && { ZQASH_RPC: "http://127.0.0.1:8897" }) }, where));
  while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false)) || !(await fetch(FEED + "/index.json").then((r) => r.ok, () => false))) await sleep(500);
  for (const [who, args] of [["a new account", [join(run, name + "-account.json"), join(keys, "user.json"), "30000000"]], ["notes from before the upgrade", [oldAccount, join(keys, "user.json"), "0"]]] as const) {
    say(`${name}: ${who}`);
    // Not spawnSync: this process answers the indexer.
    const p = spawn(process.execPath, [join(where, "scripts/small.ts"), LOCAL, file, RELAY, ...args], { cwd: where, env: { ...process.env, ZQASH_FEED_URL: FEED } });
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => String(d).includes("bigint") || process.stdout.write(String(d).replace(/^(?=.)/gm, "    ")));
    assert.equal(await new Promise((ok) => p.on("exit", ok)), 0, name + ": " + who);
  }
  await Promise.all(on.map((p) => new Promise((ok) => (p.once("exit", ok), p.kill("SIGTERM")))));
  const h = await poolHealth(chain, pool);
  h.assets.forEach((x, i) => assert.ok(h.vaults[i]! >= x.total + x.fees, "the pool owes more than it has"));
  say(`${name}: PASSED, the pool owes ${sol(h.assets[0]!.total)} and has ${sol(h.vaults[0]!)}`);
}
await path("services of the server", join(released, "services"));
await path("new services", root, { ZQASH_FEE_TAKE: "3000000", ZQASH_FEE_ORDER: "3000000", ZQASH_ORDERS: join(run, "data/orders.sqlite") });

// 4. The way back.
const back = upgrade("buffer-back.json", so, oldSo);
console.log((back.stdout + back.stderr).replace(/^/gm, "    "));
assert.equal(back.status, 0);
await path("ROLLBACK, services of the server", join(released, "services"));
say("REHEARSAL PASSED, nothing was sent to mainnet");
process.exit(0);
