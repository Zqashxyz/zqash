// Tiers and the admin panel over HTTP: beta without traces of the token, tier by balance, tickets only for your own wallet, limited sign-in, journal, alerts, numbers.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { AccountLayout, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { base64, epochAt, hex, ticketSuite, u64le, type PoolConfig, type SeenEvent } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { Auth, writePassword } from "../admin/auth.ts";
import { Journal } from "../admin/journal.ts";
import { numbers } from "../admin/numbers.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { adminServer } from "../admin/server.ts";
import { gasState, relayerGas } from "../admin/relayer-gas.ts";
import { DEFAULTS, SettingsError, checkSettings, settingsReader } from "../admin/settings.ts";
import { report, scrub } from "../admin/status.ts";
import { Watch, problems, telegram, type Facts } from "../admin/watch.ts";
import { JupiterMarket, TestMarket } from "../tiers/buy.ts";
import { HttpTiers, TiersError } from "../tiers/client.ts";
import { TicketIssuerDesk } from "../tiers/issuer.ts";
import { createTicketKey, loadTicketKey } from "../tiers/keys.ts";
import { tiersServer } from "../tiers/server.ts";
import { Sessions } from "../tiers/session.ts";
import { TokenDesk, planFor } from "../tiers/token.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)), pub = (n: number) => key(n).publicKey;
const pool: PoolConfig = { programId: pub(1), pool: pub(2), tree: pub(3), cluster: new Uint8Array(32).fill(4), mints: [pub(5)] };
const signer = key(6), CA = pub(7).toBase58(), dir = mkdtempSync(join(tmpdir(), "zq-panel-")), settingsPath = join(dir, "settings.json"), ONE = 1_000_000_000n;
const NOW = Math.floor(Date.now() / 1000);
const u16 = (n: number) => Uint8Array.of(n & 255, n >> 8);
const poolData = (() => {
  const d = new Uint8Array(1024);
  d.set(new TextEncoder().encode("ZQPOOL01"));
  d.set(pub(9).toBytes(), 40); d.set(signer.publicKey.toBytes(), 104); d.set(pub(9).toBytes(), 136); d.set(u16(20), 234);
  d[238] = 1;
  d.set(u64le(5n * ONE), 256 + 32); d.set(u64le(100n * ONE), 256 + 40); d.set(u64le(10_000_000n), 256 + 48); d.set(u64le(ONE / 100n), 256 + 56); d[256 + 65] = 9;
  return d;
})();
const tokens = new Map<string, bigint>();
let vault = 5n * ONE + ONE / 100n;
/** Tokens outside the usual account of a wallet, and how many times the nodes were asked to search for them. */
const elsewhere = new Map<string, bigint>(), searches: string[] = [];
let searchDown = false;
const ataOf = (w: string) => getAssociatedTokenAddressSync(new PublicKey(CA), new PublicKey(w), true, TOKEN_2022_PROGRAM_ID).toBase58();
const held = (wallet: string, amount: bigint) => {
  const data = Buffer.alloc(165);
  AccountLayout.encode({ mint: new PublicKey(CA), owner: new PublicKey(wallet), amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
  return data;
};
const mintData = (() => { const d = new Uint8Array(82); d[44] = 6; d[45] = 1; return d; })();
const chain = {
  accounts: async (keys: (PublicKey | string)[]) => keys.map(String).map((k) => {
    if (k === pool.pool.toBase58()) return { owner: pool.programId.toBase58(), lamports: 1n, data: poolData };
    if (k === pool.tree.toBase58()) return { owner: pool.programId.toBase58(), lamports: 1n, data: new Uint8Array(1000) };
    if (k === CA) return { owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 1n, data: mintData };
    if (k === pub(9).toBase58()) return null;
    for (const [w, amount] of tokens) if (amount && k === ataOf(w)) return { owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 1n, data: new Uint8Array(held(w, amount)) };
    return { owner: "11111111111111111111111111111111", lamports: vault + 890_880n, data: new Uint8Array() };
  }),
  rent: async () => 890_880, blockhash: async () => ({ blockhash: base58.encode(new Uint8Array(32).fill(8)), lastValidBlockHeight: 100 }),
  rpc: { call: async (m: string, [wallet]: any[]) => {
    assert.equal(m, "getTokenAccountsByOwner");
    searches.push(wallet);
    if (searchDown) throw new Error("nodes do not answer (HTTP 429)");
    const x = [[ataOf(wallet), tokens.get(wallet)], [pub(77).toBase58(), elsewhere.get(wallet)]] as const;
    return { value: x.flatMap(([pubkey, n]) => (n ? [{ pubkey, account: { data: [held(wallet, n).toString("base64"), "base64"] } }] : [])) };
  } },
} as unknown as RpcChain;

createTicketKey(join(dir, "ticket.json"));
const ticketKey = loadTicketKey(join(dir, "ticket.json")), settings = settingsReader(settingsPath, ["demo"]), jupiter = { base: "http://127.0.0.1:1" }, desk = new TokenDesk(chain, { mainnet: false, jupiter });
const tiers = tiersServer({ settings, chain, pool, feeSigner: signer, issuer: new TicketIssuerDesk(join(dir, "issuer.sqlite"), ticketKey), sessions: new Sessions(new Uint8Array(32).fill(1), "app.zqash.xyz"), desk, market: new TestMarket(chain, desk, key(10)), ticketKey: ticketKey.public, behindProxy: true, perMinute: 1000 }).listen(0, "127.0.0.1");
const heard: string[] = [];
let telegramUp = true;
const bot = createServer(async (q, r) => {
  let s = "";
  for await (const b of q) s += b;
  if (telegramUp) heard.push(JSON.parse(s).text);
  r.writeHead(telegramUp ? 200 : 500).end("{}");
}).listen(0, "127.0.0.1");
await new Promise((r) => setTimeout(r, 50));
const at = (s: { address(): any }) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const notify = telegram("TOKEN", "42", at(bot)), watch = new Watch(join(dir, "status"), join(dir, "watch.json"), notify);
writePassword(join(dir, "password.json"), "correct horse battery");
const control = join(dir, "control.json"), ledger = join(dir, "ledger.json");
writeFileSync(ledger, JSON.stringify({ signatures: ["bg-sig"], wallets: [pub(20).toBase58()], ops: 1, heldSol: 1, feesTodaySol: 0, opsToday: 1, pending: 0, nextAt: 0, enabled: true }));
const events: SeenEvent[] = [];
const admin = adminServer({
  auth: new Auth(join(dir, "password.json")), journal: new Journal(join(dir, "journal.jsonl")), watch, settings, settingsPath, flags: ["demo"], controlPath: control, ledgerPath: ledger, dropsDir: join(dir, "drops"), chain, pool, cluster: "devnet", health: () => poolHealth(chain, pool), events: async () => events,
  facts: async () => ({}) as Facts, desk, feeSigner: async () => signer.publicKey.toBase58(), pageDir: join(dir, "nopage"), behindProxy: true, secure: true,
}).listen(0, "127.0.0.1");
await new Promise((r) => admin.once("listening", r));
after(() => [tiers, admin, bot].forEach((s) => (s.closeAllConnections(), s.close())));

const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(at(admin) + "/admin/api/" + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-zqash-admin": "1", ...headers } });
  return { code: r.status, cookie: r.headers.get("set-cookie") ?? "", body: (await r.json()) as any };
};
let session = "";
const signed = (path: string, body: unknown) => post(path, body, { cookie: session });
const raw = (path: string, body?: unknown) => fetch(at(tiers) + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
const person = (n: number) => ({ address: pub(n).toBase58(), signMessage: async (m: Uint8Array) => ed25519.sign(m, key(n).secretKey.subarray(0, 32)) });

test("sign-in: attempt limit, cookie, foreign page, nothing is visible without signing in", async () => {
  assert.ok(!readFileSync(join(dir, "password.json"), "utf8").includes("correct"));
  assert.equal((await fetch(at(admin) + "/admin/api/state")).status, 401);
  assert.equal((await post("settings", {})).code, 401);
  for (let i = 0; i < 5; i++) assert.equal((await post("login", { password: "wrong" + i }, { "x-forwarded-for": "1.1.1.1" })).code, 401);
  assert.equal((await post("login", { password: "correct horse battery" }, { "x-forwarded-for": "1.1.1.1" })).code, 429, "the right password waits too");
  // The address cannot be faked: we trust only the last one, Caddy writes it.
  assert.equal((await post("login", { password: "x" }, { "x-forwarded-for": "9.9.9.9, 1.1.1.1" })).code, 429);
  const ok = await post("login", { password: "correct horse battery" }, { "x-forwarded-for": "2.2.2.2" });
  assert.equal(ok.code, 200);
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/admin"]) assert.ok(ok.cookie.includes(flag));
  session = ok.cookie.split(";")[0]!;
  const alien = await fetch(at(admin) + "/admin/api/background", { method: "POST", body: "{}", headers: { cookie: session, "content-type": "text/plain" } });
  assert.equal(alien.status, 403);
  assert.throws(() => writePassword(join(dir, "p2"), "short"));
});
test("30 failures from different addresses also stop a brute force; it opens again in 15 minutes", () => {
  let now = 1_800_000_000;
  const a = new Auth(join(dir, "none.json"), () => now);
  for (let i = 0; i < 30; i++) assert.throws(() => a.login("ip" + i, "x"), { code: 401 });
  assert.throws(() => a.login("new", "x"), { code: 429 });
  now += 901;
  assert.throws(() => a.login("new", "x"), { code: 401 });
});
test("empty CA: neither the config, nor the tier, nor errors say anything about the token", async () => {
  const c = await (await raw("/v1/config")).text(), p = await (await raw("/v1/plan", { wallet: pub(30).toBase58() })).text();
  for (const t of [c, p]) assert.ok(!/token|"ca"|usd|price|holder|pro"|symbol|plans|beta|zqash"/i.test(t), t);
  assert.deepEqual(JSON.parse(p), { wallets: 1, feeBps: 20 });
  const nowhere = await raw("/v1/nothing", {}), buy = await raw("/v1/buy/quote", { lamports: "100000000" });
  assert.deepEqual([buy.status, await buy.text()], [nowhere.status, await nowhere.text()], "as if buying did not exist");
});
test("the admin panel turns the token on: tiers, prices, buying; bad values are not saved; a second tab does not overwrite", async () => {
  const state = async () => (await (await fetch(at(admin) + "/admin/api/state", { headers: { cookie: session } })).json()) as any;
  const rev = async () => (await state()).settings.rev;
  const set = async (section: string, value: unknown, r?: number) => signed("settings", { section, value, rev: r ?? (await rev()) });
  assert.equal((await set("token", { ...DEFAULTS.token, ca: "nonsense" })).code, 400);
  assert.match((await set("token", { ...DEFAULTS.token, ca: pub(9).toBase58() })).body.error, /no such token/);
  assert.equal((await set("token", { ca: CA, symbol: "ZQASH", testPriceUsd: 0.01, testSolUsd: 100 })).code, 200);
  assert.equal((await set("beta", { wallets: 2, feeBps: 20 }, 0)).code, 409);
  assert.equal((await set("plans", [{ ...DEFAULTS.plans[0], minUsd: 5 }])).code, 400);
  assert.equal((await set("plans", [DEFAULTS.plans[0], { name: "Bad", minUsd: 100, wallets: 1, feeBps: 90 }])).code, 400, "a higher tier is no worse than a lower one");
  assert.equal((await set("rev", 5)).code, 400);
  assert.equal((await set("flags", { demo: "on", other: "on" })).code, 200);
  assert.deepEqual((await state()).settings.flags, { demo: "on" });
  const seen = async () => ((await (await raw("/v1/config")).json()) as any).flags;
  assert.deepEqual(await seen(), ["demo"]);
  for (const hidden of ["admin", "off"]) {
    await set("flags", { demo: hidden });
    assert.deepEqual(await seen(), [], hidden + ": not a word about the update on the site");
  }
  const c = (await (await raw("/v1/config")).json()) as any;
  assert.deepEqual(c.token, { ca: CA, symbol: "ZQASH", decimals: 6, usd: 0.01 });
  assert.deepEqual(c.plans.map((p: any) => [p.name, p.minUsd, p.wallets, p.feeBps]), [["Free", 0, 1, 20], ["Holder", 200, 5, 10], ["Pro", 2000, 25, 5]]);
  const plan = async (whole: bigint) => (tokens.set(pub(30).toBase58(), whole * 1_000_000n), ((await (await raw("/v1/plan", { wallet: pub(30).toBase58() })).json()) as any));
  // 1 token costs a cent; 5% margin.
  assert.deepEqual([(await plan(0n)).name, (await plan(18_999n)).name, (await plan(19_000n)).name, (await plan(189_999n)).name, (await plan(1_000_000n)).name], ["Free", "Free", "Holder", "Holder", "Pro"]);
  assert.equal((await plan(20_000n)).next.name, "Pro");
  // A new number from the admin panel applies at once.
  assert.equal((await set("plans", [DEFAULTS.plans[0], { name: "Holder", minUsd: 50, wallets: 7, feeBps: 1 }])).code, 200);
  assert.deepEqual([(await plan(5000n)).name, (await plan(5000n)).wallets, (await plan(5000n)).feeBps], ["Holder", 7, 1]);
  await set("plans", DEFAULTS.plans);
  const q = (await (await raw("/v1/buy/quote", { lamports: "2000000000" })).json()) as any;
  assert.equal(q.out, "20000000000", "2 SOL at 100 dollars is 20,000 tokens at a cent each");
  for (const bad of ["0", "-1", "1e9", 5, "9".repeat(16)]) assert.equal((await raw("/v1/buy/quote", { lamports: bad })).status, 400);
  const log = (await state()).journal.map((j: any) => j.action);
  assert.ok(log.includes("settings: token") && log.includes("settings: plans") && log.includes("login failed") && log.includes("login blocked: too many attempts"));
  assert.ok(!readFileSync(join(dir, "journal.jsonl"), "utf8").match(/wrong\d|horse|1\.1\.1\.1/), "neither passwords nor login addresses");
});
test("tickets only for the wallet owner and no more than the tier gives", async () => {
  const c = new HttpTiers(at(tiers), "app.zqash.xyz"), me = person(30), epoch = epochAt(Date.now() / 1000);
  tokens.set(me.address, 20_000n * 1_000_000n);
  const blind = (n: number) => Array.from({ length: n }, () => ticketSuite(epoch).blind(crypto.getRandomValues(new Uint8Array(32)), ticketKey.public).blinded as Uint8Array);
  await assert.rejects(c.grant(epoch, blind(1)), (e: TiersError) => e.code === 401);
  await assert.rejects(new HttpTiers(at(tiers), "evil.example").signIn(me), (e: TiersError) => e.code === 401, "a signature for a foreign site");
  await assert.rejects(c.signIn({ address: pub(31).toBase58(), signMessage: me.signMessage }), (e: TiersError) => e.code === 401, "foreign wallet");
  await c.signIn(me);
  await assert.rejects(c.grant(epoch, blind(6)), /limit/);
  const five = blind(5), r = await c.grant(epoch, five);
  assert.deepEqual((await c.grant(epoch, five)).evaluated.map(hex), r.evaluated.map(hex), "a repeat gives the same result");
  await assert.rejects(c.grant(epoch, blind(1)), /limit/);
  await assert.rejects(c.grant(epoch - 1, blind(1)), /epoch/);
  const forged = c.session!.token.replace(me.address, pub(31).toBase58());
  assert.equal((await fetch(at(tiers) + "/v1/tickets", { method: "POST", body: "{}", headers: { authorization: "Bearer " + forged } })).status, 401);
});
test("Jupiter: the request is right, the key does not get into the error, a bad simulation is not signed", async () => {
  const asked: any[] = [], answers: any[] = [];
  const m = new JupiterMarket({ base: "https://jup", key: "SECRET-KEY", pauseMs: 1, fetch: (async (u: string, o: any) => (asked.push([u, o.body && JSON.parse(o.body)]), new Response(JSON.stringify(answers[0]), { status: answers.shift().status ?? 200 }))) as any }), s = { ...DEFAULTS, token: { ...DEFAULTS.token, ca: CA } };
  const q = { outAmount: "500", otherAmountThreshold: "495", priceImpactPct: "0.001" };
  answers.push(q, { swapTransaction: "AAAA", lastValidBlockHeight: 7 });
  assert.deepEqual(await m.build(s, pub(30).toBase58(), 5n, 100), { out: "500", minOut: "495", impactPct: 0.1, tx: "AAAA", lastValidBlockHeight: 7 });
  assert.ok(asked[0][0].includes(`outputMint=${CA}`) && asked[0][0].includes("amount=5&slippageBps=100"));
  assert.equal(asked[1][1].userPublicKey, pub(30).toBase58());
  answers.push(q, { simulationError: { error: "insufficient lamports" } });
  await assert.rejects(m.build(s, pub(30).toBase58(), 5n, 100), /not enough SOL/);
  answers.push({ status: 429 }, q);
  assert.equal((await m.quote(s, 5n, 100)).out, "500", "survived a 429");
  assert.ok(asked.at(-1)[0].startsWith("https://lite-api.jup.ag/"));
  answers.push(...Array(4).fill({ status: 429, error: "slow" }));
  await assert.rejects(m.quote(s, 5n, 100), (e: Error) => /429/.test(e.message) && !e.message.includes("SECRET"));
});
test("settings: a broken file does not silently turn the token off", () => {
  const p = join(dir, "s2.json"), read = settingsReader(p);
  assert.equal(read().token.ca, "");
  writeFileSync(p, JSON.stringify({ ...DEFAULTS, token: { ...DEFAULTS.token, ca: CA } }));
  assert.equal(read().token.ca, CA);
  writeFileSync(p, "{oops");
  assert.equal(read().token.ca, CA);
  assert.throws(() => settingsReader(p)(), "without valid settings the service does not pretend to be in beta");
  assert.throws(() => checkSettings({ ...DEFAULTS, relay: { feeSol: 1, feeZec: 0, maxDelayMin: 5 } }), SettingsError);
  assert.equal(planFor(DEFAULTS, 1e9).name, "Pro");
});
test("background operations: stop button and number checks", async () => {
  assert.equal((await signed("background", { enabled: true, opsPerDay: 48 })).body.control.enabled, true);
  assert.equal((await signed("background", { minSol: 5, maxSol: 1 })).code, 400);
  assert.equal((await signed("background", { opsPerDay: "a lot" })).code, 400);
  assert.equal(JSON.parse(readFileSync(control, "utf8")).opsPerDay, 48);
  await signed("background", { enabled: false });
  assert.equal(JSON.parse(readFileSync(control, "utf8")).enabled, false);
});
const gas = (free: bigint, locked: bigint | null = 0n) => ({ free, locked, deposits: locked ? 1 : 0 });
test("watchdog: calls once, says when it is fixed, reports errors without addresses; Telegram is down: it retries", async () => {
  process.env.ZQASH_STATUS_DIR = join(dir, "status");
  const facts = (over: Partial<Facts> = {}): Facts => ({ now: NOW, settings: DEFAULTS, beats: [{ service: "relayer", at: NOW, startedAt: 0, failures: 0 }], expected: ["relayer"], pool: null, feedRoot: null, balances: { relayer: gas(ONE) }, ...over });
  const healthy = await poolHealth(chain, pool), good = { pool: healthy, feedRoot: 0n };
  assert.deepEqual(problems(facts(good)), []);
  vault = ONE;
  assert.deepEqual(problems(facts({ ...good, pool: await poolHealth(chain, pool) })).map((p) => p.id), ["insolvent/1"]);
  vault = 5n * ONE + ONE / 100n;
  const low = facts({ ...good, balances: { relayer: gas(5n) } });
  telegramUp = false;
  await watch.step(low);
  assert.equal(heard.length, 0);
  assert.match(watch.lastNotifyError!, /HTTP 500/);
  assert.ok(!watch.lastNotifyError!.includes("TOKEN"));
  telegramUp = true;
  await watch.step(low);
  await watch.step({ ...low, now: low.now + 60 });
  assert.equal(heard.length, 1);
  assert.match(heard[0]!, /Relayer wallet is low/);
  await watch.step({ ...low, now: low.now + 7 * 3600, beats: [{ service: "relayer", at: low.now + 7 * 3600, startedAt: 0, failures: 0 }] });
  assert.equal(heard.length, 2, "important things are repeated");
  await watch.step(facts(good));
  assert.match(heard[2]!, /Fixed/);
  const who = pub(33).toBase58(), sig = base58.encode(new Uint8Array(64).fill(7));
  report("relayer", "temporary error", `simulate ${who} ${sig} https://rpc/?api-key=abc: Custom 101`);
  await watch.step(facts(good));
  const [e] = watch.errors;
  assert.ok(e!.error.includes("Custom 101") && !e!.error.includes(who) && !e!.error.includes(sig) && !e!.error.includes("abc"));
  assert.equal(e!.last % 3600, 0, "relayer error time rounded to the hour");
  await watch.step(facts(good));
  assert.equal(heard.length, 4, "the same error once");
  assert.equal(new Watch(join(dir, "status"), join(dir, "watch.json"), null).errors.length, 1, "a restart remembers");
  assert.equal(scrub("HTTP 503 -32005"), "HTTP 503 -32005");
  assert.ok(existsSync(join(dir, "watch.json")));
});
test("the relayer or the filler is low on SOL: a warning below 0.2 SOL, the threshold is in the settings", () => {
  const at = (relayer: bigint, filler: bigint, alerts = DEFAULTS.alerts) =>
    problems({ now: NOW, settings: { ...DEFAULTS, alerts }, beats: [], expected: [], pool: null, feedRoot: null, balances: { relayer: gas(relayer), filler } }).filter((p) => p.id.endsWith("-sol")).map((p) => [p.id, p.level]);
  assert.deepEqual(at(ONE / 5n, ONE / 5n), []);
  assert.deepEqual(at(ONE / 5n - 1n, ONE / 5n - 1n), [["relayer-sol", "critical"], ["filler-sol", "warning"]]);
  assert.deepEqual(at(ONE / 5n, ONE / 5n, { relayerSol: 0, fillerSol: 1 }), [["filler-sol", "warning"]]);
});
test("the deposit of a running operation is not a shortage", async () => {
  const at = (free: bigint, locked: bigint | null) => problems({ now: NOW, settings: DEFAULTS, beats: [], expected: [], pool: null, feedRoot: null, balances: { relayer: gas(free, locked) } }).filter((p) => p.id.startsWith("relayer")).map((p) => [p.id, p.level]);
  assert.deepEqual(at(75_600_000n, 237_700_000n), [], "0.0756 free and 0.2377 locked, as on December 25");
  assert.deepEqual(at(75_600_000n, 0n), [["relayer-sol", "critical"]]);
  assert.deepEqual(at(10_000_000n, 100_000_000n), [["relayer-sol", "critical"]], "low even with the deposit");
  assert.deepEqual(at(75_600_000n, null), [["relayer-deposits", "warning"]], "the nodes are silent: not called a shortage, not hidden");
  assert.deepEqual(at(ONE, null), []);
  // The network: buffers by address, what the list knows, and what each look sees.
  const me = pub(60).toBase58(), prog = pool.programId.toBase58(), LINE = 250_000_000n;
  let free = 0n, listDown = 0, balanceDown = false, looks = 0, onLook = () => {};
  const buffers = new Map<string, { lamports: bigint; owner: string }>(), listed = new Set<string>();
  const net = {
    balance: async () => { if (balanceDown) throw new Error("no answer"); return free; },
    accounts: async (k: string[]) => k.map((x) => (x === me ? { owner: "11111111111111111111111111111111", lamports: free, data: new Uint8Array() } : buffers.has(x) ? { ...buffers.get(x)!, data: new Uint8Array() } : null)),
    rpc: { call: async (m: string, [p, o]: any[]) => {
      assert.deepEqual([m, p, o.filters[1].memcmp], ["getProgramAccounts", prog, { offset: 8, bytes: me }]);
      looks++;
      if (listDown > 0) { listDown--; throw new Error("no answer"); }
      const r = [...listed].map((pubkey) => ({ pubkey }));
      onLook();
      return r;
    } },
  } as unknown as RpcChain;
  const see = async () => { looks = 0; const g = await relayerGas(net, pool.programId, me, LINE, { pauseMs: 1, limitMs: 200 }); return [g.free, g.locked, g.deposits, gasState(g, LINE)]; };
  const open = (n: number, lamports: bigint, inList = true) => { buffers.set(pub(n).toBase58(), { lamports, owner: prog }); if (inList) listed.add(pub(n).toBase58()); };
  free = 75_600_000n; open(61, 237_700_000n);
  assert.deepEqual(await see(), [75_600_000n, 237_700_000n, 1, "ok"]);
  free = 5_000_000n; open(62, 237_700_000n);
  assert.deepEqual(await see(), [5_000_000n, 475_400_000n, 2, "ok"], "two deposits");
  buffers.clear();
  assert.deepEqual([await see(), looks], [[5_000_000n, 0n, 0, "low"], 3], "the list lags behind, there are no buffers: low, and only after three looks");
  listed.clear(); free = 75_600_000n; open(61, 237_700_000n, false);
  onLook = () => listed.add(pub(61).toBase58());
  assert.deepEqual([await see(), looks], [[75_600_000n, 237_700_000n, 1, "ok"], 2], "the deposit left after the list was read: the second look finds it");
  onLook = () => { buffers.clear(); free = 313_300_000n; };
  assert.deepEqual(await see(), [313_300_000n, 0n, 0, "ok"], "it came back between the list and the balance: counted once");
  onLook = () => {}; free = 75_600_000n; open(61, 237_700_000n); listDown = 2;
  assert.deepEqual(await see(), [75_600_000n, 237_700_000n, 1, "ok"], "the node answered on the third try");
  listDown = Infinity;
  assert.deepEqual(await see(), [75_600_000n, null, 0, "unknown"]);
  free = LINE;
  assert.deepEqual(await see(), [LINE, null, 0, "ok"], "enough without the list");
  balanceDown = true;
  await assert.rejects(see(), /do not return/);
});
test("numbers: users without our operations, a fresh wallet is not counted as a new user", () => {
  const base = { pool: pool.pool.toBytes(), index: 0, rootSeq: 1n, root: [], cm: [], ct: new Uint8Array() } as any;
  const dep = (n: number, amount: bigint, signature: string): SeenEvent => ({ signature, time: 0, event: { type: "deposit", ...base, asset: 1, amount, fee: amount / 500n, depositor: pub(n).toBytes() } });
  const out = (n: number, amount: bigint, signature: string): SeenEvent => ({ signature, time: 0, event: { type: "transact", ...base, action: 1, asset: 1, amount, fee: 1n, recipient: pub(n).toBytes(), nf1: new Uint8Array([n]), nf2: new Uint8Array(), cm1: [], cm2: [], ct1: new Uint8Array(), ct2: new Uint8Array() } });
  const list = [dep(40, 1000n, "u1"), dep(40, 1000n, "u2"), out(50, 700n, "u3"), dep(50, 600n, "u4"), dep(20, 9000n, "b1"), out(51, 5000n, "bg-sig"), dep(60, 4000n, "t1"), out(61, 3000n, "t2")];
  const n = numbers(list, { signatures: ["bg-sig"], wallets: [pub(20).toBase58()] }, { signatures: ["t2"], wallets: [pub(60).toBase58()] });
  assert.deepEqual([n.users.wallets, n.users.deposits, n.users.returns, n.users.exits, n.users.depositVolume, n.users.exitVolume], [1, 2, 1, 1, { 1: "2000" }, { 1: "700" }]);
  assert.deepEqual([n.background.deposits, n.background.exits, n.background.depositVolume], [1, 1, { 1: "9000" }]);
  assert.deepEqual([n.team.deposits, n.team.exits], [1, 1]);
  // Everything before launch is ours: users include only what came after.
  const late = numbers([...list, { ...dep(41, 7n, "u9"), event: { ...dep(41, 7n, "u9").event, rootSeq: 2n } as any }], { signatures: ["bg-sig"], wallets: [pub(20).toBase58()] }, { signatures: [], wallets: [], until: 1 });
  assert.deepEqual([late.users.wallets, late.users.deposits, late.users.exits, late.background.deposits, late.team.deposits, late.team.returns], [1, 1, 0, 1, 3, 1]);
});
test("the admin panel shows neither operation signatures nor which wallet did what", async () => {
  events.push({ signature: "secret-user-sig", time: 0, event: { type: "deposit", pool: pool.pool.toBytes(), index: 0, rootSeq: 1n, root: [], cm: [], ct: new Uint8Array(), asset: 1, amount: 5n, fee: 0n, depositor: pub(40).toBytes() } as any });
  const t = await (await fetch(at(admin) + "/admin/api/state", { headers: { cookie: session } })).text();
  for (const x of ["secret-user-sig", "bg-sig", pub(40).toBase58(), pub(30).toBase58(), base64(ticketKey.secret), hex(ticketKey.secret)]) assert.ok(!t.includes(x), x);
});
test("we build the pool change, but only its admin can sign it", async () => {
  const p = (await signed("pool/prepare", { kind: "limits", asset: 1, cap: "5000000000", minDeposit: "1000000" })).body;
  assert.equal(p.admin, pub(9).toBase58());
  assert.equal((await signed("pool/send", { tx: p.tx, text: "x" })).code, 400, "without a signature we do not send");
  assert.equal((await signed("pool/prepare", { kind: "configure", paused: false, feeBps: 101 })).code, 400);
  assert.equal((await signed("pool/prepare", { kind: "limits", asset: 1, cap: "5", minDeposit: "10" })).code, 400);
  const bags = (await signed("pool/prepare", { kind: "bags", open: true, fee: 1_000_000 })).body, ix = Transaction.from(Buffer.from(bags.tx, "base64")).instructions[0]!;
  assert.deepEqual([...ix.data], [15, 1, 64, 66, 15, 0]);
  assert.equal(ix.keys[1]!.pubkey.toBase58(), pub(9).toBase58());
  for (const [open, fee] of [[true, 0], [true, 10_000_001], [false, -1], [1, 1_000_000], [true, 1.5]]) assert.equal((await signed("pool/prepare", { kind: "bags", open, fee })).code, 400, String(fee));
  await post("logout", {}, { cookie: session });
  assert.equal((await signed("background", {})).code, 401);
});

test("a crowd of holders: the balance is read directly, the search nodes limit is asked once per wallet and its refusal takes nothing away", async () => {
  const d = new TokenDesk(chain, { mainnet: false, jupiter }), a = pub(60).toBase58(), b = pub(61).toBase58(), c = pub(62).toBase58();
  tokens.set(a, 500n);
  elsewhere.set(a, 30n);
  searches.length = 0;
  for (let i = 0; i < 20; i++) assert.equal(await d.balance(CA, a), 530n, "both accounts, the usual one is not counted twice");
  assert.equal(searches.length, 1);
  tokens.set(a, 900n);
  assert.equal(await d.balance(CA, a), 930n, "a purchase is visible at once");
  searchDown = true;
  tokens.set(b, 700n);
  assert.equal(await d.balance(CA, b), 700n, "the nodes refuse to search, the tier is in place");
  assert.equal(await d.balance(CA, c), 0n);
  searchDown = false;
});
test("drops in the panel: only the dry run on the screen can be approved, bad numbers are refused, the journal knows", async () => {
  const path = join(dir, "drops", "state.json");
  session = (await post("login", { password: "correct horse battery" })).cookie.split(";")[0]!;
  mkdirSync(join(dir, "drops"), { recursive: true });
  writeFileSync(path, JSON.stringify({ plan: { id: "aaaa" } }));
  assert.equal((await post("drops", { running: true })).code, 401);
  assert.equal((await signed("drops", { approve: "bbbb" })).code, 409);
  assert.equal((await signed("drops", { dailySol: -1 })).code, 400);
  const ok = await signed("drops", { approve: "aaaa", running: true, foreign: 1 });
  assert.deepEqual([ok.code, ok.body.control.approve, ok.body.control.running, ok.body.control.foreign], [200, "aaaa", true, undefined]);
  writeFileSync(path, JSON.stringify({ plan: null }));
  assert.equal((await signed("drops", { running: false })).body.control.running, false, "stop works whatever the dry run is");
  assert.match(readFileSync(join(dir, "journal.jsonl"), "utf8"), /"drops"/);
});
