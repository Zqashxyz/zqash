// Dark Supply: real proofs (wasm) of a real account against the real services over HTTP. Every way to count one token twice or to use what is already spent.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Account, AccountKey, HoldPurpose, MemoryStore, P, PoolMirror, SOL, TicketBook, base64, coins, depositIx, digestBytes, epochAt, feePeriod, hex, holdContext, holdJob, holdNeed, holdStep, nullifier, parseDropAddress, snapshotClaims, spentPlaces, sumOf, topNotes, transaction, u64le, unhex, utf8, view, type HeldNote, type HoldProof, type SeenEvent } from "../../packages/account/src/index.ts";
import { Wallet, World, options, settle } from "../../packages/account/test/sim.ts";
import type { RpcChain } from "../client/index.ts";
import { DEFAULTS as SETTINGS, type Settings } from "../admin/settings.ts";
import { Book, isDark } from "../drops/book.ts";
import { DEFAULTS as CONTROL } from "../drops/control.ts";
import { Drops } from "../drops/engine.ts";
import { weigh } from "../drops/plan.ts";
import { dropsServer } from "../drops/server.ts";
import { HoldDesk, loadVerifier, periodStart, supplyReader } from "../hold/desk.ts";
import { TicketIssuerDesk } from "../tiers/issuer.ts";
import { createTicketKey, loadTicketKey } from "../tiers/keys.ts";
import { tiersServer } from "../tiers/server.ts";
import { Sessions } from "../tiers/session.ts";

const ONE = 1_000_000_000n, COIN = 1_000_000n, DAY = 86_400, USD = 0.001, ASSET = 256, prover = await loadVerifier(), dir = mkdtempSync(join(tmpdir(), "zq-hold-"));
const w = new World(), scope = { cluster: w.cfg.cluster, pool: w.cfg.pool.toBytes() };
// Somebody else is already in the pool and spends.
const other = new Wallet(), CA = w.mint(other.address, 10_000_000n * COIN);
async function person(tokens: bigint) {
  const main = new Wallet(), a = await Account.open(options(w, AccountKey.generate(), new MemoryStore()), true);
  w.add(w.sol, main.address, 100n * ONE);
  if (tokens) w.tokenAccount(main.address, new PublicKey(CA), tokens, 2_039_280n, true);
  return { main, a };
}
type Person = Awaited<ReturnType<typeof person>>;
const hide = async (p: Person, amount: bigint) => { await coins.hideFrom(p.a, CA, amount, p.main.address); await settle(w, p.a, p.main); };
/** Spends the hidden tokens: they go to a new wallet. */
const take = async (p: Person, amount: bigint) => { await coins.takeOut(p.a, ASSET, amount); await settle(w, p.a, p.main); };
const events = () => w.feed.events(0);
const eventAt = (time: number) => w.log.filter((e) => e.time <= time).length;
const nextPeriod = () => w.advance(periodStart(epochAt(w.time) + 1) - w.time + 100);
interface Ask { purpose: number; period: number; least: bigint; context: Uint8Array; at?: number; count?: number; notes?: HeldNote[] }
async function prove(p: Person, o: Ask): Promise<HoldProof> {
  const all = await events(), at = o.at ?? all.length, count = o.count ?? all.length;
  const { job, tags } = holdJob({ events: all, at, count, notes: o.notes ?? topNotes(coins.notes(p.a, ASSET)), asset: ASSET, purpose: o.purpose, period: o.period, least: o.least, context: o.context });
  return { at, count, least: String(o.least), tags, proof: base64(prover.prove(job)) };
}
const refusedByCircuit = (f: Promise<unknown>) => assert.rejects(f, /witness does not match|no such leaf/);

const feed = { index: async () => ({ count: w.log.length, rootSeq: String(w.seq), coins: w.coins.map((c): [string, number, 0 | 1] => [new PublicKey(c.mint).toBase58(), c.decimals, 1]) }), events: async (from: number) => w.feed.events(from) };
const settings: Settings = { ...SETTINGS, token: { ...SETTINGS.token, ca: CA }, flags: { drops: "on", supply: "on" } };
const signer = Keypair.generate();
createTicketKey(join(dir, "ticket.json"));
const ticketKey = loadTicketKey(join(dir, "ticket.json"));
const poolData = (() => { const d = new Uint8Array(1024); d.set(utf8("ZQPOOL01")); d.set(signer.publicKey.toBytes(), 104); d.set([20, 0], 234); d[238] = 1; d.set(u64le(100n * ONE), 256 + 40); d[256 + 65] = 9; return d; })();
const held = (wallet: string) => w.held(wallet, CA);
const chain = { accounts: async (keys: (PublicKey | string)[]) => {
  const own = await w.chain.accounts(keys.map(String));
  return keys.map(String).map((k, i) => (k === w.cfg.pool.toBase58() ? { owner: w.cfg.programId.toBase58(), lamports: 1n, data: poolData } : own[i]!));
} } as unknown as RpcChain;
let market = USD;
const desk = { mint: async () => ({ program: TOKEN_2022_PROGRAM_ID.toBase58(), decimals: 6 }), price: async () => market, balance: async (_: string, x: string) => held(x) };
const hold = new HoldDesk(feed), supply = supplyReader(chain, w.cfg);
const tiers = tiersServer({ settings: () => settings, chain, pool: w.cfg, feeSigner: signer, issuer: new TicketIssuerDesk(join(dir, "tickets.sqlite"), ticketKey), sessions: new Sessions(new Uint8Array(32), "app.zqash.xyz"), desk: desk as any, market: {} as any, ticketKey: ticketKey.public, behindProxy: true, perMinute: 10_000, now: () => w.time, hold, supply }).listen(0, "127.0.0.1");
const book = new Book(":memory:");
const drops = dropsServer({ book, net: {} as any, scope, site: "app.zqash.xyz", secret: new Uint8Array(32), treasury: "x", settings: () => settings, control: () => CONTROL, mint: desk.mint, price: desk.price, excluded: async () => new Set(), behindProxy: true, perMinute: 10_000, now: () => w.time, hold }).listen(0, "127.0.0.1");
await Promise.all([tiers, drops].map((s) => new Promise((r) => (s.listening ? r(0) : s.once("listening", r)))));
after(() => [tiers, drops].forEach((s) => (s.closeAllConnections(), s.close())));
let ip = 0;
const call = async (s: typeof tiers, path: string, body?: unknown) => {
  await hold.sync(true);
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": "10.0.0." + (ip++ % 250) + "." + ip } });
  return { code: r.status, body: (await r.json()) as any, cors: r.headers.get("access-control-allow-origin") };
};
/** Tokens a tier needs: the browser counts the same. */
const need = (usd: number) => holdNeed(usd, USD, 6), HOLDER = need(200), PRO = need(2000);
const blinds = async (p: Person, name: string, n: number): Promise<Uint8Array[]> => {
  const book = new TicketBook({ key: AccountKey.generate(), pool: w.cfg, store: new MemoryStore(), publicKey: hex(ticketKey.public), now: () => w.time }), got: Uint8Array[] = [];
  await book.collect({ grant: async (_, b) => { got.push(...b); throw new Error("only the blinded ones"); } }, name, n).catch(() => {});
  return got;
};
async function tickets(p: Person, o: { least: bigint; n: number; blinded?: Uint8Array[]; at?: number; count?: number; notes?: HeldNote[]; signed?: Uint8Array[]; epoch?: number }) {
  const epoch = o.epoch ?? epochAt(w.time), blinded = o.blinded ?? (await blinds(p, "x", o.n));
  const proof = await prove(p, { purpose: HoldPurpose.tickets, period: epoch, least: o.least, context: holdContext("tickets", u64le(BigInt(epoch)), ...(o.signed ?? blinded)), at: o.at ?? eventAt(periodStart(epochAt(w.time))), ...(o.count !== undefined && { count: o.count }), ...(o.notes && { notes: o.notes }) });
  return { blinded, proof, ...(await call(tiers, "/v1/hidden/tickets", { epoch, blinded: blinded.map(base64), hold: proof })) };
}

test("steps and thresholds: rounded down, the same for everybody", () => {
  assert.deepEqual([9n, 10n, 14n, 15n, 19n, 25n, 39n, 59n, 79n, 99n, 100n, 1_999n].map(holdStep), [0n, 10n, 10n, 15n, 15n, 20n, 30n, 40n, 60n, 80n, 100n, 1500n]);
  for (let i = 0; i < 2000; i++) { const n = 10n + BigInt(Math.floor(Math.random() * 1e15)), s = holdStep(n); assert.ok(s <= n && s * 3n > n * 2n, `${n} ${s}`); }
  assert.equal(HOLDER, 194_000n * COIN);
  assert.deepEqual([spentPlaces(5), spentPlaces(P - 1)], [[5, 5 + P], [P - 1]]);
});
test("a tier for hidden tokens: tickets from the next period on, once per note, a second device gets the same ones", async () => {
  const p = await person(300_000n * COIN);
  await hide(p, 250_000n * COIN);
  await refusedByCircuit(tickets(p, { least: HOLDER, n: 5 }));
  assert.deepEqual((({ code, body }) => [code, body.error])(await tickets(p, { least: HOLDER, n: 5, at: w.log.length })), [400, "too early"]);
  nextPeriod();
  const ok = await tickets(p, { least: HOLDER, n: 5 });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.evaluated.length, 5);
  assert.equal((await tickets(p, { least: HOLDER, n: 5, blinded: ok.blinded })).code, 200, "the same ones again");
  assert.deepEqual((({ code, body }) => [code, body.error])(await tickets(p, { least: HOLDER, n: 1 })), [400, "limit"]);
  // What it is worth decides, not what is asked for.
  assert.equal((await tickets(p, { least: 1000n * COIN, n: 1 })).body.error, "limit");
  await refusedByCircuit(tickets(p, { least: PRO, n: 25 }));
  // The answer to somebody who took the proof on its way: it is made for these very tickets.
  assert.equal((await tickets(p, { least: HOLDER, n: 2, signed: ok.blinded })).body.error, "proof");
  assert.equal((await call(tiers, "/v1/hidden/tickets", { epoch: ok.proof.at, blinded: ok.blinded.map(base64), hold: ok.proof })).body.error, "epoch");
});
test("the price falls between the browser and the service: a proof for the price we have told counts for three minutes", async () => {
  const p = await person(300_000n * COIN), q = await person(300_000n * COIN);
  for (const x of [p, q]) await hide(x, 300_000n * COIN);
  nextPeriod();
  assert.equal((await call(tiers, "/v1/config")).body.token.usd, USD);
  try {
    market = USD * 0.9;
    w.advance(100);
    assert.equal((await tickets(p, { least: HOLDER, n: 5 })).code, 200);
    // Nobody was told the old price lately: the present one decides.
    w.advance(100);
    assert.equal((await tickets(q, { least: HOLDER, n: 5 })).body.error, "limit");
    // An amount for the present price is enough at any time.
    assert.equal((await tickets(q, { least: holdNeed(200, market, 6), n: 5 })).code, 200);
  } finally {
    market = USD;
  }
});
test("spent tokens give nothing: an old proof, an old state of the pool, a transfer to another account", async () => {
  const p = await person(250_000n * COIN), q = await person(0n);
  await hide(p, 250_000n * COIN);
  await p.a.deposit(SOL, 5n * ONE, p.main.address);
  await settle(w, p.a, p.main);
  nextPeriod();
  const before = w.log.length, note = topNotes(coins.notes(p.a, ASSET)), blinded = await blinds(p, "x", 5), epoch = epochAt(w.time);
  const early = await prove(p, { purpose: HoldPurpose.tickets, period: epoch, least: HOLDER, context: holdContext("tickets", u64le(BigInt(epoch)), ...blinded), at: eventAt(periodStart(epochAt(w.time))) });
  await take(p, 250_000n * COIN);
  w.advance(200);
  assert.equal((await call(tiers, "/v1/hidden/tickets", { epoch, blinded: blinded.map(base64), hold: early })).body.error, "retry", "a proof made before the spend");
  assert.equal((await tickets(p, { least: HOLDER, n: 5, count: before })).body.error, "retry", "a proof made after it for the old state");
  await refusedByCircuit(tickets(p, { least: HOLDER, n: 5, notes: note }));
  // A lie about the state: the numbers are new, the proof is of the old one.
  assert.equal((await call(tiers, "/v1/hidden/tickets", { epoch, blinded: blinded.map(base64), hold: { ...early, count: w.log.length } })).body.error, "proof");
  // The tokens go into another account: they wait for the next period.
  w.tokenAccount(q.main.address, new PublicKey(CA), 250_000n * COIN, 2_039_280n, true);
  await hide(q, 250_000n * COIN);
  assert.equal((await tickets(q, { least: HOLDER, n: 5, at: w.log.length })).body.error, "too early");
});
test("notes that were already used and new ones together: what they gave counts", async () => {
  const p = await person(3_000_000n * COIN);
  await hide(p, 1_000_000n * COIN);
  await hide(p, 1_000_001n * COIN);
  nextPeriod();
  const [a, b] = topNotes(coins.notes(p.a, ASSET)) as [HeldNote, HeldNote];
  assert.equal((await tickets(p, { least: HOLDER, n: 5, notes: [a] })).code, 200);
  assert.equal((await tickets(p, { least: HOLDER, n: 5, notes: [b] })).code, 200);
  assert.equal((await tickets(p, { least: PRO, n: 16, notes: [a, b] })).body.error, "limit");
  assert.equal((await tickets(p, { least: PRO, n: 15, notes: [a, b] })).code, 200);
  for (const notes of [[a], [b], [a, b]]) assert.equal((await tickets(p, { least: HOLDER, n: 1, notes })).body.error, "limit");
  // One note in two lanes.
  assert.equal((await tickets(p, { least: PRO, n: 1, notes: [a, a] })).body.error, "format");
});
test("another coin, purpose, period, a broken proof, a broken request", async () => {
  const p = await person(250_000n * COIN);
  await hide(p, 250_000n * COIN);
  nextPeriod();
  const epoch = epochAt(w.time), blinded = await blinds(p, "x", 1), context = holdContext("tickets", u64le(BigInt(epoch)), ...blinded), at = eventAt(periodStart(epochAt(w.time)));
  const ask = async (o: Partial<Ask>, spoil: (h: any) => unknown = (h) => h) => (await call(tiers, "/v1/hidden/tickets", { epoch, blinded: blinded.map(base64), hold: spoil(await prove(p, { purpose: HoldPurpose.tickets, period: epoch, least: HOLDER, context, at, ...o })) })).body.error;
  assert.equal(await ask({ purpose: HoldPurpose.drops }), "proof");
  assert.equal(await ask({ period: epoch - 1 }), "proof");
  assert.equal(await ask({}, (h) => ({ ...h, least: String(PRO) })), "proof");
  assert.equal(await ask({}, (h) => ({ ...h, tags: [h.tags[1], h.tags[0], h.tags[2], h.tags[3]] })), "proof");
  assert.equal(await ask({}, (h) => ({ ...h, proof: h.proof.slice(0, 1000) })), "proof");
  assert.equal(await ask({}, (h) => ({ ...h, proof: base64(new Uint8Array(100_000).fill(255)) })), "proof");
  for (const x of [{ at: -1 }, { at: 1e9 }, { least: "0" }, { least: "-5" }, { tags: [] }, { proof: 5 }, { count: 1.5 }]) assert.equal(await ask({}, (h) => ({ ...h, ...x })), "format", JSON.stringify(x));
  assert.equal(await ask({}, () => null), "format");
  assert.equal(await ask({}, (h) => ({ ...h, count: h.count + 5 })), "retry");
  assert.equal(await ask({}), undefined, "and the honest one still passes");
  settings.token.ca = w.mint(other.address, 5n);
  assert.equal(await ask({}), "retry", "a token nobody has hidden");
  settings.token.ca = CA;
});
test("the reduced fee: only for the wallet it was proved for, the regular one without a proof", async () => {
  const p = await person(250_000n * COIN), q = await person(0n);
  await hide(p, 250_000n * COIN);
  const deposit = (wallet: string, bps: bigint) => {
    const amount = ONE, from = new PublicKey(wallet), tx = transaction(from, { blockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(), lastValidBlockHeight: 1 }, [depositIx(w.cfg, { from, asset: SOL, amount, fee: (amount * bps + 9_999n) / 10_000n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72), feeSigner: signer.publicKey })]);
    return base64(new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })));
  };
  const proof = (wallet: string) => prove(p, { purpose: HoldPurpose.fee, period: feePeriod(wallet), least: HOLDER, context: holdContext("fee", utf8(wallet)) }), sign = async (wallet: string, bps: bigint, hold?: HoldProof) => (await call(tiers, "/v1/deposit/sign", { tx: deposit(wallet, bps), hold })).code;
  assert.equal(held(p.main.address), 0n);
  const mine = await proof(p.main.address);
  assert.deepEqual([await sign(p.main.address, 10n), await sign(p.main.address, 20n), await sign(p.main.address, 10n, mine), await sign(p.main.address, 5n, mine), await sign(q.main.address, 10n, mine)], [400, 200, 200, 400, 400]);
  // Two wallets of one person: the tags have nothing in common.
  const second = await proof(q.main.address);
  assert.ok(!second.tags.some((t) => mine.tags.includes(t)));
});
test("nothing that is sent names a note: no nullifier, no index, no amount", async () => {
  const p = await person(250_000n * COIN);
  await hide(p, 234_567n * COIN);
  const [note] = topNotes(coins.notes(p.a, ASSET)) as [HeldNote], h = await prove(p, { purpose: HoldPurpose.fee, period: 1, least: HOLDER, context: new Uint8Array(32) }), bytes = Buffer.from(h.proof, "base64");
  for (const secret of [digestBytes(nullifier(note.sk, note.index)), digestBytes(note.sk), digestBytes(note.rho), u64le(note.amount)]) assert.equal(bytes.indexOf(secret), -1);
  // The same statement twice: only the tags of the real note repeat, the empty lanes are new.
  const again = await prove(p, { purpose: HoldPurpose.fee, period: 1, least: HOLDER, context: new Uint8Array(32) });
  assert.deepEqual(h.tags.map((t) => again.tags.includes(t)), [true, false, false, false]);
});
test("the counter: straight from the vault, off means not found", async () => {
  const total = w.vault[ASSET]!, vault = { data: new Uint8Array(165) }, mint = { data: new Uint8Array(82) };
  vault.data.set(u64le(total), 64); mint.data.set(u64le(10_000_000n * COIN), 36); mint.data[44] = 6;
  const read = supplyReader({ accounts: async () => [vault, mint] } as unknown as RpcChain, w.cfg), s = await read(CA);
  assert.deepEqual([s.hidden, s.supply, s.decimals], [String(total), String(10_000_000n * COIN), 6]);
  assert.equal((await supplyReader({ accounts: async () => [null, mint] } as unknown as RpcChain, w.cfg)(CA)).hidden, "0");
  const on = await call(tiers, "/v1/supply");
  assert.deepEqual([on.code, on.cors], [200, "*"]);
  for (const f of ["off", "admin"] as const) {
    settings.flags.supply = f;
    assert.deepEqual([(await call(tiers, "/v1/supply")).code, (await call(tiers, "/v1/hidden/tickets", {})).code, (await call(drops, "/v1/drops/snaps")).code, (await call(drops, "/v1/drops/hidden/claim", {})).code, (await call(drops, "/v1/drops/hidden/me", {})).code], [404, 404, 404, 404, 404]);
  }
  settings.flags.supply = "on";
});

// Drops
const snap = () => book.addSnap(w.time, USD, new Map(), { count: w.log.length, period: Math.floor(w.time / (7 * DAY)) });
async function claimAll(p: Person, address = p.a.darkDropAddress) {
  const { snaps } = (await call(drops, "/v1/drops/snaps")).body, out = [];
  for (const c of snapshotClaims(coins.notes(p.a, ASSET), await events(), snaps)) {
    const h = await prove(p, { purpose: HoldPurpose.drops, period: c.first.period, least: c.least, notes: c.notes, at: c.first.count, count: c.last.count, context: holdContext("drops", utf8(address), u64le(BigInt(c.first.id)), u64le(BigInt(c.last.id))) });
    out.push({ c, h, ...(await call(drops, "/v1/drops/hidden/claim", { address, first: c.first.id, last: c.last.id, hold: h })) });
  }
  return out;
}
test("drops: the browser was closed, later it proves all past snapshots at once, spent notes too", async () => {
  w.advance(8 * DAY - (w.time % (7 * DAY)));
  const p = await person(900_000n * COIN), address = p.a.darkDropAddress;
  await p.a.deposit(SOL, 5n * ONE, p.main.address);
  await settle(w, p.a, p.main);
  snap();
  await hide(p, 123_456n * COIN);
  for (let i = 0; i < 3; i++) (w.advance(4 * 3600), snap());
  await take(p, 23_456n * COIN);
  for (let i = 0; i < 2; i++) (w.advance(4 * 3600), snap());
  const r = await claimAll(p);
  assert.deepEqual(r.map((x) => [x.code, x.c.last.id - x.c.first.id + 1, x.c.least / COIN]), [[200, 3, 100_000n], [200, 2, 100_000n]], "two proofs for five snapshots");
  assert.equal(book.counted(address).length, 5);
  const sums = weigh(book.freshSnaps(), book.amounts(), 6, 20, new Set());
  assert.deepEqual(sums.map((x) => [x.wallet, x.weight / COIN]), [[address, 500_000n]]);
  assert.ok(isDark(address) && parseDropAddress(address, scope));
  // The first snapshot was before the tokens came: there is nothing to prove, and a lie does not pass.
  const s = book.points(), note = topNotes(coins.notes(p.a, ASSET).filter((n) => n.amount === 123_456n * COIN));
  await refusedByCircuit(prove(p, { purpose: HoldPurpose.drops, period: s[0]!.period, least: 100_000n * COIN, notes: note, at: s[0]!.count, count: s[1]!.count, context: new Uint8Array(32) }));
  await refusedByCircuit(prove(p, { purpose: HoldPurpose.drops, period: s[0]!.period, least: 100_000n * COIN, notes: note, at: s[1]!.count, count: s[4]!.count, context: new Uint8Array(32) }));
});
test("drops: a note counts once per snapshot whoever sends it, a proof is good for its own address and snapshots only", async () => {
  const p = await person(900_000n * COIN), q = await person(0n);
  await hide(p, 500_000n * COIN);
  snap();
  const [mine] = await claimAll(p) as [Awaited<ReturnType<typeof claimAll>>[number]], counted = () => book.amounts().filter((x) => isDark(x.wallet) && x.snap === mine.c.last.id).reduce((a, x) => a + x.amount, 0n);
  const was = counted();
  assert.equal(mine.code, 200);
  // The same tokens for a second address of ours or of a friend: honestly proved, already counted.
  assert.deepEqual((await claimAll(p, q.a.darkDropAddress)).map((x) => x.body.error), ["counted"]);
  assert.equal((await claimAll(p))[0]!.code, 200, "the same claim again changes nothing");
  assert.equal(counted(), was);
  const send = async (x: object) => (await call(drops, "/v1/drops/hidden/claim", { address: p.a.darkDropAddress, first: mine.c.first.id, last: mine.c.last.id, hold: mine.h, ...x })).body.error;
  assert.equal(await send({ address: q.a.darkDropAddress }), "proof", "a stolen proof");
  assert.equal(await send({ first: book.points()[0]!.id }), "proof");
  assert.equal(await send({ last: 10_000 }), "retry");
  assert.equal(await send({ address: "zqd1x" }), "address");
  // Not a step: the exact amount is not taken even when somebody wants to say it.
  const c = mine.c, exact = await prove(p, { purpose: HoldPurpose.drops, period: c.first.period, least: 499_999n * COIN, notes: c.notes, at: c.first.count, count: c.last.count, context: holdContext("drops", utf8(p.a.darkDropAddress), u64le(BigInt(c.first.id)), u64le(BigInt(c.last.id))) });
  assert.equal(await send({ hold: exact }), "step");
  // The state between the snapshots is not a snapshot.
  const off = await prove(p, { purpose: HoldPurpose.drops, period: c.first.period, least: c.least, notes: c.notes, at: c.first.count, count: w.log.length + 0, context: holdContext("drops", utf8(p.a.darkDropAddress), u64le(BigInt(c.first.id)), u64le(BigInt(c.last.id))) });
  await hide(p, 1000n * COIN);
  if (off.count !== c.last.count) assert.equal(await send({ hold: off }), "snapshot");
});
test("drops: hidden holders are paid like the others, and after a payout nothing is left of them", () => {
  const b = new Book(":memory:"), A = "zqd1" + "x".repeat(90);
  b.addSnap(1, 1, new Map([["w", 300n]]), { count: 5, period: 1 });
  b.join("w", "zqd1w", 1);
  assert.ok(b.claim(A, 1, 1, ["t1", "t2"], 100n, 1));
  assert.ok(!b.claim(A + "y", 1, 1, ["t2", "t3"], 100n, 1));
  assert.ok(b.claim(A, 1, 1, ["t1", "t4"], 60n, 1), "a smaller second proof does not add up");
  assert.deepEqual(b.amounts().map((x) => [x.wallet, x.amount]).sort(), [["w", 300n], [A, 100n]]);
  b.startRun(2, 0n, 4000n, 0n, new Map([["w", 300n], [A, 100n]]), [1]);
  assert.equal(b.points().length, 0, "a closed snapshot can not be claimed any more");
  assert.ok(b.claim(A + "z", 1, 1, ["t9"], 100n, 2));
  assert.equal(b.amounts().length, 0);
  b.creditRun(1, 0n, 4000n);
  assert.equal(b.holder(A)!.owed, 1000n);
  b.addPayout({ at: 3, wallet: A, address: A, amount: 990n, fee: 10n, number: 1n, ct: new Uint8Array(1), since: 0 });
  b.donePayout(1, "sig", 3);
  assert.equal(b.holder(A), undefined);
  assert.equal(b.holder("w")!.owed, 3000n);
});
test("a snapshot waits until the pool stands still, and the pool data in trouble does not stop open holders", async () => {
  const b = new Book(":memory:"), wallet = Keypair.generate().publicKey.toBase58(), ata = getAssociatedTokenAddressSync(new PublicKey(CA), new PublicKey(wallet), true, TOKEN_2022_PROGRAM_ID);
  let now = 1_800_000_000, seq = 1n, moving = true, count: number | null = 7;
  for (let i = 0; i < 150; i++) b.join(i ? Keypair.generate().publicKey.toBase58() : wallet, "zqd1x", 1);
  const treasury = Keypair.generate(), asked: number[] = [];
  const e = new Drops({
    book: b, pool: w.cfg, treasury, control: () => ({ ...CONTROL, snapshotsPerDay: 6 }), settings: () => settings, mint: desk.mint, price: desk.price, ours: [], microLamports: 1, gap: [1, 2], now: () => now, random: () => 0, buyer: {} as any, feed: {} as any, hold: { countAt: async () => count },
    net: { income: async () => [], accounts: async (keys: PublicKey[]) => { asked.push(keys.length); return keys.map((k) => { if (k.equals(w.cfg.tree)) { const d = new Uint8Array(100); d.set(u64le(moving ? seq++ : seq), 48); return { owner: "", lamports: 1n, data: d }; } if (k.equals(ata)) { const d = new Uint8Array(165); d.set(u64le(500n * COIN), 64); return { owner: TOKEN_2022_PROGRAM_ID.toBase58(), lamports: 1n, data: d }; } return null; }); } } as any,
  });
  await e.step().catch(() => {});
  for (let i = 0; i < 3; i++) await e.step().catch(() => {});
  assert.equal(b.freshSnaps().length, 0, "the pool moved between two parts of the list");
  assert.ok(Math.max(...asked) <= 100);
  moving = false;
  await e.step().catch(() => {});
  assert.deepEqual([b.freshSnaps().length, b.points().map((p) => p.count), b.amounts().length], [1, [7], 1]);
  count = null;
  now += 4 * 3600;
  for (let i = 0; i < 12; i++) await e.step().catch(() => {});
  assert.deepEqual([b.freshSnaps().length, b.points().length, b.amounts().length], [2, 1, 2]);
});
test("both trees of the service are the trees of the pool, and a missing event is noticed", async () => {
  const m = new PoolMirror(), all = await events();
  m.apply(all);
  assert.equal(m.count, all.length);
  assert.equal(m.points.at(-1)!.rootSeq, w.seq);
  assert.throws(() => new PoolMirror().apply([all[0]!, ...all.slice(2)] as SeenEvent[]), /missing/);
  assert.equal(sumOf(topNotes([])), 0n);
  assert.ok(unhex(hex(new Uint8Array(3))).length === 3 && view(new Uint8Array(4)).byteLength === 4);
  assert.ok(!readFileSync(join(dir, "tickets.sqlite")).toString("latin1").includes(other.address));
});
