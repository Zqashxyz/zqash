// Bags on a mainnet FORK: nothing is sent to mainnet, we only read from it. Our real pool, its tree and its history are copied, the program is replaced
// with the new mainnet build: this is what an upgrade does. The coin is a live pump.fun coin (Token-2022), bought and sold through the real Jupiter and real pools.
//   node scripts/bags-fork.ts <CA> <mainnet zqash.so> <caddy> [--orders] [--stay]
// --orders: dark orders too (web/test/orders.mjs after bags.mjs). The filler is the real service. Its Jupiter is the real one behind a small proxy: routes and instructions
// come from mainnet, the amount in a quote is what the same swap gives on this node, because our whale has moved the price here and not on mainnet.
// The user of the browser (web/test/bags.mjs) asks this script to trade: http://127.0.0.1:9490/do/<step>.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { Account, AccountKey, FIRST_WIDE, MemoryStore, SOL, TAKE_GAS, bagAddress, bagVault, closeLimitIx, coinLabel, coins, configureBagsIx, limitAddress, readLimit, settlePartIx, takePartIx, unhex, encode, exportKeyFile, isFinal, limits, plainCoin, readBag, vaultAddress, view, type SeenEvent, type Statement } from "../../packages/account/src/index.ts";
import { JUPITER } from "../../packages/swap/src/index.ts";
import { DEFAULTS, type Settings } from "../admin/settings.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { poolChangeTx } from "../admin/chain-tx.ts";
import { OrdersDb } from "../src/orders-db.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, decodeChunk, poolConfig, wasmProver, type FeedIndex, type PoolFile, type RelayJob } from "../client/index.ts";
import { loadKey, writeAtomic } from "../src/config.ts";
import { PoolState, readTx, type RpcTx } from "../src/events.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx, v1Tx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const args = process.argv.slice(2), [CA, so, caddy] = args.filter((x) => !x.startsWith("--")) as [string, string, string], stay = args.includes("--stay"), ORDERS = args.includes("--orders");
if (!caddy) throw new Error("see the top of the file");
/** A live coin that takes a fee from every transfer: it must not get in. */
const TAXED = "2s9ycNwMgVCB4SWtXmTu14w1ospd88MVYZdHLVEHLdVC";
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/bags"), keys = join(run, "keys"), accounts = join(run, "accounts"), data = join(run, "data"), logs = join(run, "logs"), panel = join(run, "panel"), LOCAL = "http://127.0.0.1:8899", SITE = "http://127.0.0.1:9481", LOADER = "BPFLoaderUpgradeab1e11111111111111111111111", RELAY = "http://127.0.0.1:8760", FEED = "http://127.0.0.1:8761";
rmSync(run, { recursive: true, force: true });
for (const d of [keys, accounts, logs, panel, join(data, "relay/feed")]) mkdirSync(d, { recursive: true });
const report: string[] = [], say = (...x: unknown[]) => {
  report.push(`${new Date().toISOString().slice(11, 19)} ${x.join(" ")}`);
  console.log(report.at(-1));
  writeFileSync(join(run, "report.txt"), report.join("\n") + "\n");
};
const key = (n: string) => loadKey(join(keys, n + ".json")), bank = key("bank"), relayer = key("relayer"), admin = key("admin"), mainA = key("main-a"), mainB = key("main-b"), fillerKey = key("filler");
const file = JSON.parse(readFileSync(join(root, "deploy/pool.mainnet.json"), "utf8")) as PoolFile, pool = poolConfig(file), coin = new PublicKey(CA), sol = (x: bigint | string | number) => Number(x) / 1e9 + " SOL";
// The accounts of the two people are made here: their fresh wallets are known beforehand, and Jupiter can build the trades for them.
const a = AccountKey.generate(), b = AccountKey.generate(), wallet = (k: AccountKey, i: number) => Keypair.fromSecretKey(k.wallet(pool.cluster, i).secretKey);
writeFileSync(join(run, "account-a.json"), exportKeyFile(a));

// 1. Trades of the real Jupiter, then a snapshot of everything they touch and of our own pool.
const mainnet = new Rpc((process.env.ZQASH_MAINNET_RPC ?? "https://api.mainnet.solana.com,https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com").split(","), { paceMs: 400 }), wanted = new Set<string>([CA, TAXED, file.program, file.pool, file.tree, vaultAddress(pool, 1).toBase58(), vaultAddress(pool, 2).toBase58(), file.mints[0]!]);
interface Swap { out: bigint; swap: any }
/** Every trade goes through the same pool: the one that is copied. */
let venue = process.env.ZQASH_FORK_DEXES ?? "";
/** A coin paired with ZEC has no direct market to SOL: ZQASH_FORK_DEXES="Pump.fun,Whirlpool" names its curve and the one pool between SOL and ZEC. */
const HOPS = venue ? "" : "&onlyDirectRoutes=true";
async function trade(from: string, to: string, amount: bigint, who: PublicKey, slippage = 3000): Promise<Swap> {
  const q = (await (await fetch(`${JUPITER}/quote?inputMint=${from}&outputMint=${to}&amount=${amount}&slippageBps=${slippage}&maxAccounts=40${HOPS}${venue ? "&dexes=" + encodeURIComponent(venue) : ""}`)).json()) as any;
  assert.ok(q.outAmount, JSON.stringify(q));
  await sleep(1200);
  const swap = (await (await fetch(`${JUPITER}/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: q, userPublicKey: who.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: false }) })).json()) as any;
  assert.ok(swap.swapInstruction, JSON.stringify(swap));
  await sleep(1200);
  for (const k of [...swap.addressLookupTableAddresses, ...[...swap.setupInstructions, swap.swapInstruction].flatMap((i: any) => [i.programId, ...i.accounts.map((x: any) => x.pubkey)])]) wanted.add(k);
  venue ||= q.routePlan[0].swapInfo.label;
  say(`Jupiter: ${amount} ${from.slice(0, 4)} = ${q.outAmount} ${to.slice(0, 4)}, ${q.routePlan.map((r: any) => r.swapInfo.label).join(" and ")}`);
  return { out: BigInt(q.outAmount), swap };
}
const WSOL = NATIVE_MINT.toBase58(), buyA = await trade(WSOL, CA, ORDERS ? 1_000_000_000n : 50_000_000n, wallet(a, 0).publicKey), buyB = await trade(WSOL, CA, ORDERS ? 500_000_000n : 30_000_000n, wallet(b, 0).publicKey), round = (x: bigint) => x - (x % 10n ** BigInt(String(x).length - 2)), PART = round(buyA.out / 2n), BIT = round(buyB.out / 10n);
const sellA = await trade(CA, WSOL, PART, wallet(a, 1).publicKey);
// What the whale and the filler will ask for later: Jupiter may name other tables and accounts for other sums.
if (ORDERS && !HOPS) for (const [from, to, n] of [[CA, WSOL, BIT], [CA, WSOL, PART * 2n], [CA, WSOL, BIT / 10n], [file.mints[0]!, CA, 5_000_000n], [file.mints[0]!, CA, 100_000_000n], [file.mints[0]!, CA, 400_000_000n]] as const) for (const who of [bank.publicKey, fillerKey.publicKey]) await trade(from, to, n, who);
const people = [wallet(a, 0), wallet(a, 1), wallet(b, 0)].map((k) => k.publicKey), own = new Set(people.flatMap((p) => [p, getAssociatedTokenAddressSync(coin, p, true, TOKEN_2022_PROGRAM_ID), getAssociatedTokenAddressSync(NATIVE_MINT, p, true)]).map(String));
const store = (k: string, x: { lamports: number; data: Buffer; owner: string; executable?: boolean }) => writeFileSync(join(accounts, k + ".json"), JSON.stringify({ pubkey: k, account: { ...x, data: [x.data.toString("base64"), "base64"], executable: x.executable ?? false, rentEpoch: 0, space: x.data.length } }));
const taken = new Map<string, Buffer>(), code = PublicKey.findProgramAddressSync([new PublicKey(file.program).toBytes()], new PublicKey(LOADER))[0].toBase58(), next = readFileSync(so);
let was = 0;
async function snapshot(list: string[]) {
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50), r = await mainnet.call("getMultipleAccounts", [part, { encoding: "base64" }]), more: string[] = [];
    for (const [n, k] of part.entries()) {
      const x = r.value[n];
      if (!x || own.has(k) || k.startsWith("Sysvar") || x.owner.startsWith("NativeLoader") || (x.executable && x.owner !== LOADER) || [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((p) => p.toBase58() === k)) continue;
      let d = Buffer.from(x.data[0], "base64");
      if (x.owner === LOADER && x.executable) more.push(new PublicKey(d.subarray(4, 36)).toBase58());
      // Mainnet slots are in the future for a new node.
      if (x.owner === LOADER && !x.executable) d.writeBigUInt64LE(0n, 4);
      if (x.owner === "AddressLookupTab1e1111111111111111111111111") (d.writeBigUInt64LE(0n, 12), (d[20] = 0));
      // The upgrade: the same account with the new code. And a test admin instead of the real one, whose key is not here.
      if (k === code) (was = d.length - 45), (d = Buffer.concat([d.subarray(0, 45), next]));
      if (k === file.pool) d.set(admin.publicKey.toBytes(), 40);
      taken.set(k, d);
      const wsol = x.owner === TOKEN_PROGRAM_ID.toBase58() && d.length === 165 && new PublicKey(d.subarray(0, 32)).equals(NATIVE_MINT);
      // The minimum balance of an account is higher on a local node: the SOL vault gets the difference.
      store(k, { ...x, data: d, lamports: k === vaultAddress(pool, 1).toBase58() ? x.lamports + 890_880 - 329_600 : wsol ? x.lamports : Math.max(x.lamports, (d.length + 128) * 6960) });
    }
    if (more.length) await snapshot(more);
  }
}
await snapshot([...wanted]);
assert.ok(was, "the program is not on mainnet");
// The history of the pool, as every site reads it.
const remote = "https://relay.zqash.xyz/main/feed", folder = join(data, "relay/feed");
const index = (await (await fetch(remote + "/index.json")).json()) as FeedIndex, before: SeenEvent[] = [];
for (let n = 0; n * index.size < index.count; n++) {
  const name = String(n).padStart(6, "0") + ".json", bytes = new Uint8Array(await (await fetch(`${remote}/${name}`)).arrayBuffer());
  writeFileSync(join(folder, name), bytes);
  before.push(...decodeChunk(bytes));
}
writeFileSync(join(folder, "index.json"), JSON.stringify(index));
assert.equal(view(taken.get(file.tree)!).getBigUint64(48, true), BigInt(index.rootSeq), "somebody used the pool while we were copying it: run again");
const info = plainCoin({ owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 0n, data: taken.get(CA)! }, coin)!, label = coinLabel(taken.get(CA)!)!;
assert.ok(info?.t22, "the coin must be a plain Token-2022 one");
assert.equal(plainCoin({ owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 0n, data: taken.get(TAXED)! }, new PublicKey(TAXED)), null);
{
  // The bank has the taxed coin and sends it to the same fresh wallet later. The site finds coins in the history of a wallet, so it must be a real transfer.
  const d = Buffer.alloc(182);
  AccountLayout.encode({ mint: new PublicKey(TAXED), owner: bank.publicKey, amount: 123_000_000n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  d.set([2, 7, 0, 0, 0, 2, 0, 8, 0], 165);
  store(getAssociatedTokenAddressSync(new PublicKey(TAXED), bank.publicKey, true, TOKEN_2022_PROGRAM_ID).toBase58(), { lamports: 2_200_000, data: d, owner: TOKEN_2022_PROGRAM_ID.toBase58() });
}
if (!HOPS) {
  const d = Buffer.alloc(165);
  AccountLayout.encode({ mint: new PublicKey(file.mints[0]!), owner: bank.publicKey, amount: 10_000_000_000n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  store(getAssociatedTokenAddressSync(new PublicKey(file.mints[0]!), bank.publicKey).toBase58(), { lamports: 2_100_000, data: d, owner: TOKEN_PROGRAM_ID.toBase58() });
}
say(`FORK, not mainnet: ${taken.size} accounts. Our pool ${file.pool} with ${index.count} real events. The program was ${was} bytes, now ${next.length}. Coin ${CA} ($${label.symbol}, Token-2022)`);

// 2. The node and the services.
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
const must = (cmd: string, args: string[], env = {}, input?: string) => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env }, ...(input !== undefined && { input }) });
  assert.equal(r.status, 0, `${cmd} ${args[0]}: ${r.stderr.slice(-1500)}${r.stdout.slice(-1500)}`);
  return r.stdout;
};
start("validator", "solana-test-validator", ["--reset", "--quiet", "--limit-ledger-size", "10000000", "--ledger", join(run, "ledger"), "--account-dir", accounts, "--mint", bank.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -31, () => false)); i++, await sleep(500)) if (i > 200) throw new Error("the node did not start, see " + logs);
const send = async (signers: Keypair[], ixs: TransactionInstruction[]) => deliver(chain, legacyTx(await chain.blockhash(), signers, ixs));
const give = async (to: PublicKey, lamports: bigint) => assert.equal(await send([bank], [SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: to, lamports })]), "ok");
for (const [k, x] of [[relayer, 3n], [admin, 1n], [mainA, 3n], [mainB, 3n], [fillerKey, 1n]] as const) await give(k.publicKey, x * 1_000_000_000n);
const password = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url"), settingsPath = join(data, "settings/settings.json");
writeFileSync(join(run, "password.txt"), password, { mode: 0o600 });
must(process.execPath, ["admin/bin/password.ts", join(keys, "password.json")], {}, password + "\n");
const ticketPublic = must(process.execPath, ["tiers/bin/ticket-key.ts", join(keys, "ticket.json")]).trim().split("\n").at(-1)!;
const settings: Settings = { ...DEFAULTS, beta: { ...DEFAULTS.beta, wallets: 5 }, flags: { bags: "on", ...(ORDERS && { orders: "on" }) } };
writeAtomic(settingsPath, JSON.stringify(settings));
writeFileSync(join(run, "pool.json"), JSON.stringify(file));
const src = join(run, "src");
must("bash", [join(root, "scripts/drops-site.sh"), src, join(run, "pool.json"), ticketPublic], { ZQASH_SITE_DROPS: "0", ZQASH_SITE_BAGS: "1", ZQASH_SITE_ORDERS: ORDERS ? "1" : "0" });
const plain = { ZQASH_POOL: join(run, "pool.json"), ZQASH_RPC: LOCAL, ZQASH_FEED_URL: FEED, ZQASH_POLL_MS: "1000", HELIUS_API_KEY: "", JUPITER_API_KEY: "", ZQASH_PRIORITY: "20000", ...(ORDERS && { ZQASH_JUPITER_URL: "http://127.0.0.1:8898", ZQASH_PRICES_URL: "http://127.0.0.1:8898/price", ZQASH_FEE_ORDER: "3000000", ZQASH_ORDERS: join(data, "orders.sqlite") }) };
const relayEnv = { ...plain, ZQASH_DATA: join(data, "relay"), ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_FEE_TAKE: "3000000", ZQASH_RELAYER_KEY: join(keys, "relayer.json"), ZQASH_TICKET_KEY: join(keys, "ticket.json"), ZQASH_FEED_PORT: "8761", ZQASH_RELAY_PORT: "8760", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_PARALLEL: "2" };
const fillEnv = { ...plain, ZQASH_DATA: join(data, "relay"), ZQASH_FILLER_KEY: join(keys, "filler.json"), ZQASH_SWAP: "jupiter", ZQASH_FILL_KEEP: "100000" }, startFiller = (env = {}) => start("filler", process.execPath, [join(root, "src/bin/filler.ts")], { ...fillEnv, ...env });
const panelEnv = { ...plain, ZQASH_SETTINGS: settingsPath, ZQASH_SITE: "app.zqash.xyz", ZQASH_BEHIND_PROXY: "1", ZQASH_TIERS_PORT: "9430", ZQASH_ADMIN_PORT: "9431", ZQASH_TIERS_KEYS: keys, ZQASH_TICKET_KEY: join(keys, "ticket.json"), ZQASH_TIERS_PER_MIN: "10000", ZQASH_TIERS_URL: "http://127.0.0.1:9430", ZQASH_RELAY_URL: RELAY, ZQASH_BACKGROUND_DIR: join(data, "background"), ZQASH_ADMIN_PAGE: join(src, "services/dist-panel/page"), ZQASH_ADMIN_PASSWORD_FILE: join(keys, "password.json"), ZQASH_INSECURE_COOKIE: "1", ZQASH_WATCH: "tiers", ZQASH_WATCH_MS: "5000", ZQASH_STATUS_DIR: join(data, "status") };
// The local node does not know the real signatures of the copied history: for the indexer the question "what is new after this one" is asked without them.
const real = new Set(before.map((e) => e.signature));
createServer(async (q, r) => {
  const parts: Buffer[] = [];
  for await (const c of q) parts.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(parts).toString());
  if (real.has(body.params?.[1]?.until)) delete body.params[1].until;
  r.writeHead(200, { "content-type": "application/json" }).end(await (await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).text());
}).listen(8897, "127.0.0.1");
for (const n of ["indexer", "relayer"]) start(n, process.execPath, [join(root, "src/bin", n + ".ts")], { ...relayEnv, ...(n === "indexer" && { ZQASH_RPC: "http://127.0.0.1:8897" }) });
let filler = ORDERS ? startFiller() : null;
while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false))) await sleep(300);
start("tiers", process.execPath, ["--disable-warning=ExperimentalWarning", join(src, "services/dist-panel/tiers.mjs")], { ...panelEnv, ZQASH_DATA: join(data, "tiers") });
start("admin", process.execPath, ["--disable-warning=ExperimentalWarning", join(src, "services/dist-panel/admin.mjs")], { ...panelEnv, ZQASH_DATA: join(data, "admin") });
start("caddy", caddy, ["run", "--config", join(src, "Caddyfile"), "--adapter", "caddyfile"]);
for (let i = 0; !(await fetch(SITE + "/api/v1/config").then((r) => r.ok, () => false)); i++, await sleep(500)) if (i > 120) throw new Error("the site does not answer, see " + logs);

// 3. After the upgrade everything about coins is off, the rest of the pool is as it was.
const money = async () => { const h = await poolHealth(chain, pool); h.assets.forEach((x, i) => assert.ok(h.vaults[i]! >= x.total + x.fees, "the pool owes more than it has")); return h; };
const h0 = await money(), wasm = await loadWasm(), ports = { feed: new HttpFeed(FEED), relay: new HttpRelay(RELAY, FEED), chain, quotes: new HttpQuotes(FEED), prover: wasmProver(wasm, file.params) };
const [closed] = await chain.accounts([pool.pool]);
assert.ok(closed!.data.subarray(240, 256).every((x) => x === 0));
assert.deepEqual([h0.assets[0]!.total, h0.feeBps, h0.paused], [view(taken.get(file.pool)!).getBigUint64(256 + 32, true), file.depositFeeBps, false]);
say(`AFTER THE UPGRADE: the pool still owes ${sol(h0.assets[0]!.total)}, tree root ${index.root.slice(0, 8)}… is the same, coins are switched off`);

// 4. Trades for the browser and another person who hides the same coin.
const held = async (owner: PublicKey, mint = coin) => (await chain.tokenAccounts(owner.toBase58())).map((t) => AccountLayout.decode(t.data)).filter((d) => d.mint.equals(mint)).reduce((x, d) => x + d.amount, 0n);
async function swap(who: Keypair, s: Swap) {
  const conv = (i: any) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((x: any) => ({ ...x, pubkey: new PublicKey(x.pubkey) })), data: Buffer.from(i.data, "base64") });
  const tables = await chain.accounts(s.swap.addressLookupTableAddresses), bh = await chain.blockhash();
  const m = new TransactionMessage({ payerKey: who.publicKey, recentBlockhash: bh.blockhash, instructions: [...s.swap.computeBudgetInstructions, ...s.swap.setupInstructions, s.swap.swapInstruction, ...(s.swap.cleanupInstruction ? [s.swap.cleanupInstruction] : [])].map(conv) })
    .compileToV0Message(tables.map((t, i) => new AddressLookupTableAccount({ key: new PublicKey(s.swap.addressLookupTableAddresses[i]), state: AddressLookupTableAccount.deserialize(t!.data) })));
  const t = new VersionedTransaction(m);
  t.sign([who]);
  const signature = base58.encode(t.signatures[0]!);
  assert.equal(await deliver(chain, { raw: t.serialize(), signature, last: bh.lastValidBlockHeight }), "ok");
  return signature;
}
const wrap = (k: Keypair) => ({ address: k.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(k), t) });
const jobs: RelayJob[] = [], relayB = Object.assign(new HttpRelay(RELAY, FEED), {}), submit = relayB.submit.bind(relayB);
relayB.submit = async (j: RelayJob) => (jobs.push(structuredClone(j)), submit(j));
const B = await Account.open({ key: b, pool, store: new MemoryStore(), ports: { ...ports, relay: relayB }, depositFeeBps: file.depositFeeBps }, true);
async function finish(id: string, name: string) {
  const op = () => B.operations.find((o) => o.id === id)!;
  for (let i = 0; !isFinal(op()) || B.operations.some((o) => !isFinal(o)); i++, await sleep(700)) {
    await B.tick(wrap(mainB)).catch(() => {});
    if (i > 400) throw new Error(`${name}: ${op().state} ${op().error}`);
  }
  assert.equal(op().state, "done", name);
}
/** 6. Dark orders. The price of the coin grows on this node because our whale buys it. */
const conv = (i: any) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((x: any) => ({ ...x, pubkey: new PublicKey(x.pubkey) })), data: Buffer.from(i.data, "base64") });
async function bankTx(quote: any) {
  const swap = (await (await fetch(`${JUPITER}/swap-instructions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteResponse: { ...quote, outAmount: "2", otherAmountThreshold: "1" }, userPublicKey: bank.publicKey.toBase58(), wrapAndUnwrapSol: true }) })).json()) as any;
  assert.ok(swap.swapInstruction, JSON.stringify(swap).slice(0, 300));
  // Transaction v1, like the keeper: Jupiter may name address tables that are not on this node.
  return v1Tx(await chain.blockhash(), bank, [...swap.setupInstructions, swap.swapInstruction, ...(swap.cleanupInstruction ? [swap.cleanupInstruction] : [])].map(conv), 1_400_000, 0, 64 * 1024 * 1024);
}
/** With a pair to ZEC the whale pays the curve in ZEC: the pool between SOL and ZEC stays as it is on mainnet. */
const ZEC = file.mints[0]!, WHALE = HOPS ? { mint: WSOL, unit: 1_000_000_000, name: "SOL" } : { mint: ZEC, unit: 100_000_000, name: "ZEC" };
const realQuote = async (all: string) => {
  // With more accounts Jupiter goes through a third coin that is not on this node.
  const q = HOPS ? all : all.replace(/maxAccounts=\d+/, (x) => "maxAccounts=" + Math.min(36, Number(x.slice(12))));
  const r = await fetch(`${JUPITER}/quote?${q}${q.includes("inputMint=" + ZEC) ? "&onlyDirectRoutes=true" : HOPS}&dexes=${encodeURIComponent(venue)}`); return { status: r.status, j: (await r.json()) as any };
};
const sellQuery = (n: bigint) => `inputMint=${CA}&outputMint=${WSOL}&amount=${n}&slippageBps=50&maxAccounts=36`;
/** What the bank would get for so many coins on this node. */
async function localOut(quote: any): Promise<bigint> {
  const t = await bankTx(quote), before = await chain.balance(bank.publicKey.toBase58());
  const r = await chain.rpc.call<any>("simulateTransaction", [Buffer.from(t.raw).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [bank.publicKey.toBase58()] } }]);
  if (r.value.err) throw new Error("simulated sale: " + JSON.stringify(r.value.err) + r.value.logs?.slice(-4).join("; "));
  return BigInt(r.value.accounts[0].lamports) - before;
}
const localPrice = async (n = BIT) => Number(await localOut((await realQuote(sellQuery(n))).j)) / Number(n);
async function whale(lamports: bigint) {
  const q = (await realQuote(`inputMint=${WHALE.mint}&outputMint=${CA}&amount=${lamports}&slippageBps=50&maxAccounts=40`)).j;
  assert.equal(await deliver(chain, await bankTx(q)), "ok", "whale");
}
let basePrice = 0;
/** The price becomes `times` of what it was at the start. */
async function pump(times: number) {
  let now = await localPrice(), spent = 0n, reserve = 0;
  for (let i = 0; now < basePrice * times && i < 12; i++) {
    const x = reserve ? BigInt(Math.ceil(reserve * (Math.sqrt((basePrice * times) / now) - 1) * 1.03 * WHALE.unit)) + BigInt(WHALE.unit / 20) : BigInt(HOPS ? 2 * WHALE.unit : WHALE.unit / 5);
    await whale(x);
    const next = await localPrice();
    reserve = Number(x) / WHALE.unit / (Math.sqrt(next / now) - 1);
    reserve *= Math.sqrt(next / now);
    [now, spent] = [next, spent + x];
  }
  assert.ok(now >= basePrice * times);
  return say(`the whale bought for ${Number(spent) / WHALE.unit} ${WHALE.name} on this node: the price is ${(now / basePrice).toFixed(2)}x of the start`);
}
let proxied = 0;
if (ORDERS) {
  let usd: Record<string, any> = {}, at = 0;
  createServer(async (q, r) => {
    const parts: Buffer[] = [], end = (code: number, x: unknown) => r.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x));
    for await (const c of q) parts.push(c as Buffer);
    try {
      const u = new URL(q.url!, "http://x");
      if (u.pathname === "/price") {
        if (Date.now() - at > 60_000) (usd = (await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${WSOL}`)).json()) as any), (at = Date.now());
        const one = usd[WSOL], price = await localPrice();
        return end(200, { [WSOL]: one, [CA]: { usdPrice: (price / 1e9) * 10 ** taken.get(CA)![44]! * one.usdPrice, decimals: taken.get(CA)![44] } });
      }
      if (u.pathname === "/quote") {
        const ours = u.searchParams.get("inputMint") === CA;
        if (!ours) { const x = await fetch(JUPITER + q.url); return end(x.status, await x.json()); }
        proxied++;
        const { status, j } = await realQuote(u.searchParams.toString());
        if (!j.outAmount) return end(status, j);
        return end(200, { ...j, outAmount: String(await localOut(j)) });
      }
      const x = await fetch(JUPITER + q.url, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(parts).toString() });
      end(x.status, await x.json());
    } catch (e) {
      say("PROXY", (e as Error).message.slice(0, 400));
      end(503, {});
    }
  }).listen(8898, "127.0.0.1");
}
const steps: Record<string, () => Promise<unknown>> = {
  async open() {
    if (ORDERS) (await whale(BigInt(HOPS ? WHALE.unit : WHALE.unit / 20)), (basePrice = await localPrice()));
    // Before the switch the program refuses, whatever the site thinks.
    assert.equal(await send([admin], [configureBagsIx(pool, admin.publicKey, true, 1_000_000)]), "ok");
    return say("the admin switched coins on, 0.001 SOL for hiding one");
  },
  async buy() {
    const s = await swap(wallet(a, 0), buyA), taxed = new PublicKey(TAXED), ata = (o: PublicKey) => getAssociatedTokenAddressSync(taxed, o, true, TOKEN_2022_PROGRAM_ID);
    assert.equal(await send([bank], [
      createAssociatedTokenAccountIdempotentInstruction(bank.publicKey, ata(people[0]!), people[0]!, taxed, TOKEN_2022_PROGRAM_ID),
      createTransferCheckedInstruction(ata(bank.publicKey), taxed, ata(people[0]!), bank.publicKey, 100_000_000n, taken.get(TAXED)![44]!, [], TOKEN_2022_PROGRAM_ID),
    ]), "ok");
    say(`a coin with a transfer fee came to the same wallet: 100000000 units sent, ${await held(people[0]!, taxed)} arrived`);
    return say(`FRESH WALLET 1 of the user bought ${await held(people[0]!)} units of $${label.symbol} through Jupiter, ${s}`);
  },
  async stranger() {
    await finish(await B.deposit(SOL, ORDERS ? 1_500_000_000n : 300_000_000n, mainB.publicKey.toBase58()), "deposit");
    await finish(await B.issue(SOL, ORDERS ? 600_000_000n : 100_000_000n), "issue");
    await swap(wallet(b, 0), buyB);
    const n = await held(people[2]!);
    await finish(await B.sendBack(0, [], [CA]), "hide");
    assert.equal(coins.list(B)[0]!.total, n);
    return say(`ANOTHER PERSON bought and hid ${n} units of the same coin`);
  },
  async sell() {
    assert.equal(await held(people[1]!), PART);
    const was = await chain.balance(people[1]!.toBase58()), s = await swap(wallet(a, 1), sellA), now = await chain.balance(people[1]!.toBase58());
    assert.ok(now > was);
    return say(`FRESH WALLET 2 of the user sold ${PART} units it got from the hidden balance and paid the gas from the SOL that came with them: ${sol(was)} became ${sol(now)}, ${s}`);
  },
  part: async () => String(PART),
  ...(ORDERS && orderSteps()),
  attack,
};
const ran = new Set<string>();
createServer(async (q, r) => {
  const name = /^\/do\/(\w+)$/.exec(q.url ?? "")?.[1], f = name && steps[name];
  const end = (code: number, x: unknown) => r.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x));
  if (!f) return end(404, {});
  try {
    const x = await f();
    ran.add(name);
    end(200, { ok: x ?? true });
  } catch (e) {
    say("STEP FAILED", name, (e as Error).stack);
    end(500, { error: String(e) });
  }
}).listen(9490, "127.0.0.1").requestTimeout = 0;

// 5. Forged requests to the live relayer, then the honest one, then the same payment for a second coin.
async function attack() {
  const post = async (x: unknown) => { const r = await fetch(RELAY + "/v1/submit", { method: "POST", body: encode(x) as BodyInit }); return `${r.status} ${JSON.stringify(await r.json())}`; };
  const purse = () => chain.balance(relayer.publicKey.toBase58()), cost = await purse();
  jobs.length = 0;
  relayB.submit = async (j) => void jobs.push(structuredClone(j));
  const id = await coins.takeOut(B, FIRST_WIDE, BIT);
  for (let i = 0; jobs.length < 2; i++, await sleep(500)) (await B.tick().catch(() => {}), assert.ok(i < 100, "no requests"));
  const [issue, take] = [jobs.find((j) => !j.gas)!, jobs.find((j) => j.gas)!];
  const refuse = async (list: [string, (x: any) => void, RegExp][]) => {
    for (const [name, spoil, want] of list) {
      const x = structuredClone(take);
      spoil(x);
      const got = await post(x);
      say(`  refused [${name}]: ${got}`);
      assert.match(got, want, name);
    }
  };
  await refuse([["nobody paid for it", () => {}, /^5\d\d/]]);
  // The issue with the usual, smaller fee does not pay for a coin.
  assert.match(await post({ ...issue, statement: { ...issue.statement, fee: 1_000_000n } satisfies Statement }), /proof/);
  assert.equal(await purse(), cost, "the relayer has spent nothing on it");
  // Now it is paid for, and every other check has its turn.
  const to = wallet(b, 1).publicKey;
  await submit(issue);
  for (let i = 0; (await chain.balance(to.toBase58())) !== TAKE_GAS; i++, await sleep(500)) assert.ok(i < 100, "the issue did not come");
  await sleep(3000);
  const paid = await purse();
  await refuse([
    ["no payment named", (x) => delete x.gas, /format/], ["no coin named", (x) => delete x.mint, /format/], ["another coin", (x) => (x.mint = TAXED), /coin/],
    ["somebody else's wallet", (x) => (x.owner = mainB.publicKey.toBase58()), /recipient/], ["one unit more", (x) => (x.statement.amount += 1n), /proof/], ["another number", (x) => (x.statement.asset += 1), /proof/],
    ["the number of SOL", (x) => (x.statement.asset = 1), /format/], ["a fee in the coin", (x) => ((x.statement.fee = 1n), (x.statement.amount -= 1n)), /fee/], ["a flipped bit in the proof", (x) => (x.proof[50_000] ^= 1), /proof/],
  ]);
  assert.equal(await purse(), paid, "the relayer has spent nothing on it");
  relayB.submit = submit;
  await submit(take);
  await finish(id, "take");
  assert.deepEqual([await held(to), await chain.balance(to.toBase58())], [BIT, TAKE_GAS]);
  // A second coin request with a payment that is already used, and the same request once more.
  jobs.length = 0;
  relayB.submit = async (j) => void jobs.push(structuredClone(j));
  const second = await coins.takeOut(B, FIRST_WIDE, BIT);
  for (let i = 0; jobs.length < 2; i++, await sleep(500)) (await B.tick().catch(() => {}), assert.ok(i < 100, "no requests"));
  const again = jobs.find((j) => j.gas)!, got = [await post({ ...again, gas: take.gas }), await post(take)];
  say(`  refused [one payment for two coins]: ${got[0]}`);
  say(`  replay of a finished request changes nothing: ${got[1]}`);
  assert.match(got[0]!, /gas/);
  assert.match(got[1]!, /sent/);
  relayB.submit = submit;
  for (const j of [jobs.find((j) => !j.gas)!, again]) await relayB.submit(j);
  await finish(second, "second take");
  assert.equal(await held(to), BIT);
  const spent = cost - (await purse());
  say(`RELAYER: two coins taken out, its balance changed by ${sol(-spent)} (rent of the local node, not mainnet)`);
}
/** What the browser asks for, and at the end everything that can go wrong with orders of another person. */
function orderSteps(): Record<string, () => Promise<unknown>> {
  const configure = async (orders: boolean) => assert.equal(await send([admin], [configureBagsIx(pool, admin.publicKey, true, 1_000_000, orders)]), "ok");
  const cap = async (sol: bigint) => { const p = await poolHealth(chain, pool), { tx } = poolChangeTx(pool, p, { kind: "limits", asset: 1, cap: String(sol), minDeposit: String(p.assets[0]!.minDeposit) }, await chain.blockhash()); assert.equal(await send([admin], tx.instructions), "ok"); };
  const place = async (parts: { amount: bigint; minOut: bigint }[], life = 3600) => {
    // Only what is not the coin or the SOL of an operation still in work.
    const known = new Set(limits.list(B).map((o) => o.nf1));
    await finish(await limits.place(B, FIRST_WIDE, parts, life, 0n), "order");
    await B.tick();
    return limits.list(B).find((o) => !known.has(o.nf1))!.nf1;
  };
  const state = (nf1: string) => limits.list(B).find((o) => o.nf1 === nf1)!;
  const until = async (nf1: string, want: (o: ReturnType<typeof state>) => boolean, name: string, tries = 120) => {
    for (let i = 0; !want(state(nf1)); i++, await sleep(1000)) (await B.tick().catch(() => {}), assert.ok(i < tries, name + ": " + state(nf1).state));
    return state(nf1);
  };
  const cheap = async (n: bigint) => (await localOut((await realQuote(sellQuery(n))).j)) * 9n / 10n;
  return {
    ordersOn: async () => (await configure(true), say("the admin let new orders in")),
    pump2: () => pump(2.12),
    pump3: () => pump(3.2),
    pump5: () => pump(5.3),
    full: async () => { const h = await poolHealth(chain, pool); await cap(h.assets[0]!.total + 100_000_000n); return say("the SOL limit of the pool is almost reached: there is room for 0.1 SOL"); },
    room: async () => (await cap(50_000_000_000n), say("the limit is 50 SOL again, as on mainnet")),
    async siege() {
      await B.tick();
      const post = async (path: string, x: unknown) => { const r = await fetch(RELAY + path, { method: "POST", body: encode(x) as BodyInit }); return `${r.status} ${JSON.stringify(await r.json())}`; };
      const some = round(coins.list(B)[0]!.available / 12n), far = 40_000_000_000n;
      say(`ORDERS OF ANOTHER PERSON: ${coins.list(B)[0]!.available} units hidden, ${some} in an order`);
      // Spoiled requests: the fee transfer is honest and paid, the order is not.
      jobs.length = 0;
      relayB.submit = async (j) => void jobs.push(structuredClone(j));
      const id = await limits.place(B, FIRST_WIDE, [{ amount: some, minOut: far }], 3600, 0n);
      for (let i = 0; jobs.length < 2; i++, await sleep(500)) (await B.tick().catch(() => {}), assert.ok(i < 100, "no requests"));
      const [pay, order] = [jobs.find((j) => !j.targets)!, jobs.find((j) => j.targets)!];
      const refuse = async (list: [string, (x: any) => void, RegExp][]) => { for (const [name, spoil, want] of list) { const x = structuredClone(order); spoil(x); const got = await post("/v1/submit", x); say(`  refused [${name}]: ${got}`); assert.match(got, want, name); } };
      await refuse([["nobody paid for it", () => {}, /^5\d\d/]]);
      await submit(pay);
      await sleep(12_000);
      await refuse([
        ["no targets", (x) => delete x.targets, /format/], ["another price for the filler", (x) => (x.targets[0].minOut = 1_000_000_000n), /order targets/], ["another note for the proceeds", (x) => (x.targets[0].partial[0] ^= 1), /order targets/],
        ["more coins than in the proof", (x) => (x.statement.limit.parts[0].amount += 1n), /order terms/], ["a longer deadline", (x) => (x.statement.limit.deadline += 8n * 86_400n), /order deadline/], ["a deadline moved by a minute", (x) => (x.statement.limit.deadline += 60n), /proof/],
        ["the unsold rest to somebody else", (x) => (x.statement.limit.refundPartial[4] ^= 1), /proof|terms/], ["another cancel secret", (x) => (x.statement.limit.cancel[0] ^= 1), /proof/], ["another coin", (x) => (x.mint = TAXED), /coin/], ["one payment, a second coin instead", (x) => { delete x.targets; delete x.statement.limit; x.statement.action = 1; }, /format|recipient|proof/],
      ]);
      relayB.submit = submit;
      await submit(order);
      await finish(id, "honest order");
      await B.tick();
      const first = limits.list(B).find((o) => o.state === "open")!.nf1;
      say(`  a cancel with a wrong secret: ${await post("/v1/order/cancel", { nf1: first, secret: new Uint8Array(32) })}`);
      say(`  false targets for the filler: ${await post("/v1/order/share", { nf1: first, targets: [{ minOut: 1n, partial: new Uint8Array(32) }] })}`);
      assert.equal(state(first).state, "open");
      // A thief sends the instructions himself.
      const at = limitAddress(pool, unhex(first))[0], acc = readLimit((await chain.accounts([at]))[0], pool)!, info = { mint: coin.toBytes(), t22: true, decimals: taken.get(CA)![44]! }, target = order.targets![0]!, thief = bank;
      const hands = getAssociatedTokenAddressSync(coin, thief.publicKey, true, TOKEN_2022_PROGRAM_ID), base = { nf1: unhex(first), coin: info, filler: thief.publicKey, rentPayer: acc.rentPayer }, takeIt = takePartIx(pool, { ...base, fillerToken: hands, part: 0 });
      for (const [name, ixs] of [
        ["take without paying", [takeIt]], ["pay a tenth of the target", [takeIt, settlePartIx(pool, { ...base, target, pay: { exact: far / 10n } })]], ["name a lower target", [takeIt, settlePartIx(pool, { ...base, target: { ...target, minOut: 1n }, pay: { exact: 1n } })]],
        ["pay into another note", [takeIt, settlePartIx(pool, { ...base, target: { ...target, partial: new Uint8Array(32).fill(1) }, pay: { exact: far } })]], ["close it before the deadline", [closeLimitIx(pool, { nf1: unhex(first), mint: coin, rentPayer: acc.rentPayer })]], ["close it with a wrong secret", [closeLimitIx(pool, { nf1: unhex(first), mint: coin, rentPayer: acc.rentPayer, secret: new Uint8Array(32) })]],
      ] as [string, TransactionInstruction[]][]) {
        const got = await send([thief], [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs]).then(String, (e: Error) => /custom program error: 0x\w+/.exec(JSON.stringify((e as any).data ?? "") + e.message)?.[0] ?? e.message.slice(0, 120));
        say(`  the program refused [${name}]: ${got}`);
        assert.notEqual(got, "ok");
      }
      // The filler dies at every point of a sale and of a return, and does the work once.
      const gives = await cheap(some);
      for (const point of ["keeper:signed", "keeper:sent", "keeper:landed"]) {
        filler!.kill("SIGKILL");
        const nf1 = await place([{ amount: some, minOut: gives }]), dying = startFiller({ ZQASH_FAULT: point }), code = await new Promise((ok) => dying.on("exit", (_, s) => ok(s)));
        assert.equal(code, "SIGKILL", point);
        filler = startFiller();
        const o = await until(nf1, (o) => o.state === "sold", point);
        assert.ok(o.parts[0]!.got! >= gives);
        say(`  the filler was killed at ${point}: sold once, for ${sol(o.parts[0]!.got!)}, the target was ${sol(gives)}`);
      }
      for (const point of ["keeper:close-signed", "keeper:closed"]) {
        const nf1 = await place([{ amount: some, minOut: far }]);
        filler!.kill("SIGKILL");
        await limits.cancel(B, nf1);
        const dying = startFiller({ ZQASH_FAULT: point });
        assert.equal(await new Promise((ok) => dying.on("exit", (_, s) => ok(s))), "SIGKILL", point);
        filler = startFiller();
        await until(nf1, (o) => o.state === "cancelled", point);
        say(`  the filler was killed at ${point}: the coins came back once`);
      }
      // The filler lost its file: the account tells the targets again.
      filler!.kill("SIGKILL");
      const lost = await place([{ amount: some, minOut: gives }]), db = new OrdersDb(join(data, "orders.sqlite"));
      db.drop(lost);
      db.close();
      filler = startFiller();
      await sleep(15_000);
      assert.equal((await B.tick(), state(lost).state), "open");
      await until(lost, (o) => o.state === "sold", "lost targets", 200);
      say("  the filler lost the targets: the account told them again, sold");
      // A race: the cancel is sent while the sale is on its way.
      const race = { sold: 0, cancelled: 0 };
      for (let i = 0; i < 6; i++) {
        const nf1 = await place([{ amount: some / 3n, minOut: gives / 3n }]);
        await sleep(i * 1500);
        await limits.cancel(B, nf1).catch(() => {});
        const o = await until(nf1, (o) => o.state !== "open", "race");
        assert.equal(o.state === "sold", o.parts[0]!.got !== undefined);
        race[o.state as "sold"]++;
      }
      say(`  a race of a cancel and a sale, 6 times, the cancel 0 to 7.5 seconds after the order: sold ${race.sold}, returned ${race.cancelled}, never both`);
      // The deadline, with nobody asking.
      const short = await place([{ amount: some, minOut: far }], 600);
      say("  an order for 10 minutes: waiting for the deadline, the account is closed");
      await sleep(Math.max(0, state(short).deadline * 1000 - Date.now()) + 15_000);
      await until(short, (o) => o.state === "expired", "deadline");
      say("  the time ran out: the coins came back by themselves");
      await limits.cancel(B, first);
      await until(first, (o) => o.state === "cancelled", "the first one");
      const h = await chain.balance(fillerKey.publicKey.toBase58());
      return say(`ORDERS: the filler has ${sol(h)} of the 1 SOL it started with, quotes asked ${proxied}`);
    },
  };
}
say(`READY for web/test/bags.mjs: account ${join(run, "account-a.json")}, wallet ${join(keys, "main-a.json")}`);
if (stay) await new Promise(() => {});
for (let i = 0; !ran.has(ORDERS ? "siege" : "attack"); i++, await sleep(1000)) if (i > 3600) throw new Error("the browser did not finish");
await sleep(4000);

// 6. The money, the pool data and the same data from truncated logs.
const h = await money(), all = await ports.feed.events(0), bag = bagAddress(pool, coin), [record, vault] = await chain.accounts([bag, bagVault(pool, bag)]);
const inside = all.reduce((x, { event: e }) => (e.type === "deposit" && e.asset === FIRST_WIDE ? x + e.amount : e.type === "transact" && e.action === 1 && e.asset === FIRST_WIDE ? x - e.amount : e.type === "sold" ? x - e.amountIn : x), 0n);
assert.deepEqual([readBag(record, pool)!.total, view(vault!.data).getBigUint64(64, true)], [inside, inside]);
const A = await Account.open({ key: a, pool, store: new MemoryStore(), ports }, true);
await A.tick();
await B.tick();
assert.equal(coins.list(A).concat(coins.list(B)).reduce((x, c) => x + c.total, 0n) + (ORDERS ? limits.list(A).concat(limits.list(B)).filter((o) => o.state === "open").flatMap((o) => o.parts).reduce((x, p) => x + (p.got === undefined ? p.amount : 0n), 0n) : 0n), inside);
say(`THE MONEY ADDS UP: the vault of the coin holds ${inside} units, exactly what the two people have hidden; the pool owes ${sol(h.assets[0]!.total)} in SOL and has it`);
const sigs = (await chain.rpc.call<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [file.pool, { limit: 1000, commitment: "confirmed" }])).filter((x) => !x.err).reverse(), txs: RpcTx[] = [];
for (const s of sigs) txs.push(await chain.rpc.call("getTransaction", [s.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]));
const read = (cut: boolean) => {
  const s = new PoolState(file.program);
  for (const e of before) s.apply(e.event);
  return txs.flatMap((t) => readTx(cut ? { ...t, meta: { ...t.meta, logMessages: ["Log truncated"] } } : t, file.program, file.pool, s));
};
assert.deepEqual(read(true), read(false));
assert.equal(read(false).length, all.length - before.length);
writeFileSync(join(run, "coins-txs.json"), encode({ program: file.program, pool: file.pool, before, txs }));
say(`POOL DATA: ${read(false).length} new events after ${before.length} real ones, the same from cut logs`);
const cu = (n: number) => txs.filter((t) => t.transaction.message.instructions.some((i) => t.transaction.message.accountKeys[i.programIdIndex] === file.program && base58.decode(i.data)[0] === n)).map((t) => (t.meta as any).computeUnitsConsumed as number);
say(`CU: hiding ${cu(17).join(", ")}; taking out ${cu(18).join(", ")}${ORDERS ? `; opening an order ${cu(19).join(", ")}; a sale with the swap ${cu(20).join(", ")}; closing ${cu(22).join(", ")}` : ""} of 1400000`);
say("FORK, not mainnet: all signatures above exist only on the local node. DONE");
process.exit(0);
