// Rehearsal of the mainnet installation on a local node with the features of mainnet and a copy of the real ZEC mint. Nothing is sent to mainnet.
// The same scripts as for the real one: install-program.sh, provision.ts, cheat.ts, pool-admin.ts, collect.ts, close-program.ts, the same service settings.
//   node scripts/rehearsal.ts <expected sha256> [--stay]     --stay: keep everything running after the user path, for the site
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { AccountLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AccountKey, SOL, ZEC, exportKeyFile } from "../../packages/account/src/index.ts";
import { ZEC_MINT } from "../../packages/swap/src/index.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { Rpc, RpcChain, poolConfig } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep } from "../src/log.ts";
import { curveAddress } from "../tiers/pump.ts";
import { finish, openAccount, readPoolFile, say, send, sol, tokenAmount, wallet } from "./_common.ts";

const [sha, ...flags] = process.argv.slice(2);
if (!sha) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/rehearsal"), keys = join(run, "keys"), logs = join(run, "logs"), data = join(run, "data"), accounts = join(run, "accounts"), PORT = Number(process.env.ZQASH_LOCAL_PORT ?? 8899), LOCAL = `http://127.0.0.1:${PORT}`, RELAY = "http://127.0.0.1:8760", FEED = "http://127.0.0.1:8761";
rmSync(run, { recursive: true, force: true });
for (const d of [keys, logs, data, accounts]) mkdirSync(d, { recursive: true });
const key = (n: string) => loadKey(join(keys, n + ".json")), [deployer, relayer, filler, user, main0] = [key("mainnet-deployer"), key("mainnet-relayer"), key("mainnet-filler"), key("mainnet-user"), key("mainnet-background/main-0")] as [Keypair, Keypair, Keypair, Keypair, Keypair], bank = Keypair.generate(), signer = key("mainnet-fee-signer"), program = key("mainnet-program");
writeFileSync(join(keys, "mainnet-background/account-key.json"), exportKeyFile(AccountKey.generate()));
writeFileSync(join(keys, "user-account.json"), exportKeyFile(AccountKey.generate()));

const real = new RpcChain(new Rpc(["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"], { paceMs: 300 })), [m] = await real.accounts([ZEC_MINT]);
const put = (k: string, lamports: number, d: Uint8Array) => writeFileSync(join(accounts, k + ".json"), JSON.stringify({ pubkey: k, account: { lamports, data: [Buffer.from(d).toString("base64"), "base64"], owner: TOKEN_PROGRAM_ID.toBase58(), executable: false, rentEpoch: 0, space: d.length } }));
put(ZEC_MINT.toBase58(), 10_000_000, m!.data);
/** More mints to copy, with their pump.fun curves: ZQASH_COPY_MINTS=<address,address>. */
for (const k of (process.env.ZQASH_COPY_MINTS ?? "").split(",").filter(Boolean)) for (const a of [k, curveAddress(k)]) {
  const [x] = await real.accounts([a]);
  if (x) writeFileSync(join(accounts, a + ".json"), JSON.stringify({ pubkey: a, account: { lamports: 1_000_000_000, data: [Buffer.from(x.data).toString("base64"), "base64"], owner: x.owner, executable: false, rentEpoch: 0, space: x.data.length } }));
}
/** Ready account files, for example a snapshot of a Jupiter route: ZQASH_EXTRA_ACCOUNTS=<folder>. */
if (process.env.ZQASH_EXTRA_ACCOUNTS) for (const n of readdirSync(process.env.ZQASH_EXTRA_ACCOUNTS)) copyFileSync(join(process.env.ZQASH_EXTRA_ACCOUNTS, n), join(accounts, n));
for (const k of [user, main0]) {
  const d = Buffer.alloc(165);
  AccountLayout.encode({ mint: ZEC_MINT, owner: k.publicKey, amount: 600_000_000n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  put(getAssociatedTokenAddressSync(ZEC_MINT, k.publicKey).toBase58(), 2_039_280, d);
}
const children: ChildProcess[] = [];
process.on("exit", () => children.forEach((p) => p.kill("SIGKILL")));
const start = (name: string, cmd: string, args: string[], env = {}) => {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }), out = createWriteStream(join(logs, name + ".log"), { flags: "a" });
  p.stdout!.pipe(out, { end: false });
  p.stderr!.pipe(out, { end: false });
  children.push(p);
  return p;
};
start("validator", "solana-test-validator", ["--reset", "--quiet", "--rpc-port", String(PORT), "--faucet-port", String(PORT + 11), "--gossip-port", String(PORT + 21), "--dynamic-port-range", `${PORT + 100}-${PORT + 140}`, "--limit-ledger-size", "10000000", "--ledger", join(run, "ledger"), "--account-dir", accounts, "--clone-feature-set", "--url", "https://api.mainnet-beta.solana.com", "--mint", bank.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -30, () => false)); i++, await sleep(1000)) if (i > 120) throw new Error("the node did not start, see " + logs);
/** A child command blocks this process and idle connections die meanwhile: the first request after it may fail. */
const again = async <T>(f: () => Promise<T>): Promise<T> => { for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i > 3) throw e; await sleep(500); } };
const tool = (cmd: string, args: string[], env = {}, want = 0) => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", env: { ...process.env, ZQASH_FEED_URL: FEED, ...env } }), text = (r.stdout + r.stderr).split("\n").filter((l) => l && !l.includes("bigint")).join("\n");
  console.log(text.replace(/^/gm, "    "));
  assert.equal(r.status, want, `${args[0]}: exit ${r.status}`);
  return text;
};
const give = (to: PublicKey, lamports: bigint) => send(chain, `fund ${to.toBase58().slice(0, 6)} ${sol(lamports)}`, [bank], [SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: to, lamports })]);
const balance = (k: Keypair) => chain.balance(k.publicKey.toBase58());

// 1. The program. The payer has ONE rent and a little more: if the installation needed two, it would fail here.
const so = join(root, "../program/target/mainnet/zqash.so"), one = BigInt(await chain.rent(statSync(so).size + 45)), purse = one + 30_000_000n;
say(`rent of an empty account: ${sol(await chain.rent(0))} on this node, ${sol(await real.rent(0))} on mainnet`);
await give(deployer.publicKey, purse);
tool("bash", ["scripts/install-program.sh", LOCAL, keys, "mainnet", sha], { ZQASH_PRIORITY: "20000" });
say(`INSTALLED with one rent: had ${sol(purse)}, program data ${sol(one)}, left ${sol(await balance(deployer))}`);

// 2. The pool with the mainnet settings.
await give(deployer.publicKey, 1_000_000_000n);
const id = program.publicKey.toBase58();
tool(process.execPath, ["scripts/provision.ts", LOCAL, "localnet", id, join(keys, "mainnet-deployer.json"), join(run, "pool.json"), "0", ZEC_MINT.toBase58()], { ZQASH_SETTINGS_FILE: join(root, "scripts/mainnet-pool.json"), ZQASH_FEE_SIGNER: signer.publicKey.toBase58(), ZQASH_PRIORITY: "20000" });
const file = readPoolFile(join(run, "pool.json")), pool = poolConfig(file), p0 = await poolHealth(chain, pool);
assert.deepEqual([file.params, p0.paused, p0.feeBps, p0.assets.map((a) => [a.mint, a.cap])], [3, false, 20, [["11111111111111111111111111111111", 50_000_000_000n], [ZEC_MINT.toBase58(), 400_000_000n]]]);
assert.deepEqual([p0.admin, p0.treasury, p0.feeSigner], [deployer.publicKey.toBase58(), deployer.publicKey.toBase58(), signer.publicKey.toBase58()]);

// 3. Services with the settings of the server: one rent deposit, priority 20 000.
const deposit = BigInt(await chain.rent(94_064));
await give(relayer.publicKey, deposit + 60_000_000n);
await give(filler.publicKey, 30_000_000n);
await give(user.publicKey, 3_500_000_000n);
const env = {
  ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: data, ZQASH_RPC: LOCAL, ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, "mainnet-relayer.json"), ZQASH_FILLER_KEY: join(keys, "mainnet-filler.json"), ZQASH_FEED_URL: FEED, ZQASH_RELAY_URL: RELAY,
  ZQASH_FEED_PORT: "8761", ZQASH_RELAY_PORT: "8760", ZQASH_POLL_MS: "1000", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_PARALLEL: "1", ZQASH_PRIORITY: "20000", ZQASH_SWAP: "jupiter", ZQASH_FILL_KEEP: "100000",
};
const service = (n: string) => start(n, process.execPath, [join(root, "src/bin", n + ".ts")], env);
service("indexer");
const relayerProcess = service("relayer"), fillerProcess = service("filler");
while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false)) || !existsSync(join(data, "feed/index.json"))) await sleep(500);
process.env.ZQASH_FEED_URL = FEED;

// 4. The user path.
const me = wallet(user), a = await openAccount(join(keys, "user-account.json"), file, chain, RELAY);
await finish(a, "deposit 0.3 SOL", await a.deposit(SOL, 300_000_000n, me.address), me);
const issue = await finish(a, "fresh wallet 0.1 SOL", await a.issue(SOL, 100_000_000n)), w = a.wallets[0]!, fresh = Keypair.fromSecretKey(a.walletKey(w.index).secretKey);
const shown = JSON.stringify(await chain.rpc.call("getTransaction", [issue.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]));
assert.ok(shown.includes(w.address) && !shown.includes(me.address), "the main wallet is not in the issue");
await send(chain, "the fresh wallet spends", [fresh], [SystemProgram.transfer({ fromPubkey: fresh.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 5_000_000 })]);
await finish(a, "send it back", await a.sendBack(w.index));
await finish(a, "deposit 0.05 ZEC", await a.deposit(ZEC, 5_000_000n, me.address), me);
const zecTo = Keypair.generate().publicKey;
await finish(a, "withdraw 0.01 ZEC", await a.withdraw(ZEC, 1_000_000n, zecTo.toBase58()));
assert.equal(tokenAmount((await chain.accounts([getAssociatedTokenAddressSync(ZEC_MINT, zecTo)]))[0]!.data), 1_000_000n);
// The limit of the program itself: 4 ZEC in the pool.
const over = await a.deposit(ZEC, 420_000_000n, me.address);
await a.tick(me).catch(() => {});
assert.match(a.operations.find((o) => o.id === over)!.error ?? "", /0x6c/, "above the pool limit: error 108");
say("a deposit above the pool limit is rejected, error 108");

// 5. Ten requests at once with one rent deposit.
{
  const people = [];
  for (let i = 0; i < 10; i++) {
    const k = key("queue-wallet-" + i), path = join(keys, `queue-${i}.json`);
    writeFileSync(path, exportKeyFile(AccountKey.generate()));
    await give(k.publicKey, 120_000_000n);
    const acc = await openAccount(path, file, chain, RELAY);
    await finish(acc, "queue deposit", await acc.deposit(SOL, 100_000_000n, k.publicKey.toBase58()), wallet(k));
    people.push({ acc, places: [] as string[], id: "", at: 0 });
  }
  const before = await balance(relayer), from = Date.now();
  let lowest = before;
  for (const x of people) x.id = await x.acc.withdraw(SOL, 90_000_000n, Keypair.generate().publicKey.toBase58());
  while (people.some((x) => !x.at)) {
    const now = await balance(relayer);
    if (now < lowest) lowest = now;
    await Promise.all(people.filter((x) => !x.at).map(async (x) => {
      await x.acc.tick().catch(() => {});
      const o = x.acc.operations.find((y) => y.id === x.id)! as any, q = o.queue && o.state === "sent" ? `${o.queue.ahead}/${o.queue.wait}s` : "";
      if (q && x.places.at(-1) !== q) x.places.push(q);
      if (o.state === "done") x.at = Math.round((Date.now() - from) / 1000);
    }));
    if (Date.now() - from > 900_000) throw new Error("the queue is stuck");
    await sleep(500);
  }
  people.forEach((x, i) => say(`  request ${i + 1}: done at ${x.at} s, places seen ${x.places.join(" ") || "none"}`));
  for (const x of people) for (let i = 1; i < x.places.length; i++) assert.ok(parseInt(x.places[i]!) <= parseInt(x.places[i - 1]!), "the place never grows");
  await sleep(2000);
  const got = ((await balance(relayer)) - before) / 10n, extra = 2n * BigInt((await chain.rent(0)) - (await real.rent(0)));
  say(`QUEUE of 10: ${Math.round((Date.now() - from) / 1000)} s, at most ${sol(before - lowest)} locked (one deposit is ${sol(deposit)}); the relayer per operation: ${got} lamports here, ${got + extra} with mainnet rent`);
  assert.ok(before - lowest < (deposit * 3n) / 2n, "one deposit at a time");
  assert.ok(got + extra > 0n, "the fee covers gas with priority");
}
// 6. Attempts to cheat, past our relayer.
await give(deployer.publicKey, deposit);
tool(process.execPath, ["scripts/cheat.ts", LOCAL, join(run, "pool.json"), RELAY, join(keys, "user-account.json"), join(keys, "mainnet-deployer.json"), "50000000", user.publicKey.toBase58()], { ZQASH_PRIORITY: "20000" });
if (flags.includes("--stay")) {
  say("STAY: node", LOCAL, "relay", RELAY, "feed", FEED);
  await new Promise((r) => setTimeout(r, 2 ** 31 - 1));
}

// 7. Bringing our money home while there are other people in the pool, then without them.
await give(main0.publicKey, 400_000_000n);
const b = await openAccount(join(keys, "mainnet-background/account-key.json"), file, chain, RELAY), bw = wallet(main0);
await finish(b, "our deposit", await b.deposit(SOL, 250_000_000n, bw.address), bw);
await finish(b, "our ZEC", await b.deposit(ZEC, 2_000_000n, bw.address), bw);
await finish(b, "our fresh wallet", await b.issue(SOL, 60_000_000n));
const collect = (cmd: string, ...more: string[]) => tool(process.execPath, ["scripts/collect.ts", cmd, LOCAL, join(run, "pool.json"), RELAY, keys, "mainnet", deployer.publicKey.toBase58(), ...more]);
await finish(a, "somebody else in the pool", await a.deposit(SOL, 200_000_000n, me.address), me);
const others = async () => (await again(() => a.tick()), [a.balance(SOL).total, a.balance(ZEC).total].join()), was = await others(), held = await balance(relayer);
collect("notes");
collect("notes", "--go");
collect("wallets", "--go");
assert.equal(await others(), was, "money of others is untouched");
// Rent is higher here than on mainnet: every operation costs the relayer a little. Its wallet as a whole must stay.
assert.ok((await balance(relayer)) >= held - 5_000_000n, "the relayer keeps working for them");
assert.equal(await balance(main0), 0n);
const close = (want: number, ...more: string[]) => tool(process.execPath, ["scripts/close-program.ts", LOCAL, join(run, "pool.json"), keys, "mainnet", ...more], {}, want);
close(1, "--forever=" + id);
say("closing with money of others inside: refused");
tool(process.execPath, ["scripts/pool-admin.ts", LOCAL, join(run, "pool.json"), join(keys, "mainnet-deployer.json"), "pause"]);
const blocked = await a.deposit(SOL, 100_000_000n, me.address);
await a.tick(me).catch(() => {});
assert.match(a.operations.find((o) => o.id === blocked)!.error ?? "", /0x6b/);
say("PAUSE: a deposit is rejected with error 107, withdrawals go on:");
// Others leave by themselves, to the last unit: the amount is chosen so that nothing is left after the relay fee.
const leave = async (x: typeof a) => { for (const asset of [SOL, ZEC]) for (let v; (v = await again(() => x.maxSpend(asset))) >= (asset === SOL ? 1_000_000n : 1n); ) await finish(x, "others leave", await again(() => x.withdraw(asset, v, me.address))); };
await leave(a);
for (let i = 0; i < 10; i++) await leave(await again(() => openAccount(join(keys, `queue-${i}.json`), file, chain, RELAY)));
collect("notes", "--go");
await Promise.all([relayerProcess, fillerProcess].map((p) => new Promise((ok) => (p.once("exit", ok), p.kill("SIGTERM")))));
const last = await poolHealth(chain, pool);
say("the pool owes at the end:", last.assets.map((x) => x.total).join(" and "));
collect("wallets", "--go");
if (last.assets.every((x) => x.total === 0n)) {
  close(0);
  close(0, "--forever=" + id);
} else close(1, "--forever=" + id);
say("REHEARSAL PASSED");
process.exit(0);
