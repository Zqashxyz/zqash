// ZEC orders through the real Jupiter on a mainnet FORK. This is not mainnet: nothing is sent there, we only read from it.
// A local node with a copy of the state: Jupiter and DEX programs, pools, the real ZEC mint. Our program, relayer, indexer
// and filler are the same as on the server, as separate processes. The ZEC of the user is drawn in an account file before the node starts.
//   node scripts/fork.ts
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Account, AccountKey, MemoryStore, SOL, ZEC, isFinal, view, type SpendOp } from "../../packages/account/src/index.ts";
import { JUPITER, ZEC_MINT } from "../../packages/swap/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep, unix } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/fork"), keys = join(run, "keys"), accounts = join(run, "accounts"), data = join(run, "data"), logs = join(run, "logs");
// Only DEXes whose rate lies in the pools themselves. Private market makers stand still on a fork: their operator updates the price every second.
const DEXES = "Raydium CLMM,Whirlpool,Meteora DLMM", LOADER = "BPFLoaderUpgradeab1e11111111111111111111111", LOCAL = "http://127.0.0.1:8899";
const [RELAY, FEED, JUP] = ["http://127.0.0.1:8740", "http://127.0.0.1:8741", "http://127.0.0.1:8742"];
for (const d of [accounts, data, logs, join(run, "ledger")]) rmSync(d, { recursive: true, force: true });
rmSync(join(run, "pool.json"), { force: true });
for (const d of [keys, accounts, logs]) mkdirSync(d, { recursive: true });
const report: string[] = [], say = (...x: unknown[]) => {
  report.push(`${new Date().toISOString().slice(11, 19)} ${x.join(" ")}`);
  console.log(report.at(-1));
};
const key = (n: string) => loadKey(join(keys, n + ".json")), [deployer, relayerKey, fillerKey, user] = [key("deployer"), key("relayer"), key("filler"), key("user")];

// 1. Routes from the real Jupiter and a snapshot of all their accounts.
const mainnet = new Rpc((process.env.ZQASH_MAINNET_RPC ?? "https://api.mainnet.solana.com,https://api.mainnet-beta.solana.com").split(","), { paceMs: 400 });
const ZECS = { good: 5_000_000n, note: 7_000_000n, kill: 6_000_000n, bad: 4_000_000n, moved: 3_000_000n };
const recorded = new Map<string, { quote: any; swap: any }>(), wanted = new Set<string>();
for (const amount of Object.values(ZECS)) {
  const q = await (await fetch(`${JUPITER}/quote?inputMint=${ZEC_MINT}&outputMint=${NATIVE_MINT}&amount=${amount}&slippageBps=50&maxAccounts=28&dexes=${encodeURIComponent(DEXES)}`)).json() as any;
  assert.ok(q.outAmount, JSON.stringify(q));
  await sleep(1100);
  const swap = await (await fetch(`${JUPITER}/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: fillerKey.publicKey.toBase58(), wrapAndUnwrapSol: true }) })).json() as any;
  await sleep(1100);
  recorded.set(String(amount), { quote: q, swap });
  for (const k of [...swap.addressLookupTableAddresses, ...[...swap.setupInstructions, swap.swapInstruction, swap.cleanupInstruction].flatMap((i: any) => [i.programId, ...i.accounts.map((a: any) => a.pubkey)])]) wanted.add(k);
  say(`Jupiter: ${Number(amount) / 1e8} ZEC = ${Number(q.outAmount) / 1e9} SOL, route ${q.routePlan.map((r: any) => r.swapInfo.label).join(" and ")}`);
}
const own = new Set([fillerKey.publicKey, ...[...wanted].filter((k) => k !== fillerKey.publicKey.toBase58()).map((m) => getAssociatedTokenAddressSync(new PublicKey(m), fillerKey.publicKey, true))].map(String));
wanted.add(ZEC_MINT.toBase58());
const store = (k: string, a: { lamports: number | bigint; data: Buffer; owner: string; executable?: boolean }) =>
  writeFileSync(join(accounts, k + ".json"), JSON.stringify({ pubkey: k, account: { lamports: Number(a.lamports), data: [a.data.toString("base64"), "base64"], owner: a.owner, executable: a.executable ?? false, rentEpoch: 0, space: a.data.length } }));
let programs = 0, saved = 0;
async function snapshot(list: string[]) {
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50), r = await mainnet.call("getMultipleAccounts", [part, { encoding: "base64" }]), more: string[] = [];
    for (const [n, k] of part.entries()) {
      const a = r.value[n];
      // The node has its own built-in programs, sysvars and SPL Token.
      if (!a || own.has(k) || k.startsWith("Sysvar") || a.owner === "NativeLoader1111111111111111111111111111111" || (a.executable && a.owner !== LOADER) || k === TOKEN_PROGRAM_ID.toBase58()) continue;
      const d = Buffer.from(a.data[0], "base64");
      if (a.owner === LOADER && a.executable) {
        more.push(new PublicKey(d.subarray(4, 36)).toBase58());
        programs++;
      }
      // Mainnet slots are in the future for a new node: the program and the address table would wait for them.
      if (a.owner === LOADER && !a.executable) d.writeBigUInt64LE(0n, 4);
      if (a.owner === "AddressLookupTab1e1111111111111111111111111") {
        d.writeBigUInt64LE(0n, 12);
        d[20] = 0;
      }
      // Rent of the local node is above the current mainnet one. We do not touch wSOL: there lamports are the money.
      const wsol = a.owner === TOKEN_PROGRAM_ID.toBase58() && d.length === 165 && new PublicKey(d.subarray(0, 32)).equals(NATIVE_MINT);
      store(k, { ...a, data: d, lamports: wsol ? a.lamports : Math.max(a.lamports, Math.ceil((d.length + 128) * 6960)) });
      saved++;
    }
    if (more.length) await snapshot(more);
  }
}
await snapshot([...wanted]);
const slot = await mainnet.call<number>("getSlot"), userZec = getAssociatedTokenAddressSync(ZEC_MINT, user.publicKey), zd = Buffer.alloc(AccountLayout.span);
AccountLayout.encode({ mint: ZEC_MINT, owner: user.publicKey, amount: 100_000_000n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, zd);
store(userZec.toBase58(), { lamports: 2_039_280, data: zd, owner: TOKEN_PROGRAM_ID.toBase58() });
say(`FORK, not mainnet: snapshot near slot ${slot}, accounts ${saved}, mainnet programs ${programs}, ZEC mint ${ZEC_MINT}`);

// 2. The node, our program, a pool with the real ZEC mint.
const children: ChildProcess[] = [];
process.on("exit", () => children.forEach((c) => c.kill("SIGKILL")));
const start = (name: string, cmd: string, args: string[], env = {}) => {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }), out = createWriteStream(join(logs, name + ".log"), { flags: "a" });
  p.stdout!.pipe(out, { end: false });
  p.stderr!.pipe(out, { end: false });
  children.push(p);
  return p;
};
const id = spawnSync("solana", ["address", "-k", join(root, "../program/target/deploy/zqash-keypair.json")], { encoding: "utf8" }).stdout.trim();
start("validator", "solana-test-validator", ["--reset", "--quiet", "--limit-ledger-size", "10000000", "--ledger", join(run, "ledger"), "--bpf-program", id, join(root, "../program/target/deploy/zqash.so"), "--account-dir", accounts, "--mint", deployer.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -31, () => false)); i++) if (i > 60) throw new Error("the node did not start, see " + logs);
const made = spawnSync(process.execPath, [join(root, "scripts/provision.ts"), LOCAL, "localnet", id, join(keys, "deployer.json"), join(run, "pool.json"), "0", ZEC_MINT.toBase58()], { encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const file = JSON.parse(readFileSync(join(run, "pool.json"), "utf8")) as PoolFile, pool = poolConfig(file);
assert.equal(file.testRate, undefined);
assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), [deployer], [[relayerKey, 3], [fillerKey, 0.1], [user, 1]].map(([k, sol]) => SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: (k as Keypair).publicKey, lamports: (sol as number) * 1e9 })))), "ok");

// 3. Jupiter: the answers are real, recorded with the snapshot (accounts of a live route change every minute). Refusals on command.
const jup = { mode: "ok" as "ok" | "429" | "no-route" | "too-big" | "moved", asked: 0, sizes: [] as string[] };
createServer(async (q, r) => {
  const chunks: Buffer[] = [];
  for await (const c of q) chunks.push(c as Buffer);
  const u = new URL(q.url!, JUP), end = (code: number, x: unknown, h = {}) => r.writeHead(code, { "content-type": "application/json", ...h }).end(JSON.stringify(x));
  jup.asked++;
  if (jup.mode === "429") return end(429, { error: "Too many requests" }, { "retry-after": "5" });
  if (u.pathname === "/quote") {
    const rec = recorded.get(u.searchParams.get("amount")!);
    // The steps of the rate set are requested from the live Jupiter.
    if (!rec) {
      const live = await fetch(JUPITER + q.url).catch(() => null);
      return live ? end(live.status, await live.json()) : end(502, {});
    }
    if (jup.mode === "no-route") return end(400, { error: "No routes found", errorCode: "NO_ROUTES_FOUND" });
    const max = u.searchParams.get("maxAccounts")!;
    if (jup.mode === "too-big") jup.sizes.push(max);
    const up = (x: string) => String((BigInt(x) * 110n) / 100n);
    return end(200, { ...rec.quote, max, ...(jup.mode === "moved" && { outAmount: up(rec.quote.outAmount) }) });
  }
  const b = JSON.parse(Buffer.concat(chunks).toString()).quoteResponse, { swap } = recorded.get(b.inAmount)!;
  if (jup.mode !== "too-big" || b.max === "18") return end(200, swap);
  end(200, { ...swap, swapInstruction: { ...swap.swapInstruction, accounts: [...swap.swapInstruction.accounts, ...Array.from({ length: 30 }, () => ({ pubkey: Keypair.generate().publicKey.toBase58(), isSigner: false, isWritable: false }))] } });
}).listen(8742, "127.0.0.1");

// 4. Services.
const env = {
  ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: data, ZQASH_RPC: LOCAL, ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, "relayer.json"), ZQASH_FILLER_KEY: join(keys, "filler.json"), ZQASH_FEED_URL: FEED, ZQASH_RELAY_URL: RELAY,
  ZQASH_FEED_PORT: "8741", ZQASH_RELAY_PORT: "8740", ZQASH_POLL_MS: "500", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_SWAP: "jupiter", ZQASH_JUPITER_URL: JUP, ZQASH_JUPITER_DEXES: DEXES, ZQASH_FILL_KEEP: "100000", ZQASH_PRIORITY: "1000", JUPITER_API_KEY: "",
};
const service = (n: string, fault = "") => start(n, process.execPath, [join(root, "src/bin", n + ".ts")], { ...env, ZQASH_FAULT: fault });
service("indexer");
service("relayer");
let filler = service("filler");
for (let i = 0; !existsSync(join(data, "feed/rates.json")); i++, await sleep(500)) if (i > 120) throw new Error("no rates.json, see " + logs);
while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false))) await sleep(300);
const dead = () => filler.exitCode !== null || filler.signalCode !== null;

const quotes = new HttpQuotes(FEED), ports = { feed: new HttpFeed(FEED), relay: new HttpRelay(RELAY), chain, quotes, prover: wasmProver(await loadWasm(), file.params) };
// The order deadline is 15 minutes from the "now" of the account. To expire it we shift the clock of the account, not of the program: about two minutes are left.
let shift = 0;
const accountKey = AccountKey.generate(), a = await Account.open({ key: accountKey, pool, store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps, now: () => unix() - shift }, true);
const main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) }, op = (id: string) => a.operations.find((x) => x.id === id) as SpendOp;
async function until(id: string, done = () => isFinal(op(id)), seconds = 300) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(500)) {
    await a.tick(main).catch(() => {});
    if (done()) return op(id);
    if (Date.now() > end) throw new Error(`${op(id).kind} ${op(id).state} ${op(id).error}`);
  }
}
const token = async (k: PublicKey) => { const [x] = await chain.accounts([k]); return x ? view(x.data).getBigUint64(64, true) : 0n; };
const fillerZec = getAssociatedTokenAddressSync(ZEC_MINT, fillerKey.publicKey), sol = (x: bigint) => `${Number(x) / 1e9} SOL`, balance = (k: PublicKey | string) => chain.balance(String(k));
const txOf = async (s: string) => chain.rpc.call("getTransaction", [s, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
async function settled(name: string, o: SpendOp, got: bigint) {
  const min = o.plan!.order!.terms.minOut, t = await txOf(o.signature!), out = BigInt(recorded.get(String(o.amount))!.quote.outAmount);
  assert.equal(o.state, "done");
  assert.ok(got >= min, "below the minimum");
  assert.equal(await token(fillerZec), 0n, "the filler has no ZEC left");
  say(`${name}: ${Number(o.amount) / 1e8} ZEC, minimum ${sol(min)}, received ${sol(got)}, quote ${sol(out)}, ${t.meta.computeUnitsConsumed} CU, tx ${Buffer.from(t.transaction[0], "base64").length} bytes, ${o.signature}`);
}
await until(await a.deposit(ZEC, 90_000_000n, main.address));
say("deposit 0.9 ZEC (real mint, fork)");

// A. Successful swaps: to a new wallet and into the hidden account.
const spent0 = await balance(fillerKey.publicKey), g = await until(await a.issue(ZEC, ZECS.good)), w = a.wallets.find((x) => x.index === g.walletIndex)!;
await settled("SUCCESS, to a new wallet", g, await balance(w.address));
const n = await until(await a.convert(ZEC, ZECS.note));
await settled("SUCCESS, into hidden SOL", n, a.balance(SOL).total);
say(`filler for two swaps: ${(await balance(fillerKey.publicKey)) - spent0} lamports (gas fee minus network fees and token account rent)`);

// B. Killing the process: before sending, right after it and after confirmation.
for (const point of ["filler:signed", "filler:sent", "filler:landed"]) {
  filler.kill("SIGKILL");
  while (!dead()) await sleep(50);
  filler = service("filler", point);
  const sol0 = a.balance(SOL).total, id = await a.convert(ZEC, ZECS.kill);
  await until(id, dead);
  say(`KILLED (SIGKILL) at ${point}, order ${op(id).state}`);
  await sleep(2000);
  filler = service("filler");
  const o = await until(id);
  await settled("  after a restart", o, a.balance(SOL).total - sol0);
}
assert.equal(new Set(a.history.filter((x) => x.order).map((x) => x.order!.nf1)).size, a.history.filter((x) => x.order).length, "every order once");

// C. Jupiter refusals: they pass as soon as it answers. Did not fit: we take a shorter route.
for (const mode of ["429", "no-route", "too-big"] as const) {
  const sol0 = a.balance(SOL).total, id = await a.convert(ZEC, ZECS.kill);
  await until(id, () => ["sent", "ordered"].includes(op(id).state));
  jup.mode = mode;
  jup.sizes = [];
  if (mode !== "too-big") {
    await until(id, () => op(id).state === "ordered");
    const asked = jup.asked;
    await sleep(15_000);
    assert.equal(op(id).state, "ordered");
    say(`refusal ${mode}: the order waits, requests in 15 seconds ${jup.asked - asked}`);
    jup.mode = "ok";
  }
  const o = await until(id);
  await settled(`  after refusal ${mode}${jup.sizes.length ? ", tried maxAccounts " + jup.sizes.join(", ") : ""}`, o, a.balance(SOL).total - sol0);
  jup.mode = "ok";
}

// D. Bad rate and expiry. One order: the minimum is above the market, the swap never starts. The other: the quote promises more than the chain gives.
for (const [mode, amount, over, what] of [["ok", ZECS.bad, 150n, "BAD RATE, the minimum is one and a half times above the market"], ["moved", ZECS.moved, 105n, "RATE MOVED between the quote and sending"]] as const) {
  jup.mode = mode;
  const market = BigInt(recorded.get(String(amount))!.quote.outAmount), zec0 = a.balance(ZEC).total, me0 = await balance(fillerKey.publicKey);
  ports.quotes = { minOut: async () => (market * over) / 100n } as unknown as HttpQuotes;
  shift = 770;
  const id = await a.convert(ZEC, amount);
  await until(id, () => op(id).state === "ordered");
  shift = 0;
  const { deadline } = op(id).plan!.order!.terms;
  assert.equal(a.balance(ZEC).total, zec0 - amount - 25_000n);
  say(`${what}: order open, ${Number(deadline) - unix()} s until the deadline`);
  await sleep(1000 * (Number(deadline) - unix() - 3));
  await a.tick(main);
  assert.equal(op(id).state, "ordered", "neither filled nor refunded before the deadline");
  const o = await until(id);
  assert.equal(o.state, "refunded");
  assert.equal(a.balance(ZEC).total, zec0 - 25_000n);
  assert.equal(await token(fillerZec), 0n);
  say(`  EXPIRED, the service returned ${Number(amount) / 1e8} ZEC to the account ${unix() - Number(deadline)} s after the deadline, the filler spent ${me0 - (await balance(fillerKey.publicKey))} lamports, ${o.signature}`);
}
ports.quotes = quotes;

// E. Result: another device sees the same, the pool holds exactly what it owes.
const b = await Account.open({ key: accountKey, pool, store: new MemoryStore(), ports }, true);
await b.tick();
assert.deepEqual([b.balance(SOL), b.balance(ZEC), b.history], [a.balance(SOL), a.balance(ZEC), a.history]);
const [p, v] = await chain.accounts([pool.pool, PublicKey.findProgramAddressSync([Buffer.from("vault"), pool.pool.toBytes(), Uint8Array.of(2)], pool.programId)[0]]), d = view(p!.data);
assert.equal(d.getBigUint64(256 + 32, true), a.balance(SOL).total);
assert.equal(d.getBigUint64(352 + 32, true), a.balance(ZEC).total);
assert.equal(view(v!.data).getBigUint64(64, true), a.balance(ZEC).total + d.getBigUint64(352 + 56, true));
const reasons = [...new Set(readFileSync(join(logs, "filler.log"), "utf8").split("\n").map((l) => /"reason":"([^"]+)"/.exec(l)?.[1]).filter(Boolean))];
say(`the money adds up: SOL ${a.balance(SOL).total}, ZEC ${a.balance(ZEC).total}; waiting reasons in the log: ${reasons.join(", ")}`);
say("FORK, not mainnet: all signatures above exist only on the local node");
writeFileSync(join(run, "report.txt"), report.join("\n") + "\n");
process.exit(0);
