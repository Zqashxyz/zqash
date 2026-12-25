// Drops on a mainnet FORK: nothing is sent to mainnet, we only read from it. The swap goes through the real Jupiter program and real pools,
// the token is a live pump.fun coin (Token-2022), our program is the mainnet build with the mainnet limits. The treasury and the holders are test keys made here.
//   node scripts/drops-fork.ts <CA> <program target folder> <caddy> [--stay]
// One holder is left for the browser (web/test/drops.mjs): the script waits until it signs up on http://127.0.0.1:9481.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Account, AccountKey, MemoryStore, ZEC, dropAddress, isFinal, utf8, view } from "../../packages/account/src/index.ts";
import { JUPITER, ZEC_MINT } from "../../packages/swap/src/index.ts";
import { DEFAULTS, type Settings } from "../admin/settings.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { joinText } from "../drops/text.ts";
import { loadKey, writeAtomic } from "../src/config.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";
import { curveAddress } from "../tiers/pump.ts";

const [CA, target, caddy, stay] = process.argv.slice(2) as [string, string, string, string?];
if (!caddy) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/drops"), keys = join(run, "keys"), accounts = join(run, "accounts"), data = join(run, "data"), logs = join(run, "logs"), panel = join(run, "panel"), LOCAL = "http://127.0.0.1:8899", SITE = "http://127.0.0.1:9481", LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const DEXES = "Raydium CLMM,Whirlpool,Meteora DLMM", FIRST = 2_000_000_000n, SECOND = 1_000_000_000n, HOLDERS = 30, ZEC_FIRST = 10_000_000n, ZEC_LATER = 8_000_000n;
rmSync(run, { recursive: true, force: true });
for (const d of [keys, accounts, logs, data, panel]) mkdirSync(d, { recursive: true });
const report: string[] = [], say = (...x: unknown[]) => {
  report.push(`${new Date().toISOString().slice(11, 19)} ${x.join(" ")}`);
  console.log(report.at(-1));
  writeFileSync(join(run, "report.txt"), report.join("\n") + "\n");
};
const key = (n: string) => loadKey(join(keys, n + ".json")), bank = key("bank"), relayer = key("relayer"), treasury = key("treasury"), holders = Array.from({ length: HOLDERS }, (_, i) => key("holder-" + i));
const sol = (x: bigint | string) => Number(x) / 1e9 + " SOL", zec = (x: bigint | string) => Number(x) / 1e8 + " ZEC";

// 1. Routes of the real Jupiter for the two sums, and a snapshot of everything they touch.
const mainnet = new Rpc((process.env.ZQASH_MAINNET_RPC ?? "https://api.mainnet.solana.com,https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com").split(","), { paceMs: 400 }), recorded = new Map<string, { quote: any; swap: any }>(), wanted = new Set([ZEC_MINT.toBase58(), CA, curveAddress(CA)]);
for (const amount of [FIRST, SECOND]) {
  const q = (await (await fetch(`${JUPITER}/quote?inputMint=${NATIVE_MINT}&outputMint=${ZEC_MINT}&amount=${amount}&slippageBps=50&maxAccounts=36&dexes=${encodeURIComponent(DEXES)}`)).json()) as any;
  assert.ok(q.outAmount, JSON.stringify(q));
  await sleep(1200);
  const swap = (await (await fetch(`${JUPITER}/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: treasury.publicKey.toBase58(), wrapAndUnwrapSol: false }) })).json()) as any;
  assert.ok(swap.swapInstruction, JSON.stringify(swap));
  await sleep(1200);
  recorded.set(String(amount), { quote: q, swap });
  for (const k of [...swap.addressLookupTableAddresses, ...[...swap.setupInstructions, swap.swapInstruction].flatMap((i: any) => [i.programId, ...i.accounts.map((a: any) => a.pubkey)])]) wanted.add(k);
  say(`Jupiter: ${sol(amount)} = ${zec(q.outAmount)}, route ${q.routePlan.map((r: any) => r.swapInfo.label).join(" and ")}`);
}
const own = new Set([treasury.publicKey, ...[...wanted].map((m) => getAssociatedTokenAddressSync(new PublicKey(m), treasury.publicKey, true))].map(String));
const store = (k: string, a: { lamports: number; data: Buffer; owner: string; executable?: boolean }) => writeFileSync(join(accounts, k + ".json"), JSON.stringify({ pubkey: k, account: { ...a, data: [a.data.toString("base64"), "base64"], executable: a.executable ?? false, rentEpoch: 0, space: a.data.length } }));
let saved = 0;
async function snapshot(list: string[]) {
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50), r = await mainnet.call("getMultipleAccounts", [part, { encoding: "base64" }]), more: string[] = [];
    for (const [n, k] of part.entries()) {
      const a = r.value[n];
      if (!a || own.has(k) || k.startsWith("Sysvar") || a.owner.startsWith("NativeLoader") || (a.executable && a.owner !== LOADER) || [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((p) => p.toBase58() === k)) continue;
      const d = Buffer.from(a.data[0], "base64");
      if (a.owner === LOADER && a.executable) more.push(new PublicKey(d.subarray(4, 36)).toBase58());
      // Mainnet slots are in the future for a new node.
      if (a.owner === LOADER && !a.executable) d.writeBigUInt64LE(0n, 4);
      if (a.owner === "AddressLookupTab1e1111111111111111111111111") (d.writeBigUInt64LE(0n, 12), (d[20] = 0));
      const wsol = a.owner === TOKEN_PROGRAM_ID.toBase58() && d.length === 165 && new PublicKey(d.subarray(0, 32)).equals(NATIVE_MINT);
      store(k, { ...a, data: d, lamports: wsol ? a.lamports : Math.max(a.lamports, (d.length + 128) * 6960) });
      saved++;
    }
    if (more.length) await snapshot(more);
  }
}
await snapshot([...wanted]);
const mint = JSON.parse(readFileSync(join(accounts, CA + ".json"), "utf8")).account, decimals = Buffer.from(mint.data[0], "base64")[44]!;
assert.equal(mint.owner, TOKEN_2022_PROGRAM_ID.toBase58(), "the coin must be Token-2022");
const price = Number(((await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${CA}`)).json()) as any)[CA].usdPrice);
// From $25 to $5000, and one with $12: drawn in account files before the node starts.
const worth = (i: number) => (i === HOLDERS - 1 ? 12 : i === 0 ? 1500 : Math.round(25 * 200 ** (i / HOLDERS)));
holders.forEach((h, i) => {
  const d = Buffer.alloc(170), CA_KEY = new PublicKey(CA);
  AccountLayout.encode({ mint: CA_KEY, owner: h.publicKey, amount: BigInt(Math.round((worth(i) / price) * 10 ** decimals)), delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  d.set([2, 7, 0, 0, 0], 165);
  store(getAssociatedTokenAddressSync(CA_KEY, h.publicKey, true, TOKEN_2022_PROGRAM_ID).toBase58(), { lamports: 2_100_000, data: d, owner: TOKEN_2022_PROGRAM_ID.toBase58() });
});
// ZEC to send by hand, like the creator fee of a coin paired with ZEC.
const bankZec = Buffer.alloc(165);
AccountLayout.encode({ mint: ZEC_MINT, owner: bank.publicKey, amount: 100_000_000n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, bankZec);
store(getAssociatedTokenAddressSync(ZEC_MINT, bank.publicKey).toBase58(), { lamports: 2_100_000, data: bankZec, owner: TOKEN_PROGRAM_ID.toBase58() });
say(`FORK, not mainnet: accounts ${saved}, coin ${CA} (Token-2022, $${price})`);

// 2. The node, our program in the mainnet build, a pool with the mainnet limits.
const children: ChildProcess[] = [];
process.on("exit", () => children.forEach((c) => c.kill("SIGKILL")));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(1));
const start = (name: string, cmd: string, args: string[], env = {}) => {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }), out = createWriteStream(join(logs, name + ".log"), { flags: "a" });
  p.stdout!.pipe(out, { end: false });
  p.stderr!.pipe(out, { end: false });
  children.push(p);
  return p;
};
const must = (cmd: string, args: string[], env = {}, input?: string, cwd = root) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, ...(input !== undefined && { input }) });
  assert.equal(r.status, 0, `${cmd} ${args[0]}: ${r.stderr.slice(-1500)}${r.stdout.slice(-1500)}`);
  return r.stdout;
};
const id = must("solana", ["address", "-k", join(resolve(target), "mainnet/zqash-keypair.json")]).trim();
start("validator", "solana-test-validator", ["--reset", "--quiet", "--limit-ledger-size", "10000000", "--ledger", join(run, "ledger"), "--bpf-program", id, join(resolve(target), "mainnet/zqash.so"), "--account-dir", accounts, "--mint", bank.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -31, () => false)); i++, await sleep(500)) if (i > 200) throw new Error("the node did not start, see " + logs);
must(process.execPath, ["scripts/provision.ts", LOCAL, "localnet", id, join(keys, "bank.json"), join(run, "pool.json"), "0", ZEC_MINT.toBase58()], { ZQASH_PARAMS: "3", ZQASH_SETTINGS_FILE: join(root, "scripts/mainnet-pool.json") });
const file = JSON.parse(readFileSync(join(run, "pool.json"), "utf8")) as PoolFile, pool = poolConfig(file), scope = { cluster: pool.cluster, pool: pool.pool.toBytes() };
// Named mainnet for the services: prices come from the live market.
writeFileSync(join(run, "pool.main.json"), JSON.stringify({ ...file, cluster: "mainnet" }));
const give = async (to: PublicKey, lamports: bigint) => assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), [bank], [SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: to, lamports })])), "ok");
const giveZec = async (amount: bigint) => {
  const to = getAssociatedTokenAddressSync(ZEC_MINT, treasury.publicKey);
  assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), [bank], [createAssociatedTokenAccountIdempotentInstruction(bank.publicKey, to, treasury.publicKey, ZEC_MINT), createTransferCheckedInstruction(getAssociatedTokenAddressSync(ZEC_MINT, bank.publicKey), ZEC_MINT, to, bank.publicKey, amount, 8)])), "ok");
};
await give(relayer.publicKey, 3_000_000_000n);
await give(holders[0]!.publicKey, 1_000_000_000n);

// 3. Jupiter: real answers recorded together with the snapshot. Other sums and the prices are asked live.
let refuse = false;
createServer(async (q, r) => {
  const parts: Buffer[] = [];
  for await (const c of q) parts.push(c as Buffer);
  const u = new URL(q.url!, SITE), end = (code: number, x: unknown) => r.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x));
  if (refuse) return end(429, { error: "Too many requests" });
  const rec = u.pathname === "/quote" && u.searchParams.get("outputMint") === ZEC_MINT.toBase58() ? recorded.get(u.searchParams.get("amount")!) : undefined;
  if (rec) return end(200, rec.quote);
  if (u.pathname === "/swap-instructions") return end(200, recorded.get(JSON.parse(Buffer.concat(parts).toString()).quoteResponse.inAmount)!.swap);
  const live = await fetch(JUPITER + q.url).catch(() => null);
  live ? end(live.status, await live.json()) : end(502, {});
}).listen(9490, "127.0.0.1");

// 4. The site and the services, each with its own folders.
const password = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url"), settingsPath = join(data, "settings/settings.json"), controlPath = join(panel, "control.json");
writeFileSync(join(run, "password.txt"), password, { mode: 0o600 });
must(process.execPath, ["admin/bin/password.ts", join(keys, "password.json")], {}, password + "\n");
const ticketPublic = must(process.execPath, ["tiers/bin/ticket-key.ts", join(keys, "ticket.json")]).trim().split("\n").at(-1)!;
const settings: Settings = { ...DEFAULTS, token: { ...DEFAULTS.token, ca: CA }, flags: { drops: "on" } };
writeAtomic(settingsPath, JSON.stringify(settings));
const src = join(run, "src");
must("bash", [join(root, "scripts/drops-site.sh"), src, join(run, "pool.main.json"), ticketPublic]);
const plain = { ZQASH_RPC: LOCAL, ZQASH_FEED_URL: "http://127.0.0.1:8761", ZQASH_POLL_MS: "1000", JUPITER_API_KEY: "", HELIUS_API_KEY: "", ZQASH_PRIORITY: "20000", ZQASH_STATUS_DIR: join(data, "status") };
const relayEnv = { ...plain, ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: join(data, "relay"), ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, "relayer.json"), ZQASH_FEED_PORT: "8761", ZQASH_RELAY_PORT: "8760", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_PARALLEL: "1", ZQASH_SWAP: "jupiter" };
const panelEnv = {
  ...plain, ZQASH_POOL: join(run, "pool.main.json"), ZQASH_SETTINGS: settingsPath, ZQASH_SITE: "app.zqash.xyz", ZQASH_BEHIND_PROXY: "1", ZQASH_TIERS_PORT: "9430", ZQASH_ADMIN_PORT: "9431", ZQASH_DROPS_PORT: "9432", ZQASH_TIERS_KEYS: keys, ZQASH_TICKET_KEY: join(keys, "ticket.json"), ZQASH_TIERS_PER_MIN: "10000", ZQASH_DROPS_PER_MIN: "10000",
  ZQASH_TIERS_URL: "http://127.0.0.1:9430", ZQASH_RELAY_URL: "http://127.0.0.1:8760", ZQASH_BACKGROUND_DIR: join(data, "background"), ZQASH_ADMIN_PAGE: join(src, "services/dist-panel/page"), ZQASH_ADMIN_PASSWORD_FILE: join(keys, "password.json"), ZQASH_INSECURE_COOKIE: "1", ZQASH_WATCH: "tiers,drops", ZQASH_WATCH_MS: "5000",
  ZQASH_DROPS_DIR: panel, ZQASH_DROPS_KEY: join(keys, "treasury.json"), ZQASH_DROPS_WALLET: treasury.publicKey.toBase58(), ZQASH_DROPS_OURS: [bank, relayer].map((k) => k.publicKey.toBase58()).join(), ZQASH_DROPS_GAP: "0-2", ZQASH_DROPS_DAY: "180", ZQASH_JUPITER_URL: "http://127.0.0.1:9490", ZQASH_JUPITER_DEXES: DEXES,
};
const service = (n: string) => start(n, process.execPath, [join(root, "src/bin", n + ".ts")], relayEnv), built = (n: string, extra = {}) => start(n, process.execPath, ["--disable-warning=ExperimentalWarning", join(src, "services/dist-panel", n + ".mjs")], { ...panelEnv, ZQASH_DATA: join(data, n), ...extra });
service("indexer");
service("relayer");
while (!(await fetch("http://127.0.0.1:8760/health").then((r) => r.ok, () => false))) await sleep(300);
built("tiers");
built("admin");
let engine = built("drops");
start("caddy", caddy, ["run", "--config", join(src, "Caddyfile"), "--adapter", "caddyfile"]);
for (let i = 0; !(await fetch(SITE + "/api/v1/drops").then((r) => r.ok, () => false)); i++, await sleep(500)) if (i > 120) throw new Error("the drops service does not answer, see " + logs);

// 5. Holders sign up the way the site does it, over HTTP.
const people = holders.slice(1).map((h) => ({ h, key: AccountKey.generate(), wallet: h.publicKey.toBase58() }));
const post = async (path: string, body: unknown) => { const r = await fetch(SITE + "/api/v1/drops" + path, { method: "POST", body: JSON.stringify(body) }); return { code: r.status, body: (await r.json()) as any }; };
const codes: string[] = [];
for (const p of people) {
  const address = dropAddress(p.key, scope), { body: n } = await post("/nonce", { wallet: p.wallet }), signature = base58.encode(ed25519.sign(utf8(joinText({ site: "app.zqash.xyz", wallet: p.wallet, address, ...n })), p.h.secretKey.subarray(0, 32)));
  const r = await post("/join", { wallet: p.wallet, address, nonce: n.nonce, signature });
  codes.push(r.code + (r.body.error ?? ""));
}
assert.deepEqual([codes.filter((c) => c === "200").length, codes.at(-1)], [HOLDERS - 2, "403holding"], codes.join());
say(`sign-up: ${HOLDERS - 2} holders with a signature, the one with $12 is refused`);
// The admin, over the same API as the page.
const login = await fetch(SITE + "/admin/api/login", { method: "POST", headers: { "content-type": "application/json", "x-zqash-admin": "1" }, body: JSON.stringify({ password }) }), cookie = login.headers.get("set-cookie")!.split(";")[0]!;
const admin = async (body: object) => { const r = await fetch(SITE + "/admin/api/drops", { method: "POST", headers: { "content-type": "application/json", "x-zqash-admin": "1", cookie }, body: JSON.stringify(body) }); assert.equal(r.status, 200, await r.clone().text()); };
const state = async () => ((await (await fetch(SITE + "/admin/api/state", { headers: { cookie } })).json()) as any).drops.state;
const until = async (what: string, f: () => Promise<unknown>, seconds = 900) => { for (const end = Date.now() + seconds * 1000; !(await f().catch(() => false)); await sleep(1000)) if (Date.now() > end) throw new Error(what + ": too long. " + JSON.stringify(await state()).slice(0, 600)); };
say(`WAITING for the browser holder ${holders[0]!.publicKey.toBase58()}, key in ${join(keys, "holder-0.json")}`);
// ZQASH_DRY_ONLY=1: stop at the dry run, for screenshots of the panel. No browser holder is needed then.
const dryOnly = process.env.ZQASH_DRY_ONLY === "1";
if (!dryOnly) await until("browser holder", async () => (await state()).connected === HOLDERS - 1, 1800);
// ZEC alone first: without SOL for the network fees nothing starts, and the admin panel says what to send.
await giveZec(ZEC_FIRST);
await until("an alarm about SOL", async () => /Not enough SOL for network fees/.test((await state()).alert));
say("ALARM: " + (await state()).alert);
await give(treasury.publicKey, 3_500_000_000n);
await admin({ dailySol: Number(FIRST) / 1e9 });
await until("dry run", async () => (await state()).plan?.lamports === String(FIRST));
const s0 = await state(), p = s0.plan;
assert.equal(s0.till.zec, String(ZEC_FIRST));
assert.equal(p.zec, String(ZEC_FIRST));
assert.equal(s0.alert, "");
assert.equal(BigInt(p.lamports), FIRST);
assert.ok(!JSON.stringify(s0).includes("zqd1") && !p.lines.some((l: any) => l.wallet === holders.at(-1)!.publicKey.toBase58()));
say(`DRY RUN ${p.id}: ${sol(p.lamports)} into about ${zec(p.expected)}, at least ${zec(p.min)}, and ${zec(p.zec)} as it is; holders ${p.lines.length}, pays now ${p.payouts} (${zec(p.paysOut)}), saved up ${p.lines.length - p.payouts}; gas ${sol(p.gas)}, pool fee ${zec(p.poolFee)}`);

if (dryOnly) (say("DRY RUN IS WAITING"), await new Promise(() => {}));

// 6. The first drop, with power cuts in the real process at every dangerous point and the stop button in the middle.
const dead = () => engine.exitCode !== null || engine.signalCode !== null;
async function cutAt(point: string) {
  engine.kill("SIGKILL");
  while (!dead()) await sleep(50);
  engine = built("drops", { ZQASH_FAULT: point });
  for (let i = 0; !dead(); i++, await sleep(100)) if (i > 1800) throw new Error("never reached " + point);
  say(`  power cut at ${point}`);
  engine = built("drops");
}
await admin({ approve: p.id, running: true });
for (const point of ["run:started", "run:signed"]) await cutAt(point);
// The cut transaction was never sent: it expires, and only then a new one is signed.
await until("swap", async () => (await state()).runs.length === 1);
const r1 = (await state()).runs[0], t1 = await chain.rpc.call("getTransaction", [r1.sig, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
say(`SWAP ${sol(r1.lamports)} into ${zec(r1.got)}, ${t1.meta.computeUnitsConsumed} CU, tx ${Buffer.from(t1.transaction[0], "base64").length} bytes, fee ${t1.meta.fee} lamports, ${r1.sig}`);
assert.ok(BigInt(r1.got) >= BigInt(p.min));
for (const point of ["payout:created", "payout:signed", "payout:sent", "payout:done"]) await cutAt(point);
await until("some payouts", async () => (await state()).payouts >= 5);
await giveZec(ZEC_LATER);
say(`${zec(ZEC_LATER)} more came in the middle of the payouts`);
await admin({ running: false });
await sleep(25_000);
const stopped = (await state()).payouts;
await sleep(30_000);
assert.equal((await state()).payouts, stopped);
say(`STOP button: ${stopped} payouts are done, half a minute later still ${stopped}`);
await admin({ running: true });
await until("all payouts", async () => (await state()).payouts === p.payouts, 1800);

// 7. What the accounts themselves see. Then the second, automatic drop: the small sums that were saved up are paid.
const ports = { feed: new HttpFeed("http://127.0.0.1:8761"), relay: new HttpRelay("http://127.0.0.1:8760"), chain, quotes: new HttpQuotes("http://127.0.0.1:8761"), prover: wasmProver(await loadWasm(), file.params) };
const open = async (k: AccountKey) => { const a = await Account.open({ key: k, pool, store: new MemoryStore(), ports }, true); await a.tick(); return a; };
const feed = await ports.feed.events(0), fromUs = feed.filter((e) => e.event.type === "deposit" && base58.encode(e.event.depositor) === treasury.publicKey.toBase58());
assert.equal(fromUs.length, p.payouts, "notes in the pool");
const counts = new Map<string, bigint[]>();
for (const x of people) counts.set(x.wallet, (await open(x.key)).history.filter((h) => h.type === "drop").map((h) => h.amount));
for (const l of p.lines) if (l.wallet !== holders[0]!.publicKey.toBase58()) assert.equal(counts.get(l.wallet)!.length, l.pays ? 1 : 0, l.wallet);
const s1 = await state();
say(`EVERY HOLDER EXACTLY ONCE: ${p.payouts} payouts, ${zec(s1.distributed)}, saved up ${zec(s1.saved)}, on the treasury ${sol(s1.till.sol)} and ${zec(s1.till.zec)}`);
// The daily limit of SOL is used up: this drop is the ZEC that came meanwhile, without a swap.
await admin({ auto: true });
await until("the ZEC drop", async () => (await state()).runs.length === 2);
const z = (await state()).runs[0];
assert.deepEqual([z.lamports, z.got, z.sig], ["0", "0", null]);
assert.ok(BigInt(z.zec) - ZEC_LATER >= 0n && BigInt(z.zec) - ZEC_LATER < 100n);
say(`ZEC DROP without a swap: ${zec(z.zec)} shared out`);
const before = (await state()).payouts;
await until("its payouts", async () => { const s = await state(); return s.payouts > before && /snapshots|limit|approval/i.test(s.why + s.note); }, 1800);
await admin({ dailySol: Number(FIRST + SECOND) / 1e9 });
await until("the second swap", async () => (await state()).runs.length === 3);
const seen = (await state()).payouts;
await until("the last payouts", async () => { const s = await state(); return s.payouts > seen && /snapshots|limit|approval/i.test(s.why + s.note); }, 1800);
const s2 = await state();
say(`THIRD DROP without a click: ${sol(s2.runs[0].lamports)} into ${zec(s2.runs[0].got)}, payouts in total ${s2.payouts}, saved up ${zec(s2.saved)}`);

// 8. A drop is ordinary hidden money: withdrawn with a real proof, the treasury is not in that transaction.
const rich = people.reduce((a, b) => (counts.get(a.wallet)!.reduce((x, y) => x + y, 0n) > counts.get(b.wallet)!.reduce((x, y) => x + y, 0n) ? a : b)), a = await open(rich.key), max = await a.maxSpend(ZEC), to = Keypair.generate().publicKey, w = await a.withdraw(ZEC, max, to.toBase58()), op = () => a.operations.find((o) => o.id === w)!;
for (let i = 0; !isFinal(op()); i++, await sleep(500)) { await a.tick().catch(() => {}); if (i > 600) throw new Error("withdraw: " + op().error); }
const [got] = await chain.accounts([getAssociatedTokenAddressSync(ZEC_MINT, to)]), wt = JSON.stringify(await chain.rpc.call("getTransaction", [op().signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]));
assert.equal(view(got!.data).getBigUint64(64, true), max);
assert.ok(!wt.includes(rich.wallet) && !wt.includes(treasury.publicKey.toBase58()));
say(`WITHDRAWN from drops: ${zec(max)} to a new address, neither the holder nor the treasury is in the transaction, ${op().signature}`);

// 9. The money adds up to the last unit.
const h = await poolHealth(chain, pool), t = await state(), bought = t.runs.reduce((x: bigint, r: any) => x + BigInt(r.got), 0n), all = (await ports.feed.events(0)).filter((e) => e.event.type === "deposit" && e.event.asset === ZEC), into = all.reduce((x, e) => x + (e.event.type === "deposit" ? e.event.amount + e.event.fee : 0n), 0n);
assert.equal(all.length, t.payouts);
assert.equal(bought + ZEC_FIRST + ZEC_LATER, into + BigInt(t.till.zec));
assert.deepEqual([t.received, t.receivedZec], ["3500000000", String(ZEC_FIRST + ZEC_LATER)]);
assert.ok(BigInt(t.till.zec) >= BigInt(t.saved) && BigInt(t.till.zec) - BigInt(t.saved) < 100n);
assert.equal(h.vaults[1], h.assets[1]!.total + h.assets[1]!.fees);
say(`THE MONEY ADDS UP: bought ${zec(bought)} + sent ${zec(ZEC_FIRST + ZEC_LATER)} = into the pool ${zec(into)} + waits on the treasury ${zec(t.till.zec)}, of it owed to holders ${zec(t.saved)}`);
say(`errors in the log of the service: ${readFileSync(join(logs, "drops.log"), "utf8").split("\n").filter((l) => /"error"|step failed/.test(l)).length}`);
say("FORK, not mainnet: all signatures above exist only on the local node. DONE");
if (stay !== "--stay") process.exit(0);
