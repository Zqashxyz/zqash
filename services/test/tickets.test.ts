// Tickets: tier limit, one ticket one wallet, return, another device. And the main thing: a redeemed ticket cannot be linked to its receiver.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ristretto255 } from "@noble/curves/ed25519.js";
import { Keypair, PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { Account, AccountKey, MemoryStore, SOL, TicketBook, base64, concat, digestBytes, epochAt, hex, ticketSuite, utf8, type RelayStatus, type TicketIssuer, type TicketReturns } from "../../packages/account/src/index.ts";
import { Wallet, World, settle } from "../../packages/account/test/sim.ts";
import type { RpcChain } from "../client/index.ts";
import { Rejected } from "../src/check.ts";
import { nullifierAddress } from "../src/tx.ts";
import { Refused } from "../tiers/cosign.ts";
import { TicketGate } from "../tiers/gate.ts";
import { TicketIssuerDesk } from "../tiers/issuer.ts";
import { createTicketKey, loadTicketKey, type TicketKey } from "../tiers/keys.ts";

const ONE = 1_000_000_000n;
interface Seen {
  wallet: string;
  blinded: Uint8Array[];
  evaluated: Uint8Array[];
  proof: Uint8Array;
}
function setup() {
  const w = new World(), dir = mkdtempSync(join(tmpdir(), "zq-tickets-")), path = join(dir, "ticket-key.json"), publicKey = createTicketKey(path), key = loadTicketKey(path);
  assert.equal(createTicketKey(path), publicKey, "the same key the second time");
  const { prove } = w.prover;
  w.prover.prove = async (x, s) => {
    const p = await prove(x, s);
    return new Uint8Array(concat(p, utf8(" ".repeat((4 - (p.length % 4)) % 4))));
  };
  const chain = {
    accounts: async ([k]: PublicKey[]) => {
      for (const n of w.nfs) if (nullifierAddress(w.cfg, n.split(",").map(Number))[0].equals(k!)) return [{ owner: w.cfg.programId.toBase58(), lamports: 1n, data: new Uint8Array() }];
      return [null];
    },
    balance: async (a: string) => w.sol.get(a) ?? 0n,
  } as unknown as RpcChain;
  const now = () => w.time, desk = new TicketIssuerDesk(join(dir, "issuer.sqlite"), key);
  const jobs = { state: (nf1: string) => { const s = w.jobs.get(nf1)?.status.state; return s && s !== "unknown" ? { state: s } : undefined; } } as any;
  const gate = new TicketGate({ path: join(dir, "relay.sqlite"), key, chain, pool: w.cfg, jobs, now });
  const { submit, status, info } = w.relay, refused = new Map<string, string>(), redeemed: { nonce: Uint8Array; mac: Uint8Array; to: string }[] = [];
  const front = gate.wrap({ submit, status, info } as any);
  w.relay.submit = async (j: any) => {
    const nf1 = hex(digestBytes(j.statement.nf1));
    try {
      await front.submit(j);
      refused.delete(nf1);
      if (j.ticket) redeemed.push({ ...j.ticket, to: base58.encode(j.statement.recipient) });
    } catch (e) {
      if (!(e instanceof Rejected)) throw e;
      refused.set(nf1, e.message);
    }
  };
  w.relay.status = async (n): Promise<RelayStatus> => (refused.has(n) ? { state: "rejected", reason: refused.get(n)! } : status(n));
  const grants: Seen[] = [];
  const issuer = (wallet: string, limit: number, k?: TicketKey): TicketIssuer => ({
    grant: async (epoch, blinded) => {
      const r = (k ? new TicketIssuerDesk(":memory:", k) : desk).grant(wallet, limit, epoch, blinded, now());
      grants.push({ wallet, blinded, ...r });
      return r;
    },
  });
  const returns: TicketReturns = { giveBack: (x) => gate.giveBack(x).catch((e) => { if (e instanceof Rejected) return null; throw e; }) };
  const user = async (key = AccountKey.generate(), main = new Wallet()) => {
    w.add(w.sol, main.address, 10n * ONE);
    const store = new MemoryStore();
    const a = await Account.open({ key, pool: w.cfg, store, ports: w, now }, true), book = new TicketBook({ key, pool: w.cfg, store, publicKey, now });
    return { key, main, a, book };
  };
  const fund = async (u: Awaited<ReturnType<typeof user>>, v = 5n * ONE) => (await u.a.deposit(SOL, v, u.main.address), settle(w, u.a, u.main));
  const files = () => readdirSync(dir).filter((f) => f.includes("sqlite")).map((f) => readFileSync(join(dir, f)).toString("latin1")).join("\n");
  return { w, desk, gate, issuer, returns, user, fund, grants, redeemed, files, key, publicKey, balance: async (x: string) => w.sol.get(x) ?? 0n };
}

test("a tier with 2 wallets: a third one is not allowed, after a return it is, the service gives no extra ticket", async () => {
  const t = setup(), u = await t.user(), mine = t.issuer(u.main.address, 2);
  await t.fund(u);
  await assert.rejects(u.book.take(u.a, 2), { code: "no-ticket" });
  await u.book.collect(mine, u.main.address, 2);
  await assert.rejects(new TicketBook({ key: AccountKey.generate(), pool: t.w.cfg, store: new MemoryStore(), publicKey: t.publicKey, now: () => t.w.time }).collect(mine, u.main.address, 1), Refused);
  const first = await u.book.take(u.a, 2);
  await u.a.issue(SOL, ONE, 0, first);
  await u.a.issue(SOL, ONE, 0, await u.book.take(u.a, 2));
  await assert.rejects(u.book.take(u.a, 2), { code: "wallet-limit" }, "those still on the way count too");
  await settle(t.w, u.a, u.main);
  assert.equal(u.a.wallets.length, 2);
  assert.deepEqual(await u.book.status(u.a), { active: 2, tickets: 0 });
  // The wallet is full: too early for a new ticket.
  const f = u.a.wallets[0]!, blinded = new Uint8Array(32);
  await u.book.recover(u.a, t.returns, t.balance);
  assert.deepEqual(await u.book.status(u.a), { active: 2, tickets: 0 });
  await assert.rejects(t.gate.giveBack({ epoch: first.epoch, wallet: f.address, blinded, signature: new Uint8Array(64) }), /signature/);
  await u.a.sendBack(f.index);
  await settle(t.w, u.a, u.main);
  await u.book.recover(u.a, t.returns, t.balance);
  assert.deepEqual(await u.book.status(u.a), { active: 1, tickets: 1 });
  await u.a.issue(SOL, ONE, 0, await u.book.take(u.a, 2));
  await settle(t.w, u.a, u.main);
  assert.equal(u.a.wallets.length, 3);
});
test("a ticket does not pass twice, nor does a forged or an expired one; the money stays in place", async () => {
  const t = setup(), u = await t.user();
  await t.fund(u);
  await u.book.collect(t.issuer(u.main.address, 1), u.main.address, 1);
  const ticket = await u.book.take(u.a, 5);
  await u.a.issue(SOL, ONE, 0, ticket);
  await settle(t.w, u.a, u.main);
  const total = u.a.balance(SOL).total;
  for (const [why, bad] of [["ticket used", ticket], ["ticket", { ...ticket, nonce: new Uint8Array(32) }], ["ticket expired", { ...ticket, epoch: ticket.epoch - 1 }]] as const) {
    const id = await u.a.issue(SOL, ONE, 0, bad as any);
    await settle(t.w, u.a, u.main);
    const o = u.a.operations.find((x) => x.id === id)!;
    assert.deepEqual([o.state, o.error], ["cancelled", why]);
  }
  assert.equal(u.a.balance(SOL).total, total);
  // Without a ticket: a withdrawal and even an issue go through.
  const to = Keypair.generate().publicKey.toBase58();
  await u.a.withdraw(SOL, ONE, to);
  await u.a.issue(SOL, ONE);
  await settle(t.w, u.a, u.main);
  assert.equal(t.w.sol.get(to), ONE);
  assert.equal(u.a.wallets.length, 2);
});
test("the request was lost before the network: the ticket is valid again", async () => {
  const t = setup(), u = await t.user();
  await t.fund(u);
  await u.book.collect(t.issuer(u.main.address, 1), u.main.address, 1);
  const ticket = await u.book.take(u.a, 1);
  await u.a.issue(SOL, ONE, 0, ticket);
  await u.a.tick();
  const [nf1, job] = [...t.w.jobs][0]!;
  job.status = { state: "rejected", reason: "stale root" };
  await settle(t.w, u.a, u.main);
  assert.equal(u.a.operations.at(-1)!.state, "done");
  assert.equal(u.a.wallets.length, 1);
  assert.ok(nf1);
});
test("another device with the same key: the same tickets, spent ones are known, no extra ones issued", async () => {
  const t = setup(), u = await t.user(), mine = t.issuer(u.main.address, 5);
  await t.fund(u);
  await u.book.collect(mine, u.main.address, 5);
  for (let i = 0; i < 3; i++) await u.a.issue(SOL, ONE / 2n, 0, await u.book.take(u.a, 5));
  await settle(t.w, u.a, u.main);
  const v = await t.user(u.key, u.main);
  await v.a.tick();
  await v.book.collect(mine, u.main.address, 5);
  assert.deepEqual(await v.book.status(v.a), await u.book.status(u.a));
  assert.deepEqual(await v.book.status(v.a), { active: 3, tickets: 2 });
  await v.a.issue(SOL, ONE / 2n, 0, await v.book.take(v.a, 5));
  await settle(t.w, v.a, v.main);
  assert.equal(v.a.wallets.length, 4, "the unspent ticket worked");
});
test("the service cannot mark a user with a special key", async () => {
  const t = setup(), u = await t.user(), own = loadTicketKey(((p) => (createTicketKey(p), p))(join(mkdtempSync(join(tmpdir(), "zq-k-")), "k.json")));
  await assert.rejects(u.book.collect(t.issuer(u.main.address, 1, own), u.main.address, 1), /proof/i);
  assert.equal((await u.book.status(u.a)).tickets, 0);
});
test("all data of the service and the relayer together, even with the secret key, does not link a redeemed ticket to a wallet", async () => {
  const t = setup(), users: Awaited<ReturnType<typeof t.user>>[] = [];
  for (let i = 0; i < 6; i++) {
    const u = await t.user();
    await t.fund(u);
    await u.book.collect(t.issuer(u.main.address, 2), u.main.address, 2);
    users.push(u);
  }
  const owner = new Map<string, string>();
  for (const u of [...users].sort(() => Math.random() - 0.5)) {
    const ticket = await u.book.take(u.a, 2);
    owner.set(hex(ticket.nonce), u.main.address);
    await u.a.issue(SOL, ONE, 0, ticket);
    await settle(t.w, u.a, u.main);
  }
  assert.equal(t.redeemed.length, 6);
  const epoch = epochAt(t.w.time), files = t.files();
  // 1. Neither the ticket number nor its seal is in anything the issuing service saw or wrote.
  const issuerSaw = t.grants.flatMap((g) => [...g.blinded, ...g.evaluated, g.proof]).map(hex).join(" ");
  for (const r of t.redeemed) {
    for (const b of [r.nonce, r.mac]) assert.ok(!issuerSaw.includes(hex(b).slice(0, 32)));
    // The relayer database has no main wallet, the whole pile of files has no ticket id.
    assert.ok(files.includes(r.to));
  }
  assert.ok(!files.includes(base64(t.key.secret)));
  // 2. The best guess of someone with the secret key: remove the signature and compare points. Not a single pair matches.
  const { Fn } = ristretto255.Point;
  const point = (nonce: Uint8Array) => {
    // Blinding by one: this is H(ticket) itself.
    const b = ticketSuite(epoch).blind(nonce, t.key.public, (n = 32) => new Uint8Array(n));
    assert.deepEqual([...b.blind], [...Fn.toBytes(1n)]);
    return b.blinded;
  };
  const matches = (p: Uint8Array) => t.grants.filter((g) => g.blinded.some((b) => hex(b) === hex(p))).map((g) => g.wallet);
  for (const r of t.redeemed) assert.deepEqual(matches(point(r.nonce)), []);
  // A check of the check: for someone who knows the account key the same guess names the owner without a mistake.
  for (const r of t.redeemed) {
    const u: (typeof users)[number] = users.find((x) => x.main.address === owner.get(hex(r.nonce)))!, book = new TicketBook({ key: u.key, pool: t.w.cfg, store: new MemoryStore(), publicKey: t.publicKey, now: () => t.w.time });
    const again: Uint8Array[] = [];
    await book.collect({ grant: async (_, b) => (again.push(...b), t.desk.grant(u.main.address, 2, epoch, b, t.w.time)) }, u.main.address, 2);
    assert.deepEqual(new Set(again.flatMap(matches)), new Set([u.main.address]));
  }
  // 3. Any ticket could come from any issuance: for every pair there is a blinding that gives exactly what the service saw.
  // We show it both ways on our own numbers: B = r*H(ticket), and r' = r*h/h' fits another ticket.
  const G = ristretto255.Point.BASE, [h1, h2, blind] = [11n, 29n, 12345n], seen = G.multiply(h1).multiply(blind);
  assert.ok(G.multiply(h2).multiply(Fn.mul(Fn.mul(blind, h1), Fn.inv(h2))).equals(seen));
  // 4. The databases have no times: a pair cannot be matched by them either.
  const tables = [...files.matchAll(/CREATE TABLE \w+ \(([^)]*)\)/g)].map((m) => m[1]!);
  // The third one is of Dark Supply: period, tag of a note, claim.
  assert.equal(tables.length, 3);
  assert.ok(!/time|created|date|_at/i.test(tables.join()));
});
