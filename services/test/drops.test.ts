// Drops against an in-memory chain that loses transactions, answers late and cuts the power at any point. The question is always the same: did anybody get paid twice or not at all.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { AccountLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AccountKey, ZEC, commitment, dropAddress, emptyLedger, readDigest, splitDeposit, u64le, utf8, view, type PoolConfig, type SeenEvent } from "../../packages/account/src/index.ts";
import { Scanner } from "../../packages/account/src/ledger.ts";
import { Tree } from "../../packages/account/src/tree.ts";
import { DEFAULTS as SETTINGS, type Settings } from "../admin/settings.ts";
import { Book } from "../drops/book.ts";
import { CREATOR, DEFAULTS, controlProblem, type DropsControl } from "../drops/control.ts";
import { Drops } from "../drops/engine.ts";
import { change, type DropsNet } from "../drops/net.ts";
import { leastPayout, weigh } from "../drops/plan.ts";
import { dropsServer, previewPass } from "../drops/server.ts";
import { atLeastSol, atLeastTokens, buyTx, type Buyer } from "../drops/swap.ts";
import { joinText } from "../drops/text.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)), pub = (n: number) => key(n).publicKey;
const pool: PoolConfig = { programId: pub(1), pool: pub(2), tree: pub(3), cluster: new Uint8Array(32).fill(4), mints: [pub(5)] }, scope = { cluster: pool.cluster, pool: pool.pool.toBytes() };
const CA = pub(7).toBase58(), RATE = 130n, FEE_BPS = 20, ONE = 1_000_000_000n, person = (n: number) => key(100 + n);
class Cut extends Error {}
function seeded(seed: number) {
  let s = seed >>> 0;
  return (n: number) => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), Math.floor((s / 2 ** 32) * n));
}

class Sim implements DropsNet {
  treasury = key(50);
  ata = getAssociatedTokenAddressSync(pool.mints[0]!, this.treasury.publicKey);
  time = 1_800_000_000;
  height = 1000;
  cap = 400_000_000n;
  total = 0n;
  paused = false;
  sol = 0n;
  zec = 0n;
  tokens = new Map<string, bigint>();
  tree = new Tree();
  seq = 0n;
  log: SeenEvent[] = [];
  landed = new Map<string, { at: number; failed: boolean }>();
  waiting = new Map<string, { raw: Uint8Array; last: number }>();
  incomes: { sig: string; at: number; amount: bigint; zec: boolean }[] = [];
  /** ZEC that really came: from swaps and from people */
  came = 0n;
  /** what every swap brought */
  brought = new Map<string, bigint>();
  /** no node has the history of transactions */
  forgetful = false;
  buys = new Map<string, { lamports: bigint; out: bigint; min: bigint; before: bigint }>();
  marketBps = 10_000n;
  noJupiter = false;
  // trouble, out of 100
  loss = 0;
  blind = 0;
  refuse = 0;
  feedLag = 0;
  random = seeded(1);
  /** counts every contact with the outside, throws at number `cutAt`, before or after it */
  points = 0;
  cutAt = -1;
  cutAfter = false;
  async #point<T>(f: () => T): Promise<T> {
    const n = this.points++;
    if (n === this.cutAt && !this.cutAfter) throw new Cut();
    const r = f();
    if (n === this.cutAt && this.cutAfter) throw new Cut();
    return r;
  }
  fault = () => {
    if (this.points++ === this.cutAt) throw new Cut();
  };
  income(_: string, until?: string, account?: string) {
    return this.#point(() => { const l = this.incomes.filter((x) => x.zec === !!account); return l.slice(until ? l.findIndex((x) => x.sig === until) + 1 : 0); });
  }
  tokenChange = (sig: string) => this.#point(() => (this.forgetful || !this.landed.has(sig) || this.random(100) < this.blind ? null : (this.brought.get(sig) ?? 0n)));
  fund(amount: bigint) {
    this.sol += amount;
    this.incomes.push({ sig: "in" + this.incomes.length, at: this.time, amount, zec: false });
  }
  fundZec(amount: bigint) {
    this.zec += amount;
    this.came += amount;
    this.incomes.push({ sig: "in" + this.incomes.length, at: this.time, amount, zec: true });
  }
  advance(sec: number) {
    this.time += sec;
    for (let i = 0; i < Math.ceil(sec * 2.5); i++) {
      this.height++;
      for (const [sig, t] of this.waiting) {
        if (this.height > t.last) this.waiting.delete(sig);
        else if (this.random(100) >= this.loss) {
          this.waiting.delete(sig);
          this.landed.set(sig, { at: this.height, failed: !this.#run(sig, t.raw) });
        }
      }
    }
  }
  /** Money moves at once: every reader below asks for the final state and gets it only when nothing newer is hidden. */
  #run(sig: string, raw: Uint8Array): boolean {
    const b = this.buys.get(sig);
    if (b) {
      const out = (b.out * this.marketBps) / 10_000n;
      if (this.zec + out < b.before + b.min || this.sol < b.lamports) return false;
      this.sol -= b.lamports + 25_000n;
      this.zec += out;
      this.came += out;
      this.brought.set(sig, out);
      return true;
    }
    if (this.sol < 14_000n) return false;
    this.sol -= 14_000n;
    const ix = Transaction.from(raw).instructions.find((i) => i.programId.equals(pool.programId))!, d = new Uint8Array(ix.data), v = view(d), amount = v.getBigUint64(2, true), fee = v.getBigUint64(10, true), partial = readDigest(d.slice(18, 50));
    assert.equal(d[0], 7);
    assert.equal(d[1], ZEC);
    if (this.paused || this.total + amount > this.cap || this.zec < amount + fee || fee * 10_000n < amount * BigInt(FEE_BPS)) return false;
    this.zec -= amount + fee;
    this.total += amount;
    const cm = commitment(partial, ZEC, amount), index = this.tree.size;
    this.tree.append(cm);
    this.tree.append([0, 0, 0, 0, 0, 0, 0, 0]);
    this.seq++;
    this.log.push({ event: { type: "deposit", pool: scope.pool, depositor: this.treasury.publicKey.toBytes(), asset: ZEC, amount, fee, index, rootSeq: this.seq, root: this.tree.root, cm, ct: d.slice(50) } as SeenEvent["event"], signature: sig, time: this.time });
    return true;
  }
  // DropsNet
  #hashes = new Map<string, number>();
  blockhash = () => this.#point(() => {
    const blockhash = base58.encode(Uint8Array.from({ length: 32 }, () => this.random(256))), lastValidBlockHeight = this.height + 150;
    this.#hashes.set(blockhash, lastValidBlockHeight);
    return { blockhash, lastValidBlockHeight };
  });
  send(raw: Uint8Array) {
    return this.#point(() => {
      if (this.random(100) < this.refuse) throw new Error("node down");
      const sig = base58.encode(raw.slice(1, 65));
      if (!this.landed.has(sig)) this.waiting.set(sig, { raw, last: this.#hashes.get(VersionedTransaction.deserialize(raw).message.recentBlockhash)! });
    });
  }
  final = () => this.#point(() => ({ slot: this.height, height: this.height }));
  signature = (sig: string) => this.#point(() => {
    const t = this.landed.get(sig);
    return !t || this.random(100) < this.blind ? null : { slot: t.at, final: true, failed: t.failed };
  });
  accounts = (keys: PublicKey[]) => this.#point(() => keys.map((k) => {
    const token = (owner: string, amount: bigint, mint: PublicKey, program: PublicKey) => {
      const data = Buffer.alloc(165);
      AccountLayout.encode({ mint, owner: new PublicKey(owner), amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
      return { owner: program.toBase58(), lamports: 2_039_280n, data: new Uint8Array(data) };
    };
    if (k.equals(this.treasury.publicKey)) return { owner: SystemProgram.programId.toBase58(), lamports: this.sol, data: new Uint8Array() };
    if (k.equals(this.ata)) return token(this.treasury.publicKey.toBase58(), this.zec, pool.mints[0]!, TOKEN_PROGRAM_ID);
    if (k.equals(pool.pool)) {
      const d = new Uint8Array(1024);
      d.set(utf8("ZQPOOL01"));
      d.set(Uint8Array.of(FEE_BPS, 0), 234);
      d[237] = this.paused ? 1 : 0;
      d[238] = 2;
      const at = 256 + 96;
      d.set(u64le(this.total), at + 32); d.set(u64le(this.cap), at + 40); d.set(u64le(10_000n), at + 48); d[at + 65] = 8;
      return { owner: pool.programId.toBase58(), lamports: 1n, data: d };
    }
    if (k.equals(pool.tree)) {
      const d = new Uint8Array(100);
      d.set(u64le(this.seq), 48);
      return { owner: pool.programId.toBase58(), lamports: 1n, data: d };
    }
    for (const [w, amount] of this.tokens) if (k.equals(getAssociatedTokenAddressSync(new PublicKey(CA), new PublicKey(w), true, TOKEN_2022_PROGRAM_ID))) return token(w, amount, new PublicKey(CA), TOKEN_2022_PROGRAM_ID);
    return null;
  }));
  feed = {
    index: () => this.#point(() => { const n = Math.max(0, this.log.length - this.feedLag); return { count: n, rootSeq: String(n) }; }),
    events: (from: number) => this.#point(() => this.log.slice(from, Math.max(0, this.log.length - this.feedLag))),
  };
  buyer: Buyer = {
    quote: (l) => this.#point(() => { if (this.noJupiter) throw new Error("jupiter down"); return l / RATE; }),
    build: (a) => this.#point(() => {
      if (this.noJupiter) throw new Error("jupiter down");
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: a.owner, recentBlockhash: a.blockhash, instructions: [atLeastTokens(this.ata, a.owner, a.before + a.min), atLeastSol(a.owner, a.keep)] }).compileToV0Message()), copy = VersionedTransaction.deserialize(tx.serialize());
      copy.sign([this.treasury]);
      this.buys.set(base58.encode(copy.signatures[0]!), { lamports: a.lamports, out: a.lamports / RATE, min: a.min, before: a.before });
      return tx;
    }),
  };
}

interface Person {
  wallet: string;
  key: AccountKey;
}
function setup(holds: bigint[], o: Partial<DropsControl> = {}) {
  const sim = new Sim(), book = new Book(":memory:"), control: DropsControl = { ...DEFAULTS, running: true, snapshotsPerDay: 2, gasSol: 0.02, ...o };
  const settings: Settings = { ...SETTINGS, token: { ...SETTINGS.token, ca: CA }, flags: { drops: "on" } };
  const people: Person[] = holds.map((n, i) => {
    const p = { wallet: person(i).publicKey.toBase58(), key: AccountKey.generate() };
    sim.tokens.set(p.wallet, n * 1_000_000n);
    book.join(p.wallet, dropAddress(p.key, scope), sim.time);
    return p;
  });
  const engine = () => new Drops({
    book, net: sim, buyer: sim.buyer, treasury: sim.treasury, pool, control: () => control, settings: () => settings, mint: async () => ({ program: TOKEN_2022_PROGRAM_ID.toBase58(), decimals: 6 }), price: async () => 0.001, feed: sim.feed, ours: [], microLamports: 20_000, gap: [1, 2], now: () => sim.time, random: sim.random, fault: sim.fault,
  });
  return { sim, book, control, settings, people, engine };
}
type World = ReturnType<typeof setup>;
/** Runs with restarts until nothing is left to do. */
async function live(w: World, seconds: number, step = 5) {
  let e = w.engine();
  for (const end = w.sim.time + seconds; w.sim.time < end; w.sim.advance(step)) {
    try {
      await e.step();
    } catch (x) {
      if (x instanceof Cut) (w.sim.cutAt = -1), (e = w.engine());
      else if (!/refused five|node down|jupiter down|not enough SOL on the treasury for the swap/.test(String(x))) throw x;
    }
  }
  return e;
}
const received = (w: World, p: Person) => {
  const l = emptyLedger();
  new Scanner(p.key, scope).apply(l, new Tree(), w.sim.log);
  return l.notes.map((n) => n.amount);
};
const sum = (a: bigint[]) => a.reduce((x, y) => x + y, 0n);
/** Every unit of ZEC is somewhere exactly once. */
function adds(w: World) {
  const { book, sim } = w, runs = book.runs(1000), got = sum(runs.map((r) => r.got + r.zec)), t = book.totals(), open = book.openPayout();
  // The one in progress may already be in the pool while the books wait for the final word. Never more than one.
  const early = sim.log.length - t.payouts;
  assert.ok(early === 0 || (early === 1 && open), "every note in the pool is one payout in the books");
  assert.equal(t.distributed + (early ? open!.amount : 0n), sum(w.people.flatMap((p) => received(w, p))), "what the books say is what the accounts found");
  assert.equal(new Set(book.payouts(1000).map((p) => p.sig)).size, t.payouts);
  assert.ok(sim.zec >= book.owed() + (open && !early ? open.amount + open.fee : 0n), "the treasury covers what is owed");
  assert.ok(got - t.distributed - book.owed() >= 0n);
  // Crumbs of rounding, less than one unit a holder, are shared out once more with the next drop.
  assert.ok(got <= sim.came + BigInt(runs.length * w.people.length), "nothing is shared out that did not come");
  assert.ok(sum(sim.log.map((e) => (e.event.type === "deposit" ? e.event.amount + e.event.fee : 0n))) + sim.zec <= sim.came);
}
async function toPlan(w: World) {
  for (let i = 0; i < 200 && !w.engine().plan; i++) await live(w, 1800, 60);
  const p = w.engine().plan;
  assert.ok(p, w.book.get("why"));
  return p;
}

test("weights: the average over all snapshots, a purchase for a minute gives little, below the minimum gives nothing", () => {
  const snaps = [1, 2, 3, 4].map((id) => ({ id, at: id, usd: 1 })), at = (wallet: string, ...a: number[]) => a.map((n, i) => ({ snap: i + 1, wallet, amount: BigInt(n) * 1_000_000n }));
  const r = weigh(snaps, [...at("steady", 100, 100, 100, 100), ...at("minute", 0, 400, 0, 0), ...at("small", 19, 19, 19, 19), ...at("late", 0, 0, 100, 100), ...at("ours", 900, 900, 900, 900)], 6, 20, new Set(["ours"]));
  assert.deepEqual(r.map((x) => [x.wallet, Number(x.weight / 1_000_000n), x.usd]), [["minute", 400, 100], ["steady", 400, 100], ["late", 200, 50]]);
});
test("the smallest payout: gas at most 3 percent, never below the setting and the minimum of the pool", () => {
  assert.equal(leastPayout({ ...DEFAULTS, minPayoutZec: 0.0001 }, 14_000n, 130, 10_000n), 10_201n);
  assert.ok(14_000 / (Number(leastPayout({ ...DEFAULTS, minPayoutZec: 0.0001 }, 14_000n, 50, 1n)) * 50) <= 0.03);
  assert.equal(leastPayout(DEFAULTS, 14_000n, 130, 10_000n), 250_000n);
});
test("a whole drop: dry run, approval, swap, payouts by share, small sums add up, the link is erased", async () => {
  const w = setup([600_000n, 300_000n, 100_000n, 2_000n + 20_000n, 10_000n]);
  w.sim.fund(2n * ONE);
  const p = await toPlan(w);
  assert.equal(p.lines.length, 4, "the one with $10 does not take part");
  assert.ok(p.lines.every((l, i) => i === 0 || p.lines[i - 1]!.zec >= l.zec));
  assert.deepEqual(p.lines.map((l) => l.pays), [true, true, true, true].map((_, i) => p.lines[i]!.total >= p.least));
  await live(w, 1200);
  assert.equal(w.sim.zec, 0n, "nothing moves without approval");
  w.control.approve = w.engine().plan!.id;
  await live(w, 1500);
  adds(w);
  const run = w.book.runs(1)[0]!, got = w.people.map((x) => sum(received(w, x)));
  assert.equal(run.lamports, p.lamports);
  assert.ok(w.sim.sol >= 20_000_000n - 200_000n, "gas stays");
  assert.ok(Math.abs(Number(got[0]!) / Number(got[1]!) - 2) < 0.001 && got[4] === 0n);
  const small = w.book.holder(w.people[3]!.wallet)!;
  assert.equal(got[3]! > 0n, small.owed === 0n);
  assert.equal(got[0], splitDeposit((run.got * 600_000n) / 1_022_000n, FEE_BPS).amount);
  // What is left in the books says nothing about who got which payout.
  assert.ok(!JSON.stringify(w.book.payouts(100), (_, v) => String(v)).includes("zqd1"));
  // The same approval does not start anything again.
  w.sim.fund(ONE);
  await live(w, 7200, 30);
  assert.equal(w.book.runs(10).length, 1);
});
test("a cut at every point of a drop: everybody is paid exactly once", async () => {
  const make = async () => {
    const w = setup([500_000n, 300_000n, 200_000n]);
    w.sim.fund(2n * ONE);
    const p = await toPlan(w);
    w.control.approve = p.id;
    w.sim.points = 0;
    return w;
  };
  const clean = await make();
  await live(clean, 300);
  const points = clean.sim.points, want = clean.people.map((p) => received(clean, p));
  assert.ok(points > 40 && want.every((x) => x.length === 1));
  // After the last payout the engine only waits: these points say nothing new.
  for (let at = 0; at < Math.min(points, 170); at++) for (const late of [false, true]) {
    const w = await make();
    w.sim.cutAt = at;
    w.sim.cutAfter = late;
    await live(w, 600);
    assert.deepEqual(w.people.map((p) => received(w, p)), want, `cut at ${at} ${late}`);
    assert.equal(w.book.runs(10).length, 1);
    adds(w);
  }
});
test("a bad network: lost, late, unseen and refused transactions, 60 worlds with random cuts", async () => {
  let done = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const w = setup([500_000n, 300_000n, 200_000n, 400_000n]);
    w.sim.fund(2n * ONE);
    w.control.approve = (await toPlan(w)).id;
    w.sim.random = seeded(seed * 7919);
    Object.assign(w.sim, { loss: 99, blind: 40, refuse: 30, feedLag: seed % 3 ? 0 : 1 });
    for (let i = 0; i < 25; i++) {
      w.sim.cutAt = w.sim.points + w.sim.random(40);
      w.sim.cutAfter = w.sim.random(2) === 0;
      await live(w, 120);
      adds(w);
    }
    Object.assign(w.sim, { loss: 0, blind: 0, refuse: 0, feedLag: 0, cutAt: -1 });
    await live(w, 3600);
    adds(w);
    assert.equal(w.book.openPayout(), undefined);
    done += w.book.runs(10).length;
    assert.ok(w.book.runs(10).length <= 1);
    if (w.book.runs(10).length) assert.deepEqual(w.people.map((p) => received(w, p).length), [1, 1, 1, 1], "seed " + seed);
    if (seed === 60) assert.ok(done >= 40, "most worlds get to the payouts: " + done);
  }
});
test("stop: nothing new is sent, what is sent is finished, start goes on from the same place", async () => {
  const w = setup([500_000n, 300_000n, 200_000n]);
  w.sim.fund(2n * ONE);
  w.control.approve = (await toPlan(w)).id;
  const e = w.engine();
  while (w.book.totals().payouts < 1) { await e.step(); w.sim.advance(5); }
  w.control.running = false;
  await live(w, 3600);
  const paid = w.book.totals().payouts;
  assert.ok(paid >= 1 && paid <= 2);
  assert.equal(w.engine().status.note || "", "");
  w.control.running = true;
  await live(w, 600);
  assert.deepEqual(w.people.map((p) => received(w, p).length), [1, 1, 1]);
  adds(w);
});
test("ceilings: SOL a day, room in the pool, number of payouts, a paused pool, a moved rate", async () => {
  const w = setup([500_000n, 300_000n, 200_000n], { dailySol: 1, payoutsPerDay: 2 });
  w.sim.fund(50n * ONE);
  let p = await toPlan(w);
  assert.equal(p.lamports, ONE, "the daily limit");
  // The rate fell by 5 percent after the quote: the swap fails on chain, the money stays, later the run is given up.
  w.sim.marketBps = 9500n;
  w.control.approve = p.id;
  await live(w, 4500);
  assert.equal(w.sim.zec, 0n);
  assert.equal(w.book.runs(10).length, 0);
  assert.ok(w.sim.sol > 49n * ONE);
  w.sim.marketBps = 10_000n;
  w.sim.paused = true;
  p = await toPlan(w);
  w.control.approve = p.id;
  await live(w, 600);
  assert.equal(w.book.runs(10).length, 1);
  assert.equal(w.book.totals().payouts, 0);
  w.sim.paused = false;
  await live(w, 900);
  assert.equal(w.book.totals().payouts, 2, "two a day");
  await live(w, 90_000, 60);
  assert.equal(w.book.totals().payouts, 3);
  adds(w);
  // 4 ZEC limit: a drop takes half of the free room, the rest of SOL waits.
  const v = setup([500_000n, 500_000n], { dailySol: 1000 });
  v.sim.fund(100n * ONE);
  v.sim.total = 200_000_000n;
  const q = await toPlan(v);
  assert.ok(q.expected <= 100_000_000n && q.expected > 97_000_000n);
  v.sim.total = v.sim.cap;
  v.control.approve = q.id;
  await live(v, 600);
  assert.equal(v.sim.zec, 0n, "the room is gone before the swap: nothing is bought");
});
test("automatic drops start only after the first one by hand; leaving stops payouts and keeps nothing", async () => {
  const w = setup([500_000n, 500_000n], { auto: true });
  w.sim.fund(ONE);
  const p = await toPlan(w);
  await live(w, 600);
  assert.equal(w.sim.zec, 0n);
  w.control.approve = p.id;
  await live(w, 600);
  w.book.leave(w.people[1]!.wallet);
  assert.equal(w.book.holder(w.people[1]!.wallet), undefined, "no trace");
  w.sim.fund(ONE);
  await live(w, 3 * 86_400, 60);
  assert.ok(w.book.runs(10).length >= 2);
  assert.equal(received(w, w.people[1]!).length, 1);
  adds(w);
});
const ZEC1 = 100_000_000n;
/** The long version of the two heavy tests, about five minutes: ZQASH_LONG=1. Run it after every change of the engine. */
const LONG = process.env.ZQASH_LONG === "1";
test("only ZEC: shared out as it is, without Jupiter, SOL pays the network fees only", async () => {
  const w = setup([500_000n, 300_000n, 200_000n]);
  w.sim.noJupiter = true;
  w.sim.fund(10_000_000n);
  w.sim.fundZec(40_000_000n);
  const p = await toPlan(w);
  assert.deepEqual([p.lamports, p.expected, p.zec, p.payouts], [0n, 0n, 40_000_000n, 3]);
  await live(w, 600);
  assert.equal(w.book.totals().payouts, 0, "nothing moves without approval");
  w.control.approve = p.id;
  await live(w, 600);
  assert.deepEqual(w.people.map((x) => received(w, x)), [20_000_000n, 12_000_000n, 8_000_000n].map((x) => [splitDeposit(x, FEE_BPS).amount]));
  assert.equal(w.sim.sol, 10_000_000n - 3n * 14_000n);
  assert.deepEqual([w.book.totals().receivedZec, w.book.totals().received, w.book.income(5).length], [40_000_000n, 10_000_000n, 2]);
  assert.deepEqual(w.book.runs(5).map((r) => [r.lamports, r.zec, r.got, r.sig]), [[0n, 40_000_000n, 0n, null]]);
  adds(w);
  // The same ZEC is not shared out again, and the crumbs of rounding start nothing.
  await live(w, 2 * 86_400, 60);
  assert.equal(w.book.runs(5).length, 1);
  assert.equal(w.engine().plan, null);
});
test("SOL and ZEC together: one drop, a payout has a share of both", async () => {
  const w = setup([500_000n, 300_000n, 200_000n]);
  w.sim.fund(2n * ONE);
  w.sim.fundZec(30_000_000n);
  const p = await toPlan(w);
  assert.ok(p.lamports > 19n * ONE / 10n && p.zec === 30_000_000n);
  w.control.approve = p.id;
  await live(w, 600);
  const r = w.book.runs(5);
  assert.deepEqual([r.length, r[0]!.zec, r[0]!.got], [1, 30_000_000n, p.lamports / RATE]);
  assert.equal(received(w, w.people[0]!)[0], splitDeposit((30_000_000n + p.lamports / RATE) / 2n, FEE_BPS).amount);
  adds(w);
});
test("ZEC sent during a drop waits for the next one, in the swap and in the payouts", async () => {
  // 0: before the swap is signed, 1: it is on the way, 2: between payouts
  for (const when of [0, 1, 2]) {
    const w = setup([500_000n, 300_000n, 200_000n], { dailyZec: 5 });
    w.sim.fund(2n * ONE);
    w.sim.fundZec(30_000_000n);
    const p = await toPlan(w), e = w.engine();
    w.control.approve = p.id;
    const reached = () => (when === 0 ? w.book.openRun() : when === 1 ? w.book.openRun()?.raw : w.book.totals().payouts === 1);
    while (!reached()) { await e.step(); w.sim.advance(when === 1 ? 0 : 2); }
    w.sim.fundZec(25_000_000n);
    await live(w, 900);
    const r = w.book.runs(5);
    assert.deepEqual([r.length, r[0]!.zec, r[0]!.got], [1, 30_000_000n, p.lamports / RATE], "moment " + when);
    assert.equal(w.book.totals().payouts, 3);
    assert.ok(w.sim.zec >= 25_000_000n);
    adds(w);
    const next = await toPlan(w);
    assert.ok(next.zec >= 25_000_000n && next.zec < 25_000_010n);
    w.control.approve = next.id;
    await live(w, 900);
    assert.equal(w.book.totals().payouts, 6);
    adds(w);
  }
});
test("a swap that expired is not taken for done because somebody sent ZEC at that moment", async () => {
  for (const forgetful of [false, true]) {
    const w = setup([500_000n, 500_000n]), e = w.engine();
    w.sim.fund(2n * ONE);
    const p = await toPlan(w);
    w.control.approve = p.id;
    w.sim.forgetful = forgetful;
    w.sim.loss = 100;
    while (!w.book.openRun()?.raw) await e.step();
    w.sim.fundZec(p.expected);
    await live(w, 120);
    assert.equal(w.book.runs(5).length, 0);
    w.sim.loss = 0;
    w.sim.forgetful = false;
    await live(w, 1500);
    const r = w.book.runs(5);
    assert.deepEqual([r.length, r[0]!.got, r[0]!.zec], [1, p.lamports / RATE, 0n]);
    assert.ok(w.sim.landed.has(r[0]!.sig!), "the swap in the books is on the chain");
    assert.ok(w.sim.zec >= p.expected);
    adds(w);
  }
});
test("ZEC and SOL, a transfer on the way and a cut at every point: everybody is paid exactly once", async () => {
  const make = async (sol: bigint) => {
    const w = setup([500_000n, 300_000n, 200_000n]);
    w.sim.fund(sol);
    w.sim.fundZec(30_000_000n);
    w.control.approve = (await toPlan(w)).id;
    w.sim.points = 0;
    return w;
  };
  for (const money of [10_000_000n, 2n * ONE]) {
    const clean = await make(money);
    await live(clean, 300);
    const want = clean.people.map((p) => received(clean, p)), points = Math.min(clean.sim.points, 170);
    assert.ok(points > 30 && want.every((x) => x.length === 1));
    for (let at = 0; at < points; at += LONG ? 1 : 5) for (const late of LONG ? [false, true] : [at % 2 === 0]) {
      const w = await make(money);
      w.sim.cutAt = at;
      w.sim.cutAfter = late;
      await live(w, 10);
      w.sim.fundZec(20_000_000n);
      await live(w, 600);
      assert.deepEqual(w.people.map((p) => received(w, p)), want, `cut at ${at} ${late}`);
      assert.equal(w.book.runs(10).length, 1);
      assert.ok(w.sim.zec >= 20_000_000n);
      adds(w);
    }
  }
});
test(`a bad network with ZEC coming at random moments: ${LONG ? 40 : 6} worlds, nothing is paid twice and nothing is promised twice`, async () => {
  let paid = 0;
  for (let seed = 1; seed <= (LONG ? 40 : 6); seed++) {
    const w = setup([500_000n, 300_000n, 200_000n, 400_000n], { auto: true, dailyZec: 5, poolPct: 95 });
    if (seed % 2) w.sim.fund(2n * ONE); else w.sim.fund(10_000_000n);
    w.sim.fundZec(20_000_000n);
    w.control.approve = (await toPlan(w)).id;
    w.sim.random = seeded(seed * 104_729);
    Object.assign(w.sim, { loss: 98, blind: 40, refuse: 30, feedLag: seed % 3 ? 0 : 1, forgetful: seed % 5 === 0 });
    for (let i = 0; i < 25; i++) {
      if (w.sim.random(5) === 0) w.sim.fundZec(BigInt(w.sim.random(20_000_000)));
      w.sim.cutAt = w.sim.points + w.sim.random(40);
      w.sim.cutAfter = w.sim.random(2) === 0;
      await live(w, 120);
      adds(w);
    }
    Object.assign(w.sim, { loss: 0, blind: 0, refuse: 0, feedLag: 0, forgetful: false, cutAt: -1 });
    await live(w, 86_400, 60);
    // The first drop was given up: the next one waits for a person again.
    w.control.approve = w.engine().plan?.id ?? "";
    await live(w, 2 * 86_400, 60);
    adds(w);
    assert.equal(w.book.openPayout(), undefined);
    assert.ok(w.sim.zec - w.book.owed() < 500_100n, `all that came is shared out, seed ${seed}: ${[w.sim.zec, w.book.owed(), w.sim.sol, w.book.doneRuns(), w.engine().plan?.id, w.book.get("why")].join()}`);
    paid += w.book.totals().payouts;
  }
  assert.ok(paid >= (LONG ? 160 : 24), String(paid));
});
test("little SOL: ZEC waits, a person is told what to send, the drop goes on by itself", async () => {
  const w = setup([500_000n, 300_000n, 200_000n]);
  w.sim.fund(50_000n);
  w.sim.fundZec(40_000_000n);
  const e = await live(w, 3 * 86_400, 60);
  assert.equal(w.engine().plan, null);
  assert.match(e.status.alert, /^Not enough SOL for network fees on the treasury: 0\.0001 there, send 0\.005 SOL$/);
  assert.equal(w.book.get("why"), e.status.alert);
  w.sim.fund(5_000_000n);
  const p = await toPlan(w);
  w.control.approve = p.id;
  // It runs out in the middle: the payouts stop, nobody loses anything.
  while (w.book.totals().payouts < 1) await live(w, 5);
  const left = w.sim.sol;
  w.sim.sol = 20_000n;
  const f = await live(w, 1200);
  assert.ok(w.book.totals().payouts < 3);
  assert.match(f.status.alert, /Not enough SOL/);
  adds(w);
  w.sim.sol = left;
  const g = await live(w, 1200);
  assert.equal(w.book.totals().payouts, 3);
  assert.equal(g.status.alert, "");
  adds(w);
});
test("ceilings of ZEC: a day, the room in the pool; a swap that does not work out does not hold ZEC", async () => {
  const w = setup([500_000n, 500_000n], { dailyZec: 0.3 });
  w.sim.fund(10_000_000n);
  w.sim.fundZec(ZEC1);
  assert.equal((await toPlan(w)).zec, 30_000_000n);
  const v = setup([500_000n, 500_000n], { dailyZec: 5 });
  v.sim.fund(3n * ONE);
  v.sim.fundZec(ZEC1);
  v.sim.total = v.sim.cap - 100_000_000n;
  const q = await toPlan(v);
  assert.deepEqual([q.zec, q.lamports], [50_000_000n, 0n], "half of the free room, ZEC first");
  // Jupiter takes the order and the swap fails on chain for an hour: the next drop is ZEC only.
  const u = setup([500_000n, 500_000n]);
  u.sim.fund(2n * ONE);
  u.sim.fundZec(30_000_000n);
  u.sim.marketBps = 9500n;
  u.control.approve = (await toPlan(u)).id;
  await live(u, 4500);
  assert.equal(u.book.runs(5).length, 0);
  const again = await toPlan(u);
  assert.deepEqual([again.zec, again.lamports], [30_000_000n, 0n]);
  u.control.approve = again.id;
  await live(u, 900);
  assert.equal(u.book.totals().payouts, 2);
  assert.ok(u.sim.sol > 19n * ONE / 10n);
  adds(u);
});
test("the owner takes ZEC back: before the drop it is counted again, during the swap only what is there is shared out", async () => {
  const w = setup([500_000n, 500_000n]);
  w.sim.fund(10_000_000n);
  w.sim.fundZec(40_000_000n);
  w.control.approve = (await toPlan(w)).id;
  w.sim.zec = 0n;
  await live(w, 900);
  assert.equal(w.book.runs(5).length, 0);
  assert.equal(w.book.owed(), 0n);
  const v = setup([500_000n, 500_000n]), e = v.engine();
  v.sim.fund(2n * ONE);
  v.sim.fundZec(30_000_000n);
  v.control.approve = (await toPlan(v)).id;
  while (!v.book.openRun()?.raw) await e.step();
  while (v.sim.brought.size === 0) v.sim.advance(1);
  v.sim.zec -= 30_000_000n;
  await live(v, 900);
  assert.deepEqual(v.book.runs(5).map((r) => r.zec), [0n]);
  assert.equal(v.book.totals().payouts, 2);
  adds(v);
});
test("what a transaction brought: by the token account, a new account counts from zero", () => {
  const t = (pre: any[], post: any[]) => ({ transaction: { message: { accountKeys: ["a", "b"] } }, meta: { loadedAddresses: { writable: ["c"] }, preTokenBalances: pre, postTokenBalances: post } }), b = (accountIndex: number, amount: string) => ({ accountIndex, uiTokenAmount: { amount } });
  assert.equal(change(t([b(2, "5"), b(1, "9")], [b(2, "12"), b(1, "2")]), "c"), 7n);
  assert.equal(change(t([], [b(1, "4")]), "b"), 4n);
  assert.equal(change(t([b(1, "4")], []), "b"), -4n);
  assert.equal(change(t([], []), "x"), 0n);
});
test("the creator of the coin never takes part, even when the list in the admin panel is empty", async () => {
  const w = setup([500_000n, 500_000n], { exclude: [] });
  assert.ok((await w.engine().excluded(w.settings, w.control)).has(CREATOR));
  assert.deepEqual(DEFAULTS.exclude, [CREATOR]);
});
test("control file: broken values are refused", () => {
  assert.equal(controlProblem(DEFAULTS), null);
  for (const x of [{ running: 1 }, { dailySol: -1 }, { dailyZec: 101 }, { slippageBps: 5000 }, { payoutsPerDay: 401 }, { exclude: ["x"] }, { minPayoutZec: NaN }]) assert.ok(controlProblem({ ...DEFAULTS, ...x }), JSON.stringify(x));
});
test("the swap transaction: the last instructions are the checks, a foreign size is refused", () => {
  const a = { owner: pub(50), lamports: ONE, min: 7n, before: 5n, keep: 9n, blockhash: base58.encode(new Uint8Array(32).fill(1)), microLamports: 1 }, tx = buyTx(a, pool.mints[0]!, [], [], 100_000), m = tx.message, ixs = m.compiledInstructions, last = ixs.at(-1)!, tokens = ixs.at(-2)!;
  assert.equal(view(last.data).getBigUint64(4, true), 9n);
  assert.equal(last.accountKeyIndexes[0], last.accountKeyIndexes[1]);
  assert.equal(view(tokens.data).getBigUint64(1, true), 12n);
  assert.ok(m.staticAccountKeys[tokens.accountKeyIndexes[0]!]!.equals(getAssociatedTokenAddressSync(pool.mints[0]!, pub(50))));
});

// API
const w = setup([]), OURS = person(60).publicKey.toBase58(), secret = new Uint8Array(32).fill(3);
const server = dropsServer({ book: w.book, net: w.sim, scope, site: "app.zqash.xyz", secret, treasury: w.sim.treasury.publicKey.toBase58(), settings: () => w.settings, control: () => w.control, mint: async () => ({ program: TOKEN_2022_PROGRAM_ID.toBase58(), decimals: 6 }), price: async () => 0.001, excluded: async () => new Set([OURS]), behindProxy: false, perMinute: 1000, now: () => w.sim.time }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
after(() => (server.closeAllConnections(), server.close()));
const call = async (path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/drops${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  return { code: r.status, body: (await r.json()) as any };
};
async function join(n: number, o: { wallet?: string; address?: string; site?: string; signedAddress?: string; wait?: number; nonce?: string } = {}) {
  const k = person(n), wallet = o.wallet ?? k.publicKey.toBase58(), address = o.address ?? dropAddress(AccountKey.generate(), scope), { body } = await call("/nonce", { wallet });
  w.sim.time += o.wait ?? 0;
  const sent = { wallet, address, nonce: o.nonce ?? body.nonce, signature: base58.encode(ed25519.sign(utf8(joinText({ site: o.site ?? "app.zqash.xyz", wallet, address: o.signedAddress ?? address, nonce: o.nonce ?? body.nonce, until: body.until })), k.secretKey.subarray(0, 32))) };
  return { sent, ...(await call("/join", sent)) };
}
test("sign-up: own signature, own site, own address, once, in time, enough tokens, not ours", async () => {
  const rich = (n: number) => w.sim.tokens.set(person(n).publicKey.toBase58(), 50_000n * 1_000_000n);
  [30, 31, 60].forEach(rich);
  const ok = await join(30);
  assert.equal(ok.code, 200);
  assert.equal(ok.body.connected, true);
  assert.equal(w.book.holder(ok.sent.wallet)!.address, ok.sent.address);
  assert.equal((await call("/join", ok.sent)).code, 401, "a replay");
  assert.equal((await join(31, { site: "evil.example" })).code, 401);
  assert.equal((await join(31, { signedAddress: dropAddress(AccountKey.generate(), scope) })).code, 401, "a swapped address");
  assert.equal((await join(31, { wallet: ok.sent.wallet })).code, 401, "a foreign wallet");
  assert.equal((await join(31, { wait: 601 })).code, 401, "too late");
  assert.equal((await join(31, { address: dropAddress(AccountKey.generate(), { ...scope, pool: new Uint8Array(32) }) })).body.error, "address");
  assert.deepEqual([(await join(32)).body.error, (await join(60)).body.error], ["holding", "excluded"]);
  assert.equal(w.book.holders().length, 1);
});
test("the state of a wallet is shown only with its pass, the public page names no holders, switched off means not found", async () => {
  const j = await join(31), { wallet } = j.sent, pass = j.body.pass;
  assert.equal((await call("/me", { wallet, pass: "x" })).code, 401);
  assert.equal((await call("/me", { wallet: person(30).publicKey.toBase58(), pass })).code, 401);
  assert.equal((await call("/me", { wallet, pass })).body.connected, true);
  const all = JSON.stringify((await call("")).body);
  assert.ok(!all.includes(wallet) && !all.includes("zqd1"));
  assert.equal((await call("/leave", { wallet, pass })).body.connected, false);
  assert.equal((await call("/me", { wallet, pass })).body.connected, false);
  for (const f of ["off", "admin"] as const) {
    w.settings.flags.drops = f;
    for (const [p, b] of [["", undefined], ["/nonce", { wallet }], ["/join", {}], ["/me", { wallet, pass }]] as const) assert.equal((await call(p, b)).code, 404);
  }
  // Only me: a request with the preview pass gets in, any other does not. Off is off for the pass too.
  const look = async (pass: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/drops`, { headers: { "x-zqash-preview": pass } })).status;
  w.settings.flags.drops = "admin";
  assert.deepEqual([await look(previewPass(secret)), await look("x"), await look(previewPass(new Uint8Array(32)))], [200, 404, 404]);
  w.settings.flags.drops = "off";
  assert.equal(await look(previewPass(secret)), 404);
  w.settings.flags.drops = "on";
});
