// Tiers, tickets, buying and the admin panel on a real network with real processes.
//   node tiers/e2e.ts localnet <key folder> [--serve]          starts the services itself; --serve: keep them running for a browser
//   node tiers/e2e.ts devnet <key folder> <relay url> <site url> <password file>   through the released services
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, Transaction, type VersionedTransaction } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeMintInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { Account, AccountKey, MemoryStore, SOL, TicketBook, base64, hex, isFinal, unbase64, type Relay } from "../../packages/account/src/index.ts";
import { ed25519 } from "@noble/curves/ed25519.js";
import { writePassword } from "../admin/auth.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";
import { HttpTicketReturns, HttpTiers } from "./client.ts";
import { createTicketKey } from "./keys.ts";

const [net, keys, ...rest] = process.argv.slice(2), serve = rest.includes("--serve");
if ((net !== "localnet" && net !== "devnet") || !keys) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run", net), data = join(run, "panel"), local = net === "localnet", ONE = 1_000_000_000n;
const file = JSON.parse(readFileSync(local ? join(run, "pool.json") : join(root, "deploy/pool.devnet.json"), "utf8")) as PoolFile, pool = poolConfig(file);
const base = Number(process.env.ZQASH_E2E_PORT ?? 8750), here = (n: number) => `http://127.0.0.1:${base + n}`;
const rpc = local ? process.env.ZQASH_RPC ?? "http://127.0.0.1:8899" : "https://api.devnet.solana.com", urls = [rpc, ...(!local && process.env.HELIUS_API_KEY ? [`https://devnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`] : [])];
const chain = new RpcChain(new Rpc(urls, { paceMs: local ? 0 : 120 })), key = (n: string) => loadKey(join(keys, `${net}-${n}.json`)), deployer = key("deployer");
const RELAY = local ? here(0) : rest[0]!, FEED = local ? here(1) : RELAY + "/feed", TIERS = local ? here(2) : rest[1]! + "/api", ADMIN = local ? here(3) : rest[1]!;
const say = (step: string, tx = "") => console.log(new Date().toISOString().slice(11, 19), step, tx);
const password = local ? "local test password" : readFileSync(rest[2]!, "utf8").trim(), kids: ChildProcess[] = [];

if (local) {
  rmSync(data, { recursive: true, force: true });
  mkdirSync(join(data, "logs"), { recursive: true });
  createTicketKey(join(data, "keys/ticket.json"));
  writePassword(join(data, "keys/password.json"), password);
  const env = {
    ...process.env, ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: join(data, "data"), ZQASH_FEED_DIR: join(data, "feed"), ZQASH_RPC: rpc, ZQASH_FEE_SOL: "1", ZQASH_FEE_ZEC: "1", ZQASH_RELAYER_KEY: join(keys, "localnet-relayer.json"), ZQASH_COMMITMENT: "confirmed",
    ZQASH_FEED_URL: FEED, ZQASH_FEED_PORT: String(base + 1), ZQASH_RELAY_URL: RELAY, ZQASH_RELAY_PORT: String(base), ZQASH_POLL_MS: "400", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_TIERS_PER_MIN: "10000",
    ZQASH_SETTINGS: join(data, "settings/settings.json"), ZQASH_STATUS_DIR: join(data, "status"), ZQASH_TICKET_KEY: join(data, "keys/ticket.json"), ZQASH_TIERS_KEYS: join(data, "keys"), ZQASH_TIERS_PORT: String(base + 2), ZQASH_TIERS_URL: TIERS,
    ZQASH_ADMIN_PORT: String(base + 3), ZQASH_ADMIN_PASSWORD_FILE: join(data, "keys/password.json"), ZQASH_ADMIN_PAGE: join(root, "dist-panel/page"), ZQASH_INSECURE_COOKIE: "1", ZQASH_WATCH: "indexer,relayer,tiers", ZQASH_WATCH_MS: "3000", JUPITER_API_KEY: "", HELIUS_API_KEY: "",
  };
  for (const [name, path] of [["indexer", "src/bin/indexer.ts"], ["relayer", "src/bin/relayer.ts"], ["tiers", "tiers/bin/tiers.ts"], ["admin", "admin/bin/admin.ts"]] as const) {
    const p = spawn(process.execPath, [join(root, path)], { env, stdio: ["ignore", "pipe", "pipe"] }), out = createWriteStream(join(data, "logs", name + ".log"));
    p.stdout!.pipe(out);
    p.stderr!.pipe(out);
    kids.push(p);
  }
  process.on("exit", () => kids.forEach((p) => p.kill("SIGKILL")));
  process.on("SIGTERM", () => process.exit(0));
}
async function send(name: string, signers: Keypair[], ixs: Parameters<typeof legacyTx>[2]) {
  const t = legacyTx(await chain.blockhash(), signers, ixs);
  assert.equal(await deliver(chain, t), "ok", name);
  return t.signature;
}
const fund = async (to: PublicKey, want: bigint) => {
  const have = await chain.balance(to.toBase58());
  if (have < want) await send("fund", [deployer], [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: to, lamports: want - have })]);
};
if (local) await fund(key("relayer").publicKey, 5n * ONE);
for (const u of [RELAY + "/health", TIERS + (local ? "/health" : "/v1/config"), FEED + "/index.json"]) for (let i = 0; !(await fetch(u).then((r) => r.ok, () => false)); i++) (assert.ok(i < 100, u + " did not start"), await sleep(300));

// The admin panel as the admin
let cookie = "";
const admin = async (path: string, body?: unknown): Promise<any> => {
  const r = await fetch(ADMIN + "/admin/api/" + path, body === undefined ? { headers: { cookie } } : { method: "POST", body: JSON.stringify(body), headers: { cookie, "content-type": "application/json", "x-zqash-admin": "1" } });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error}`);
  cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return j;
};
const set = async (section: string, value: unknown) => admin("settings", { section, value, rev: (await admin("state")).settings.rev });
await admin("login", { password });
const tiers = new HttpTiers(TIERS, "app.zqash.xyz"), started = await admin("state"), oldToken = started.settings.token;
const signChange = async (body: object) => {
  const p = await admin("pool/prepare", body), t = Transaction.from(unbase64(p.tx));
  assert.equal(p.admin, deployer.publicKey.toBase58());
  t.partialSign(deployer);
  return (await admin("pool/send", { tx: base64(new Uint8Array(t.serialize())), text: p.text })).signature as string;
};
if (started.pool.feeSigner !== started.feeSigner) say("admin panel: the pool learned the reduced fee key", await signChange({ kind: "configure", paused: started.pool.paused, feeBps: started.pool.feeBps, feeSigner: started.feeSigner }));
if (oldToken.ca) await set("token", { ...oldToken, ca: "" });

// User
const user = Keypair.generate(), me = user.publicKey.toBase58(), accountKey = AccountKey.generate(), store = new MemoryStore(), relay: Relay = new HttpRelay(RELAY), sent: any[] = [];
await fund(user.publicKey, local ? 20n * ONE : 330_000_000n);
const main = { address: me, sign: async (t: Transaction) => (t.partialSign(user), t) }, { submit } = relay;
relay.submit = async (j) => (sent.push(j), submit.call(relay, j));
const prover = wasmProver(await loadWasm(), file.params), ports = { feed: new HttpFeed(FEED), relay, chain, quotes: new HttpQuotes(FEED), prover, discount: tiers };
for (let i = 0; (await tiers.config()).token; i++) (assert.ok(i < 30), await sleep(500));
const beta = await tiers.config();
assert.ok(!/token|"ca"|usd|price|plans|symbol/i.test(JSON.stringify(beta)));
say("beta: no token on the site, terms " + JSON.stringify(beta.plan));
const a = await Account.open({ key: accountKey, pool, store, ports, depositFeeBps: beta.feeBps }, true), book = new TicketBook({ key: accountKey, pool, store, publicKey: beta.ticketKey }), returns = new HttpTicketReturns(RELAY);
async function finish(id: string) {
  for (let i = 0; i < 600; i++) {
    await a.tick(main).catch((e) => console.log("  retry:", e.message));
    const o = a.operations.find((x) => x.id === id)!;
    if (isFinal(o)) return o;
    if (o.failures >= 3) throw new Error(o.error);
    await sleep(local ? 300 : 1000);
  }
  throw new Error("not finished");
}
const small = local ? ONE : 100_000_000n, first = await finish(await a.deposit(SOL, small, me));
assert.equal(a.history[0]!.fee, (small * BigInt(beta.feeBps)) / 10_000n);
say(`deposit in beta, fee ${beta.feeBps / 100}%`, first.signature);

// The test token and its CA in the admin panel
const mintPath = join(run, "test-token.json"), mintKey = local ? Keypair.generate() : loadKey(mintPath), market = new PublicKey(local ? loadKey(join(data, "keys/test-market.json")).publicKey : rest[3]!), shelf = getAssociatedTokenAddressSync(mintKey.publicKey, market);
if (!(await chain.accounts([mintKey.publicKey]))[0]) {
  const tx = await send("test token", [deployer, mintKey], [
    SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: mintKey.publicKey, lamports: await chain.rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMintInstruction(mintKey.publicKey, 6, deployer.publicKey, null),
    createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, shelf, market, mintKey.publicKey), createMintToInstruction(mintKey.publicKey, shelf, deployer.publicKey, 1_000_000_000_000_000n),
  ]);
  say("test token created " + mintKey.publicKey.toBase58(), tx);
}
if ((await chain.balance(market.toBase58())) < 2_000_000n) await fund(market, 2_000_000n);
const ca = mintKey.publicKey.toBase58();
// 0.02 SOL at this rate is 210 dollars: there is little money on devnet, and the threshold is real.
await set("token", { ca, symbol: "ZQASH", testPriceUsd: 0.01, testSolUsd: 10_500 });
// The service keeps the pool state for 10 seconds.
for (let i = 0; (await tiers.config()).plans?.[1]?.feeBps !== 10; i++) (assert.ok(i < 60), await sleep(500));
const live = await tiers.config();
say("admin panel: CA is set, tiers on the site: " + live.plans!.map((p) => `${p.name} from $${p.minUsd} ${p.wallets} wallets ${p.feeBps / 100}%`).join(", "));
assert.equal((await tiers.plan(me)).name, "Free");
await tiers.signIn({ address: me, signMessage: async (m) => ed25519.sign(m, user.secretKey.subarray(0, 32)) });
await book.collect(tiers, me, 1);

const buyer = { address: me, sign: async (t: VersionedTransaction) => (t.sign([user]), t) }, q = await tiers.quote(20_000_000n);
const bought = await tiers.buy(chain, buyer, 20_000_000n, { minOut: q.minOut });
assert.equal(bought.plan.name, "Holder");
say(`purchase for 0.02 SOL, tier at once ${bought.plan.name} ($${bought.plan.usd})`, bought.signature);
const mine = bought.plan;
await book.collect(tiers, me, mine.wallets);
assert.deepEqual(await book.status(a), { active: 0, tickets: 5 });

const second = await finish(await a.deposit(SOL, small, me, mine.feeBps));
assert.equal(a.history[0]!.fee, (small * 10n) / 10_000n);
say("deposit by tier, fee 0.1%", second.signature);
// We ask for more than allowed
const greedy = await a.deposit(SOL, small / 5n, me, 0);
await a.tick(main);
assert.match(a.operations.find((o) => o.id === greedy)!.error!, /lower than your tier/);
await a.cancel(greedy);
say("the service did not sign a fee below its tier");

const part = small / 5n, ticket = await book.take(a, mine.wallets), one = await finish(await a.issue(SOL, part, 0, ticket)), two = await finish(await a.issue(SOL, part, 0, await book.take(a, mine.wallets)));
assert.deepEqual([one.state, two.state], ["done", "done"]);
say("issue with a ticket", one.signature);
say("second issue", two.signature);
assert.deepEqual(await book.status(a), { active: 2, tickets: 3 });
const again = await finish(await a.issue(SOL, part, 0, ticket));
assert.deepEqual([again.state, again.error], ["cancelled", "ticket used"]);
say("the same ticket a second time: rejected, the money is in place");
const out = Keypair.generate().publicKey.toBase58(), free = await finish(await a.withdraw(SOL, part, out));
assert.equal(await chain.balance(out), part);
say("withdrawal without a ticket", free.signature);
const back = await finish(await a.sendBack(a.wallets[0]!.index));
assert.equal(a.history[0]!.type, "return");
await book.recover(a, returns, (x) => chain.balance(x));
assert.deepEqual(await book.status(a), { active: 1, tickets: 4 });
say("the wallet was returned, a new ticket came instead", back.signature);

// Another device
const store2 = new MemoryStore(), b = await Account.open({ key: accountKey, pool, store: store2, ports, depositFeeBps: beta.feeBps }, true), book2 = new TicketBook({ key: accountKey, pool, store: store2, publicKey: beta.ticketKey });
await b.tick();
await book2.collect(tiers, me, mine.wallets);
await book2.recover(b, returns, (x) => chain.balance(x));
assert.deepEqual(await book2.status(b), await book.status(a));
say("another device with the same key: the same tickets");

if (local) {
  // Everything on disk, by service
  const text = (d: string): string => readdirSync(d, { withFileTypes: true }).map((f) => (f.isDirectory() ? text(join(d, f.name)) : readFileSync(join(d, f.name)).toString("latin1"))).join("\n");
  const log = (n: string) => readFileSync(join(data, "logs", n + ".log"), "latin1"), files = (...n: string[]) => n.map((x) => readFileSync(join(data, "data", x), "latin1")).join("\n");
  const knowsMain = files("tickets.sqlite") + log("tiers") + text(join(data, "data/admin")) + log("admin") + text(join(data, "status")), knowsFresh = files("relay.sqlite", "spent-tickets.sqlite") + log("relayer");
  assert.ok(knowsMain.includes(me) && knowsFresh.includes(a.wallets[0]!.address), "there is something to search in");
  for (const w of a.wallets) assert.ok(!knowsMain.includes(w.address), "the tier service and the admin panel do not know fresh wallets");
  assert.ok(!knowsFresh.includes(me), "the relayer does not know the main one");
  const tickets = sent.filter((j) => j.ticket).map((j) => j.ticket);
  for (const t of tickets) for (const v of [hex(t.nonce), base64(t.nonce), base58.encode(t.nonce), Buffer.from(t.nonce).toString("latin1"), hex(t.mac)]) assert.ok(!knowsMain.includes(v), "nor the tickets");
  assert.ok(tickets.every((t) => Object.keys(t).sort().join() === "epoch,mac,nonce"));
  assert.ok(existsSync(join(data, "data/spent-tickets.sqlite")));
  say("files and logs of tiers, the admin panel and the relayer share nothing about a user");
}
for (let i = 0; i < 40 && (await a.maxSpend(SOL)) > 1_000_000n; i++) await finish(await a.withdraw(SOL, await a.maxSpend(SOL), me));
for (const w of a.wallets.filter((x) => x.index !== a.wallets[0]!.index)) await finish(await a.sendBack(w.index));
while ((await a.maxSpend(SOL)) > 1_000_000n) await finish(await a.withdraw(SOL, await a.maxSpend(SOL), me));
await sleep(local ? 16_000 : 20_000);
const team = { ...started.settings.team, wallets: [...new Set([...started.settings.team.wallets, me])], signatures: [...new Set([...started.settings.team.signatures, ...a.history.map((h) => h.signature)])] }, before = (await admin("state")).numbers;
await set("team", team);
const after = (await admin("state")).numbers;
say(`numbers: users ${before.users.deposits} deposits, after the "our tests" mark ${after.users.deposits}; tests ${after.team.deposits}, background ${after.background.deposits}`);
assert.ok(after.team.deposits >= 2 && after.users.deposits <= before.users.deposits - 2);
await set("token", { ...live.token, testPriceUsd: 0.01, testSolUsd: 10_500, ca: serve ? ca : oldToken.ca, symbol: "ZQASH" } as any).catch(async () => set("token", { ca: serve ? ca : oldToken.ca, symbol: "ZQASH", testPriceUsd: 0.01, testSolUsd: 10_500 }));
const h = await poolHealth(chain, pool);
assert.ok(h.vaults[0]! >= h.assets[0]!.total + h.assets[0]!.fees);
if (!local) await send("the rest", [user], [SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: deployer.publicKey, lamports: (await chain.balance(me)) - 5000n })]);
say("done");
if (serve) await new Promise(() => {});
process.exit(0);
