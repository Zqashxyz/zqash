// The full path on a real node with real processes. Every service is killed (SIGKILL) in the middle of an operation.
//   node scripts/e2e.ts <localnet|devnet> <key folder> [--refund] [--background]
// Needs pool.json from provision.ts in .run/<cluster>/ and the key <cluster>-deployer.json with SOL.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { Account, AccountKey, MemoryStore, SOL, ZEC, base64, digestBytes, hex, isFinal, utf8, vaultAddress, view, type AccountOptions, type SpendOp } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep, unix } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const [net, keys, ...flags] = process.argv.slice(2);
if ((net !== "localnet" && net !== "devnet") || !keys) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run", net), data = join(run, "data"), logs = join(run, "logs");
const file = JSON.parse(readFileSync(join(run, "pool.json"), "utf8")) as PoolFile, pool = poolConfig(file);
const RPC = process.env.ZQASH_RPC ?? (net === "devnet" ? "https://api.devnet.solana.com" : "http://127.0.0.1:8899");
const urls = RPC.split(",");
if (net === "devnet" && process.env.HELIUS_API_KEY) urls.push(`https://devnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`);
const chain = new RpcChain(new Rpc(urls, { paceMs: net === "devnet" ? 120 : 0 }));
const key = (n: string) => loadKey(join(keys, `${net}-${n}.json`));
const [deployer, relayerKey, fillerKey, user] = [key("deployer"), key("relayer"), key("filler"), key("user")];
const [RP, FP] = net === "devnet" ? ["8720", "8721"] : ["8710", "8711"], RELAY = `http://127.0.0.1:${RP}`, FEED = `http://127.0.0.1:${FP}`, ONE = 1_000_000_000n;
rmSync(data, { recursive: true, force: true });
rmSync(logs, { recursive: true, force: true });
mkdirSync(logs, { recursive: true });

const report: { step: string; tx?: string; note?: string }[] = [];
const say = (step: string, tx?: string, note?: string) => {
  report.push({ step, ...(tx && { tx }), ...(note && { note }) });
  console.log(`${new Date().toISOString().slice(11, 19)} ${step}${note ? ": " + note : ""}${tx ? " " + tx : ""}`);
};

// Services as separate processes
const env = {
  ...process.env, ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: data, ZQASH_RPC: RPC, ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, `${net}-relayer.json`), ZQASH_FILLER_KEY: join(keys, `${net}-filler.json`),
  ZQASH_FEED_URL: FEED, ZQASH_RELAY_URL: RELAY, ZQASH_FEED_PORT: FP, ZQASH_RELAY_PORT: RP, ZQASH_POLL_MS: net === "devnet" ? "3000" : "500", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000",
  ZQASH_BEHIND_PROXY: "1", ZQASH_BACKGROUND_KEYS: join(keys, `${net}-background`), ZQASH_BACKGROUND_WALLETS: "2", ZQASH_FAULT: "",
};
class Service {
  p: ChildProcess | null = null;
  kills = 0;
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  start(fault = "") {
    const out = createWriteStream(join(logs, this.name + ".log"), { flags: "a" });
    this.p = spawn(process.execPath, [join(root, "src/bin", this.name + ".ts")], { env: { ...env, ZQASH_FAULT: fault }, stdio: ["ignore", "pipe", "pipe"] });
    this.p.stdout!.pipe(out, { end: false });
    this.p.stderr!.pipe(out, { end: false });
    return this;
  }
  get dead() {
    return !this.p || this.p.exitCode !== null || this.p.signalCode !== null;
  }
  async kill() {
    if (this.dead) return;
    this.p!.kill("SIGKILL");
    this.kills++;
    while (!this.dead) await sleep(50);
  }
}
const all = ["indexer", "relayer", "filler", "background"].map((n) => new Service(n));
const [indexer, relayer, filler, background] = all as [Service, Service, Service, Service];
process.on("exit", () => all.forEach((s) => s.p?.kill("SIGKILL")));

// A "browser" with identifying marks the relayer must not notice
const MARK = { cookie: "session=MARK-COOKIE-7f3a", "user-agent": "MARK-AGENT-91bc", "x-forwarded-for": "203.0.113.77" };
const plain = globalThis.fetch, submitted: number[] = [];
globalThis.fetch = (u: any, o: any = {}) => {
  if (!String(u).startsWith(RELAY)) return plain(u, o);
  if (String(u).endsWith("/submit")) submitted.push(unix());
  return plain(u, { ...o, headers: { ...o.headers, ...MARK } });
};
const accountKey = AccountKey.generate(), wasm = await loadWasm();
const ports = { feed: new HttpFeed(FEED), relay: new HttpRelay(RELAY), chain, quotes: new HttpQuotes(FEED), prover: wasmProver(wasm, file.params) };
const options = (over: Partial<AccountOptions> = {}): AccountOptions => ({ key: accountKey, pool, store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps, ...over });
const main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) };

const balance = (k: PublicKey | string) => chain.balance(String(k));
async function send(name: string, signers: Keypair[], ixs: Parameters<typeof legacyTx>[2]) {
  const t = legacyTx(await chain.blockhash(), signers, ixs);
  assert.equal(await deliver(chain, t), "ok", name);
  return t.signature;
}
async function fund(to: PublicKey, want: bigint) {
  const have = await balance(to);
  if (have < want) await send("fund", [deployer], [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: to, lamports: want - have })]);
}
/** Ticks the account until the operation finishes. Restarts dead services with the next crash point. */
async function finish(a: Account, id: string, faults: Partial<Record<string, string[]>> = {}, seconds = 600) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    for (const s of all) {
      if (!s.p || !s.dead) continue;
      s.kills++;
      const next = faults[s.name]?.shift();
      say(`${s.name} killed in the middle of an operation, restarting`, undefined, next && "next crash " + next);
      s.start(next);
      await sleep(400);
    }
    try {
      await a.tick(main);
    } catch {
      // The service is down: the user sees "no connection", the money did not move.
    }
    const o = a.operations.find((x) => x.id === id)!;
    if (isFinal(o)) return o;
    if (Date.now() > until) throw new Error(`not finished: ${o.kind} ${o.state} ${o.error}`);
    await sleep(700);
  }
}
const poolTotals = async () => {
  const [p, v] = await chain.accounts([pool.pool, vaultAddress(pool, SOL)]), d = view(p!.data);
  return { sol: d.getBigUint64(256 + 32, true), solFees: d.getBigUint64(256 + 56, true), zec: d.getBigUint64(352 + 32, true), vault: v!.lamports - BigInt(await chain.rent(0)) };
};
const dbText = () => readdirSync(data).filter((f) => f.startsWith("relay.sqlite")).map((f) => readFileSync(join(data, f)).toString("latin1")).join("");

const spentBefore = await balance(deployer.publicKey);
await fund(relayerKey.publicKey, 700_000_000n);
await fund(fillerKey.publicKey, 600_000_000n);
await fund(user.publicKey, 450_000_000n);
const mint = pool.mints[0]!, userZec = getAssociatedTokenAddressSync(mint, user.publicKey);
await send("test zec", [deployer], [createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, userZec, user.publicKey, mint), createMintToInstruction(mint, userZec, deployer.publicKey, 3_000_000n)]);
indexer.start();
relayer.start();
filler.start();
for (let i = 0; !existsSync(join(data, "feed/rates.json")) || !existsSync(join(data, "feed/index.json")); i++) {
  if (i > 600) throw new Error("services did not start, see " + logs);
  await sleep(500);
}
for (let i = 0; !(await plain(RELAY + "/health").then((r) => r.ok, () => false)); i++) await sleep(300);
const totals0 = await poolTotals(), a = await Account.open(options(), true);

// 1. Deposit. The indexer dies between writing the chunk and the index.
await indexer.kill();
indexer.start("indexer:chunk-written");
const dep = await finish(a, await a.deposit(SOL, 300_000_000n, main.address));
assert.equal(a.balance(SOL).total, 300_000_000n);
say("deposit 0.3 SOL", dep.signature);

let refund: string | null = null;
if (flags.includes("--refund")) {
  const z = await finish(a, await a.deposit(ZEC, 400_000n, main.address));
  say("deposit 0.004 test ZEC", z.signature);
  // The minimum is above the rate: the filler must not fill it and must refund it after the deadline.
  ports.quotes = { minOut: async (x: bigint) => x * 1000n } as any;
  refund = await a.convert(ZEC, 300_000n);
  while (a.operations.find((o) => o.id === refund)!.state !== "ordered") {
    await a.tick(main);
    await sleep(700);
  }
  ports.quotes = new HttpQuotes(FEED);
  say("an order that cannot be filled is open", a.operations.find((o) => o.id === refund)!.signature);
}

// 2. A wallet issue with a delay. The relayer dies six times at six points of one operation.
const places = ["relayer:accepted", "relayer:buffer-created", "relayer:half-uploaded", "relayer:signed", "relayer:sent", "relayer:landed"];
await relayer.kill();
relayer.start(places.shift());
await sleep(1500);
const issueId = await a.issue(SOL, 100_000_000n, 25), relayerBefore = await balance(relayerKey.publicKey);
let queuedDb = "";
const watch = setInterval(() => {
  const t = dbText();
  if (t.length > 40_000) queuedDb = t;
}, 300);
const issue = (await finish(a, issueId, { relayer: places })) as SpendOp;
clearInterval(watch);
assert.equal(places.length, 0, "relayer killed at every point");
const fresh = a.wallets[0]!, freshKey = Keypair.fromSecretKey(a.walletKey(fresh.index).secretKey);
assert.equal(await balance(fresh.address), 100_000_000n, "arrived exactly once");
say("wallet issue 0.1 SOL", issue.signature, `${fresh.address}, relayer killed 6 times`);
const history = await chain.rpc.call<{ signature: string }[]>("getSignaturesForAddress", [fresh.address, { limit: 10, commitment: "confirmed" }]);
assert.equal(history.length, 1, "the history of the new wallet has one transaction");
const issueTx = await chain.rpc.call("getTransaction", [history[0]!.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
assert.ok(!JSON.stringify(issueTx).includes(main.address), "the old wallet is not in the issue transaction");
const relayerCost = relayerBefore - (await balance(relayerKey.publicKey));
say("relayer for the issue", undefined, `${-relayerCost} lamports including the fee of 1000000 and six restarts`);

// 3. A transfer from the new wallet, as in trading.
const shop = Keypair.generate().publicKey;
say("transfer of 0.02 SOL from the new wallet", await send("transfer", [freshKey], [SystemProgram.transfer({ fromPubkey: freshKey.publicKey, toPubkey: shop, lamports: 20_000_000 })]));
assert.equal(await balance(shop), 20_000_000n);

// 4. Return: the indexer is killed from outside while we wait.
const backId = await a.sendBack(fresh.index);
setTimeout(() => void indexer.kill().then(() => indexer.kills--), 1500);
const back = await finish(a, backId);
assert.equal(await balance(fresh.address), 0n, "nothing is left on the new wallet");
say("return of the rest", back.signature);

// 5. ZEC: an issue with a swap, the filler dies right after sending. Then a ZEC withdrawal to an address without a token account.
const z = await finish(a, await a.deposit(ZEC, 1_500_000n, main.address));
say("deposit 0.015 test ZEC", z.signature);
await filler.kill();
filler.start("filler:sent");
const zi = (await finish(a, await a.issue(ZEC, 600_000n))) as SpendOp, zw = a.wallets.find((w) => w.index === zi.walletIndex)!;
assert.equal(zi.state, "done");
assert.equal(await balance(zw.address), 600_000n * BigInt(file.testRate!), "SOL for ZEC arrived once");
say("wallet issue from ZEC, SOL arrived", zi.signature, zw.address);
const zecTo = Keypair.generate().publicKey, ze = await finish(a, await a.withdraw(ZEC, 200_000n, zecTo.toBase58()));
const [zAcc] = await chain.accounts([getAssociatedTokenAddressSync(mint, zecTo)]);
assert.equal(view(zAcc!.data).getBigUint64(64, true), 200_000n);
say("ZEC withdrawal to an address without a token account", ze.signature);
const zb = await finish(a, await a.sendBack(zw.index));
say("return from the second wallet", zb.signature);

// 6. Rejections are free: a corrupted proof must not cost the relayer a single lamport.
{
  const before = await balance(relayerKey.publicKey), s = issue.statement!, garbage = { statement: s, proof: new Uint8Array(88_000), notBefore: 0 };
  const other = { ...garbage, statement: { ...s, nf1: s.nf2, nf2: s.nf1 } };
  await ports.relay.submit(other);
  const st = await ports.relay.status(hex(digestBytes(s.nf2)));
  assert.deepEqual(st, { state: "rejected", reason: "proof" });
  await sleep(3000);
  assert.equal(await balance(relayerKey.publicKey), before);
  say("forged proof rejected before sending, the relayer spent nothing");
}

// 7. Withdrawal of everything to a clean address.
const out = Keypair.generate().publicKey;
for (let i = 0; i < 6; i++) {
  const v = await a.maxSpend(SOL);
  if (v <= 1_000_000n) break;
  const w = await finish(a, await a.withdraw(SOL, v, out.toBase58()));
  say("SOL withdrawal", w.signature, `${v} lamports`);
}

if (refund) {
  const o = (await finish(a, refund, {}, 1300)) as SpendOp;
  assert.equal(o.state, "refunded");
  say("the expired order came back to the account", o.signature);
}

// 8. Recovery. Another device with only the key; an indexer in an empty folder from the blockchain.
const b = await Account.open(options({ store: new MemoryStore() }), true);
await b.tick();
assert.deepEqual([b.balance(SOL), b.balance(ZEC), b.wallets, b.history], [a.balance(SOL), a.balance(ZEC), a.wallets, a.history]);
say("account restored with the key alone", undefined, `SOL ${b.balance(SOL).total}, ZEC ${b.balance(ZEC).total}, wallets ${b.wallets.length}`);

// The pool owes exactly as much as the accounts hold.
const t = await poolTotals();
assert.equal(t.sol - totals0.sol, a.balance(SOL).total);
assert.equal(t.zec - totals0.zec, a.balance(ZEC).total);
assert.equal(t.vault, t.sol + t.solFees, "the vault holds exactly notes and fees");
say("the money adds up to the lamport", undefined, `the pool owes ${t.sol}, fees ${t.solFees}, in the vault ${t.vault}`);

// 9. Background operations: fast pace, SIGKILL at random moments, then the stop button.
if (flags.includes("--background")) {
  const own = join(data, "background"), control = join(own, "control.json"), dir = join(keys, `${net}-background`);
  mkdirSync(own, { recursive: true });
  const wallets = [0, 1].map((i) => loadKey(join(dir, `main-${i}.json`)));
  for (const w of wallets) await fund(w.publicKey, 250_000_000n);
  writeFileSync(control, JSON.stringify({ enabled: true, opsPerDay: 2000, minSol: 0.01, maxSol: 0.08, maxHeldSol: 0.35, maxDelayMin: 0.3, minHoldHours: 0, keepSol: 0.01 }));
  background.start();
  const end = Date.now() + (net === "devnet" ? 900_000 : 420_000);
  const ledger = () => { try { return JSON.parse(readFileSync(join(own, "ledger.json"), "utf8")); } catch { return { ops: 0, pending: 0 }; } };
  while (Date.now() < end) {
    await sleep(8000 + Math.random() * 25_000);
    await background.kill();
    await sleep(500);
    background.start();
  }
  const { stop } = await import("./stop.ts");
  stop(control);
  const at = ledger().ops + ledger().pending;
  for (let i = 0; i < 90 && ledger().pending > 0; i++) await sleep(5000);
  await sleep(net === "devnet" ? 60_000 : 25_000);
  const l = ledger();
  assert.equal(l.enabled, false);
  assert.equal(l.pending, 0, "started operations are completed");
  assert.ok(l.ops <= at + 1, "no new ones after the stop button");
  const { computeStats } = await import("../src/stats.ts");
  const st = computeStats(await ports.feed.events(0), l);
  assert.ok(st.background.deposits > 0 && st.background.exits > 0);
  const bg = await Promise.all(wallets.map((w) => balance(w.publicKey)));
  say("background operations", undefined, `${l.ops} operations, killed ${background.kills} times, holding ${l.heldSol} SOL, on wallets ${bg.join(" and ")}; separately in the statistics: ${JSON.stringify(st)}`);
  const total = await poolTotals();
  assert.equal(total.vault, total.sol + total.solFees);
}

// 10. Data from scratch: the same bytes.
{
  const feed = join(data, "feed"), again = join(run, "rebuild");
  rmSync(again, { recursive: true, force: true });
  const { Indexer } = await import("../src/indexer.ts");
  await sleep(net === "devnet" ? 25_000 : 15_000);
  await new Indexer({ dir: again, pool: file, chain }).step();
  const names = readdirSync(again).sort();
  for (const n of names) assert.ok(readFileSync(join(again, n)).equals(readFileSync(join(feed, n))), n);
  say("pool data rebuilt from the blockchain from scratch, byte for byte", undefined, names.join(" "));
  const events = await ports.feed.events(0), txs = [];
  for (const s of new Set(events.map((e) => e.signature))) txs.push(await chain.rpc.call("getTransaction", [s, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 }]));
  writeFileSync(join(run, "txs.json"), JSON.stringify({ program: file.program, pool: file.pool, txs }));
}

// 11. What the relayer knows. The database during and after work, the logs of all services.
{
  await relayer.kill();
  relayer.kills--;
  const journal = readdirSync(logs).map((f) => readFileSync(join(logs, f), "latin1")).join("\n"), after = dbText();
  const deposit = (await ports.feed.events(0)).find((e) => e.signature === dep.signature)!, ev = deposit.event as any;
  const forms = (name: string, x: Uint8Array): [string, string][] => [[name + " raw", Buffer.from(x).toString("latin1")], [name + " hex", hex(x)], [name + " base58", base58.encode(x)], [name + " base64", base64(x)]];
  const secrets: [string, string][] = [
    ["cookie", "MARK-COOKIE"], ["user-agent", "MARK-AGENT"], ["ip", "203.0.113.77"], ["ip local", "127.0.0.1"], ["account key", accountKey.toString()], ["deposit tx", dep.signature!],
    ...forms("main wallet", user.publicKey.toBytes()), ...forms("deposit note", digestBytes(ev.cm)), ...forms("deposit ciphertext", ev.ct), ...forms("fresh wallet key", freshKey.secretKey.slice(0, 32)),
  ];
  assert.ok(queuedDb.length > 40_000, "database captured while the request was queued");
  for (const [where, text] of [["database during the operation", queuedDb], ["database after", after], ["logs", journal]] as const)
    for (const [name, x] of secrets) assert.ok(!text.includes(x), `${where}: found ${name}`);
  // A completed request is erased: no recipient, no proof, no amount, no request time.
  for (const [name, x] of [...forms("recipient", new PublicKey(fresh.address).toBytes()), ["statement", "ciphertext"], ["proof", '"proof"']] as [string, string][]) assert.ok(!after.includes(x), `database after: ${name}`);
  assert.ok(!journal.includes(fresh.address) && !journal.includes(hex(digestBytes(issue.statement!.nf1))), "the log has neither the new wallet nor the nullifier");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(data, "relay.sqlite"), { readOnly: true }), rows = db.prepare("SELECT * FROM jobs").all();
  for (const r of rows) assert.ok(r.job === null && r.not_before === 0 && Number(r.expires) % 3600 === 0, "the record has something extra left");
  assert.ok(!submitted.some((s) => JSON.stringify(rows).includes(String(s)) || journal.includes(String(s))), "the request time is not written anywhere");
  say("the relayer database and logs have nothing about the deposit", undefined, `records ${rows.length}, fields ${Object.keys(rows[0]!).join(",")}`);
  relayer.start();
}

// 12. All rent deposits are back.
{
  await sleep(6000);
  const bufs = await chain.rpc.call<unknown[]>("getProgramAccounts", [file.program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: 0, bytes: base58.encode(utf8("ZQPROOF1")) } }, { memcmp: { offset: 8, bytes: relayerKey.publicKey.toBase58() } }] }]);
  assert.equal(bufs.length, 0);
  say("all buffer rent deposits returned", undefined, `kills: ${all.map((s) => `${s.name} ${s.kills}`).join(", ")}`);
}
const stats = chain.rpc.stats;
say("done", undefined, `scenario RPC: ${JSON.stringify(stats)}; the payer spent ${spentBefore - (await balance(deployer.publicKey))} lamports (mostly now on service wallets)`);
writeFileSync(join(run, "report.json"), JSON.stringify({ net, program: file.program, pool: file.pool, steps: report }, null, 2) + "\n");
process.exit(0);
