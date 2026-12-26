// Dark Supply on a mainnet FORK: nothing is sent to mainnet, we only read from it. Our real program, pool, tree, history, $ZQASH and its vault are copied as they are.
//   node scripts/supply-fork.ts <caddy> [--stay]
// The user is a real browser: web/test/supply.mjs. It asks this script for the next step: http://127.0.0.1:19490/do/<step>.
// One thing differs from the real site: the 30 day period of fresh wallets ends some minutes after the start, not in January. Everything else is the code of the release.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AccountKey, bagAddress, bagVault, dropAddress, utf8, vaultAddress, view, type SeenEvent } from "../../packages/account/src/index.ts";
import { DEFAULTS, type Settings } from "../admin/settings.ts";
import { poolHealth } from "../admin/pool-view.ts";
import { HttpFeed, Rpc, RpcChain, decodeChunk, poolConfig, type FeedIndex, type PoolFile } from "../client/index.ts";
import { joinText } from "../drops/text.ts";
import { loadKey, writeAtomic } from "../src/config.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { curveAddress } from "../tiers/pump.ts";

const [caddy, stay] = process.argv.slice(2) as [string, string?];
if (!caddy) throw new Error("see the top of the file");
const CA = "67xChm6KNRBuWXrW74Xarp3VayzYgC4x2Eiug9qpump", coin = new PublicKey(CA), MINUTES = Number(process.env.ZQASH_FORK_PERIOD ?? 6), COIN = 1_000_000n, ZEC_IN = 2_400_000n;
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/supply"), keys = join(run, "keys"), accounts = join(run, "accounts"), data = join(run, "data"), logs = join(run, "logs"), panel = join(run, "panel"), LOCAL = "http://127.0.0.1:18899", SITE = "http://127.0.0.1:19481", LOADER = "BPFLoaderUpgradeab1e11111111111111111111111", RELAY = "http://127.0.0.1:18760", FEED = "http://127.0.0.1:18761";
rmSync(run, { recursive: true, force: true });
for (const d of [keys, accounts, logs, panel, join(data, "relay/feed")]) mkdirSync(d, { recursive: true });
const report: string[] = [], say = (...x: unknown[]) => {
  report.push(`${new Date().toISOString().slice(11, 19)} ${x.join(" ")}`);
  console.log(report.at(-1));
  writeFileSync(join(run, "report.txt"), report.join("\n") + "\n");
};
const key = (n: string) => loadKey(join(keys, n + ".json")), bank = key("bank"), relayer = key("relayer"), mainA = key("main-a"), open = key("open-holder"), treasury = key("treasury"), feeSigner = key("fee-signer");
const file = JSON.parse(readFileSync(join(root, "deploy/pool.mainnet.json"), "utf8")) as PoolFile, pool = poolConfig(file), scope = { cluster: pool.cluster, pool: pool.pool.toBytes() }, ZEC_MINT = new PublicKey(file.mints[0]!), vault = bagVault(pool, bagAddress(pool, coin));

// 1. The copy.
const mainnet = new Rpc((process.env.ZQASH_MAINNET_RPC ?? "https://api.mainnet.solana.com,https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com").split(","), { paceMs: 400 });
const store = (k: string, x: { lamports: number; data: Buffer; owner: string; executable?: boolean }) => writeFileSync(join(accounts, k + ".json"), JSON.stringify({ pubkey: k, account: { ...x, data: [x.data.toString("base64"), "base64"], executable: x.executable ?? false, rentEpoch: 0, space: x.data.length } }));
const taken = new Map<string, Buffer>();
async function snapshot(list: string[]) {
  const r = await mainnet.call("getMultipleAccounts", [list, { encoding: "base64" }]), more: string[] = [];
  for (const [n, k] of list.entries()) {
    const x = r.value[n];
    if (!x) continue;
    const d = Buffer.from(x.data[0], "base64");
    if (x.owner === LOADER && x.executable) more.push(new PublicKey(d.subarray(4, 36)).toBase58());
    // Mainnet slots are in the future for a new node.
    if (x.owner === LOADER && !x.executable) d.writeBigUInt64LE(0n, 4);
    // The key that signs reduced fees is not here: a test one instead.
    if (k === file.pool) d.set(feeSigner.publicKey.toBytes(), 104);
    taken.set(k, d);
    // The minimum balance of an account is higher on a local node: the SOL vault gets the difference.
    store(k, { ...x, data: d, lamports: k === vaultAddress(pool, 1).toBase58() ? x.lamports + 890_880 - 329_600 : Math.max(x.lamports, (d.length + 128) * 6960) });
  }
  if (more.length) await snapshot(more);
}
await snapshot([CA, file.program, file.pool, file.tree, vaultAddress(pool, 1).toBase58(), vaultAddress(pool, 2).toBase58(), file.mints[0]!, bagAddress(pool, coin).toBase58(), vault.toBase58(), curveAddress(CA)]);
const remote = "https://relay.zqash.xyz/main/feed", folder = join(data, "relay/feed"), index = (await (await fetch(remote + "/index.json")).json()) as FeedIndex, before: SeenEvent[] = [];
for (let n = 0; n * index.size < index.count; n++) {
  const name = String(n).padStart(6, "0") + ".json", bytes = new Uint8Array(await (await fetch(`${remote}/${name}`)).arrayBuffer());
  writeFileSync(join(folder, name), bytes);
  before.push(...decodeChunk(bytes));
}
writeFileSync(join(folder, "index.json"), JSON.stringify(index));
assert.equal(view(taken.get(file.tree)!).getBigUint64(48, true), BigInt(index.rootSeq), "somebody used the pool while we were copying it: run again");
const live = (await (await fetch("https://app.zqash.xyz/api/v1/config")).json()) as any, usd = live.token.usd as number, whole = (dollars: number) => BigInt(Math.round(dollars / usd)) * COIN;
const token = (mint: PublicKey, owner: PublicKey, amount: bigint, t22: boolean) => {
  const d = Buffer.alloc(t22 ? 170 : 165);
  AccountLayout.encode({ mint, owner, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  if (t22) d.set([2, 7, 0, 0, 0], 165);
  store(getAssociatedTokenAddressSync(mint, owner, true, t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID).toBase58(), { lamports: 2_300_000, data: d, owner: (t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID).toBase58() });
};
// The user holds $330 and hides $300 of it: what stays in the open is not enough for any tier. Another holder holds the same $300 in the open.
token(coin, mainA.publicKey, whole(330), true);
token(coin, open.publicKey, whole(300), true);
token(ZEC_MINT, bank.publicKey, 100_000_000n, false);
const wasHidden = view(taken.get(vault.toBase58())!).getBigUint64(64, true);
say(`FORK, not mainnet: ${taken.size} accounts, ${index.count} real events, $ZQASH at $${usd}, ${wasHidden / COIN} of it in the vault ${vault}`);

// 2. The node and the services of the release build.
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
start("validator", "solana-test-validator", ["--reset", "--quiet", "--rpc-port", "18899", "--faucet-port", "19900", "--gossip-port", "16001", "--dynamic-port-range", "16002-16050", "--limit-ledger-size", "10000000", "--ledger", join(run, "ledger"), "--account-dir", accounts, "--mint", bank.publicKey.toBase58()]);
const chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
for (let i = 0; !(await chain.blockHeight().then((h) => h > -31, () => false)); i++, await sleep(500)) if (i > 200) throw new Error("the node did not start, see " + logs);
const send = async (signers: Keypair[], ixs: TransactionInstruction[]) => assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), signers, ixs)), "ok");
for (const [k, x] of [[relayer, 3_000_000_000n], [mainA, 3_000_000_000n], [treasury, 300_000_000n]] as const) await send([bank], [SystemProgram.transfer({ fromPubkey: bank.publicKey, toPubkey: k.publicKey, lamports: x })]);
const password = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url"), settingsPath = join(data, "settings/settings.json");
must(process.execPath, ["admin/bin/password.ts", join(keys, "password.json")], {}, password + "\n");
const ticketPublic = must(process.execPath, ["tiers/bin/ticket-key.ts", join(keys, "ticket.json")]).trim().split("\n").at(-1)!;
const settings: Settings = { ...DEFAULTS, token: { ...DEFAULTS.token, ca: CA }, flags: { drops: "on", bags: "on", orders: "on" } };
writeAtomic(settingsPath, JSON.stringify(settings));
writeFileSync(join(run, "pool.json"), JSON.stringify(file));
// Period 694 begins some minutes from now.
const period = Math.floor(Date.now() / 1000) + MINUTES * 60, src = join(run, "src");
must("bash", [join(root, "scripts/drops-site.sh"), src, join(run, "pool.json"), ticketPublic], { ZQASH_SITE_BAGS: "1", ZQASH_SITE_ORDERS: "1", ZQASH_SITE_SUPPLY: "1", ZQASH_SITE_PORTS: "1", ZQASH_SITE_PERIOD: `${period} / (694 * 86_400)` });
const plain = { ZQASH_POOL: join(run, "pool.json"), ZQASH_RPC: LOCAL, ZQASH_FEED_URL: FEED, ZQASH_POLL_MS: "1000", HELIUS_API_KEY: "", JUPITER_API_KEY: "", ZQASH_PRIORITY: "20000", ZQASH_STATUS_DIR: join(data, "status") };
const relayEnv = { ...plain, ZQASH_DATA: join(data, "relay"), ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_FEE_TAKE: "3000000", ZQASH_RELAYER_KEY: join(keys, "relayer.json"), ZQASH_TICKET_KEY: join(keys, "ticket.json"), ZQASH_FEED_PORT: "18761", ZQASH_RELAY_PORT: "18760", ZQASH_SUBMITS_PER_MIN: "1000", ZQASH_READS_PER_MIN: "10000", ZQASH_PARALLEL: "2" };
const panelEnv = {
  ...plain, ZQASH_SETTINGS: settingsPath, ZQASH_SITE: "app.zqash.xyz", ZQASH_BEHIND_PROXY: "1", ZQASH_TIERS_PORT: "19430", ZQASH_ADMIN_PORT: "19431", ZQASH_DROPS_PORT: "19432", ZQASH_TIERS_KEYS: keys, ZQASH_TICKET_KEY: join(keys, "ticket.json"), ZQASH_TIERS_PER_MIN: "10000", ZQASH_DROPS_PER_MIN: "10000",
  ZQASH_TIERS_URL: "http://127.0.0.1:19430", ZQASH_RELAY_URL: RELAY, ZQASH_BACKGROUND_DIR: join(data, "background"), ZQASH_ADMIN_PAGE: join(src, "services/dist-panel/page"), ZQASH_ADMIN_PASSWORD_FILE: join(keys, "password.json"), ZQASH_INSECURE_COOKIE: "1", ZQASH_WATCH: "tiers,drops", ZQASH_WATCH_MS: "5000",
  ZQASH_DROPS_DIR: panel, ZQASH_DROPS_KEY: join(keys, "treasury.json"), ZQASH_DROPS_WALLET: treasury.publicKey.toBase58(), ZQASH_DROPS_OURS: [bank, relayer].map((k) => k.publicKey.toBase58()).join(), ZQASH_DROPS_GAP: "0-2", ZQASH_DROPS_DAY: "240",
};
// The local node does not know the real signatures of the copied history: for the indexer the question "what is new after this one" is asked without them.
const real = new Set(before.map((e) => e.signature));
createServer(async (q, r) => {
  const parts: Buffer[] = [];
  for await (const c of q) parts.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(parts).toString());
  if (real.has(body.params?.[1]?.until)) delete body.params[1].until;
  r.writeHead(200, { "content-type": "application/json" }).end(await (await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).text());
}).listen(18897, "127.0.0.1");
// From the copy too: the relayer has to know the same period.
for (const n of ["indexer", "relayer"]) start(n, process.execPath, [join(src, "services/src/bin", n + ".ts")], { ...relayEnv, ...(n === "indexer" && { ZQASH_RPC: "http://127.0.0.1:18897" }) });
while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false))) await sleep(300);
const built = (n: string) => start(n, process.execPath, ["--disable-warning=ExperimentalWarning", join(src, "services/dist-panel", n + ".mjs")], { ...panelEnv, ZQASH_DATA: join(data, n) });
["tiers", "admin", "drops"].forEach(built);
// The second copy of the tiers service for supply-live.mjs: the switch is on only there.
mkdirSync(join(run, "me/data"), { recursive: true });
writeFileSync(join(run, "me/settings.json"), JSON.stringify({ ...settings, flags: { ...settings.flags, supply: "on" } }));
start("tiers-me", process.execPath, ["--disable-warning=ExperimentalWarning", join(src, "services/dist-panel/tiers.mjs")], { ...panelEnv, ZQASH_DATA: join(run, "me/data"), ZQASH_STATUS_DIR: join(run, "me"), ZQASH_SETTINGS: join(run, "me/settings.json"), ZQASH_TIERS_PORT: "19440" });
start("caddy", caddy, ["run", "--config", join(src, "Caddyfile"), "--adapter", "caddyfile"]);
for (let i = 0; !(await fetch(SITE + "/api/v1/drops").then((r) => r.ok, () => false)); i++, await sleep(500)) if (i > 120) throw new Error("the site does not answer, see " + logs);

// 3. The switch in the admin panel, and a holder in the open.
const get = async (path: string) => (await fetch(SITE + path)).status, login = await fetch(SITE + "/admin/api/login", { method: "POST", headers: { "content-type": "application/json", "x-zqash-admin": "1" }, body: JSON.stringify({ password }) }), cookie = login.headers.get("set-cookie")!.split(";")[0]!;
const admin = async (path: string, body: object) => { const r = await fetch(SITE + "/admin/api/" + path, { method: "POST", headers: { "content-type": "application/json", "x-zqash-admin": "1", cookie }, body: JSON.stringify(body) }); assert.equal(r.status, 200, await r.clone().text()); };
const state = async () => ((await (await fetch(SITE + "/admin/api/state", { headers: { cookie } })).json()) as any).drops.state;
const until = async (what: string, f: () => Promise<unknown>, seconds = 600) => { for (const end = Date.now() + seconds * 1000; !(await f().catch(() => false)); await sleep(1000)) if (Date.now() > end) throw new Error(what + ": too long. " + JSON.stringify(await state()).slice(0, 800)); };
const flag = async (x: "on" | "off") => { const { settings: s } = (await (await fetch(SITE + "/admin/api/state", { headers: { cookie } })).json()) as any; await admin("settings", { section: "flags", value: { ...s.flags, supply: x }, rev: s.rev }); await sleep(1500); };
await admin("drops", { dailySol: 0 });
assert.deepEqual([await get("/api/v1/supply"), await get("/api/v1/drops/snaps")], [404, 404]);
const post = async (path: string, body: unknown) => (await (await fetch(SITE + "/api/v1/drops" + path, { method: "POST", body: JSON.stringify(body) })).json()) as any, wallet = open.publicKey.toBase58(), address = dropAddress(AccountKey.generate(), scope), n = await post("/nonce", { wallet });
await post("/join", { wallet, address, nonce: n.nonce, signature: base58.encode(ed25519.sign(utf8(joinText({ site: "app.zqash.xyz", wallet, address, ...n })), open.secretKey.subarray(0, 32))) });
await until("the open holder", async () => (await state()).connected === 1);
say(`READY. A period of fresh wallets ends at ${new Date(period * 1000).toISOString().slice(11, 19)}. The update is off: its addresses answer 404`);

const hiddenNow = async () => { const [v, m] = await chain.accounts([vault, coin]); return [view(v!.data).getBigUint64(64, true), view(m!.data).getBigUint64(36, true)] as const; };
const feed = new HttpFeed(FEED);
const steps: Record<string, () => Promise<unknown>> = {
  info: async () => ({ period, user: mainA.publicKey.toBase58(), amount: String(whole(300) / COIN), usd }),
  on: async () => (await flag("on"), say("the update is on")),
  off: async () => (await flag("off"), say("the update is off again")),
  async hidden() {
    const [h, s] = await hiddenNow();
    assert.equal(h - wasHidden, whole(300));
    return say(`IN THE VAULT ${h / COIN} of ${s / COIN} $ZQASH: ${(Number(h) / Number(s)) * 100}%`) ?? { share: (Number(h) / Number(s)) * 100 };
  },
  /** What a person does in Phantom with the key of the fresh wallet: every $ZQASH of it goes to the main wallet. Then nothing of the user may be left in the vault. */
  async back() {
    const k = AccountKey.parse((JSON.parse(readFileSync(join(run, "account.json"), "utf8")) as { key: string }).key), to = getAssociatedTokenAddressSync(coin, mainA.publicKey, true, TOKEN_2022_PROGRAM_ID);
    let moved = 0n;
    for (let i = 0; i < 12; i++) {
      const w = Keypair.fromSecretKey(k.wallet(pool.cluster, i).secretKey), from = getAssociatedTokenAddressSync(coin, w.publicKey, true, TOKEN_2022_PROGRAM_ID), [a] = await chain.accounts([from]), have = a ? AccountLayout.decode(a.data).amount : 0n;
      if (!have) continue;
      say(`FRESH WALLET ${w.publicKey.toBase58()} holds ${Number(have) / 1e6} $ZQASH and ${await chain.balance(w.publicKey.toBase58())} lamports`);
      await send([w], [createTransferCheckedInstruction(from, coin, to, w.publicKey, have, 6, [], TOKEN_2022_PROGRAM_ID)]);
      moved += have;
    }
    const [m] = await chain.accounts([to]), [h] = await hiddenNow(), main = AccountLayout.decode(m!.data).amount;
    assert.equal(moved, whole(300));
    assert.equal(main, whole(330));
    assert.equal(h, wasHidden);
    return say(`EVERYTHING IS BACK: ${Number(moved) / 1e6} $ZQASH moved to the main wallet, it has ${Number(main) / 1e6} as at the start, the vault has ${h}`);
  },
  share: async () => { const [h, s] = await hiddenNow(); return (Number(h) / Number(s)) * 100; },
  /** The last deposit of SOL by the user: what fee the pool took. */
  async fee() {
    const e = (await feed.events(0)).filter((x) => x.event.type === "deposit" && x.event.asset === 1 && base58.encode(x.event.depositor) === mainA.publicKey.toBase58()).at(-1)!.event;
    assert.ok(e.type === "deposit");
    const left = await fetch(SITE + "/api/v1/plan", { method: "POST", body: JSON.stringify({ wallet: mainA.publicKey.toBase58() }) }).then((r) => r.json()) as any;
    assert.equal(left.name, "Free");
    say(`DEPOSIT ${e.amount} lamports with a fee of ${e.fee}: ${Number(e.fee * 100_000n / e.amount) / 1000}%. By its open balance this wallet is on ${left.name}`);
    return Number((e.fee * 10_000n) / e.amount);
  },
  async drop() {
    const to = getAssociatedTokenAddressSync(ZEC_MINT, treasury.publicKey);
    await send([bank], [createAssociatedTokenAccountIdempotentInstruction(bank.publicKey, to, treasury.publicKey, ZEC_MINT), createTransferCheckedInstruction(getAssociatedTokenAddressSync(ZEC_MINT, bank.publicKey), ZEC_MINT, to, bank.publicKey, ZEC_IN, 8)]);

    // The first plan may be older: about the SOL that is there for the fees.
    await until("dry run", async () => { const p = (await state()).plan; return p?.lines.length === 2 && p.lamports === "0" && p.zec === String(ZEC_IN); });
    const s = await state(), dark = s.plan.lines.find((l: any) => l.wallet === "Hidden holder"), other = s.plan.lines.find((l: any) => l.wallet === wallet);
    assert.ok(dark && other && !JSON.stringify(s).includes("zqd1"), "the panel does not show drop addresses");
    say(`DRY RUN: ${ZEC_IN} units of ZEC for two holders: ${JSON.stringify(dark)} and in the open ${JSON.stringify(other)}`);
    await admin("drops", { approve: s.plan.id, running: true });
    await until("payouts", async () => (await state()).payouts === 2);
    say(`PAID: ${JSON.stringify((await state()).sent.map((x: any) => x.amount))}`);
    return { dark: String(dark.total), open: String(other.total) };
  },
  async end() {
    const h = await poolHealth(chain, pool);
    h.assets.forEach((x, i) => assert.ok(h.vaults[i]! >= x.total + x.fees, "the pool owes more than it has"));
    const bad = ["tiers", "drops", "relayer", "indexer"].map((n) => [n, readFileSync(join(logs, n + ".log"), "utf8").split("\n").filter((l) => /"error"|step failed|Unhandled/.test(l)).length]);
    say(`THE MONEY ADDS UP. Errors in the logs: ${JSON.stringify(bad)}`);
    say("FORK, not mainnet: every signature here exists only on the local node. DONE");
    if (stay !== "--stay") setTimeout(() => process.exit(0), 500);
  },
};
createServer(async (q, r) => {
  const f = steps[/^\/do\/(\w+)$/.exec(q.url ?? "")?.[1] ?? ""], end = (code: number, x: unknown) => r.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x));
  if (!f) return end(404, {});
  try {
    end(200, { ok: (await f()) ?? true });
  } catch (e) {
    say("STEP FAILED", q.url, (e as Error).stack);
    end(500, { error: String(e) });
  }
}).listen(19490, "127.0.0.1").requestTimeout = 0;
say("WAITING for the browser: web/test/supply.mjs");
