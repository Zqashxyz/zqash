// The drops themselves: snapshots, a dry run, the swap, payouts. One small step at a time, one transaction at a time.
// The rule for money: the signed transaction is written down before it is sent, and a new one is signed only when the old one certainly can not land any more.
import { randomInt } from "node:crypto";
import { PublicKey, VersionedTransaction, type Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { DEPOSIT_UNITS, ZEC, budgetIxs, commitment, depositIx, mintOf, parseDropAddress, randomNoteNumber, sealDrop, splitDeposit, view, dropPartial, type PoolConfig, type Scope, type SeenEvent } from "../../packages/account/src/index.ts";
import { readPool, type PoolView } from "../admin/pool-view.ts";
import type { Settings } from "../admin/settings.ts";
import { legacyTx } from "../src/tx.ts";
import { curveAddress, readCurve } from "../tiers/pump.ts";
import { FLAG as SUPPLY } from "../hold/desk.ts";
import { isDark, type Book, type Payout, type Run } from "./book.ts";
import { CREATOR, type DropsControl } from "./control.ts";
import type { DropsNet } from "./net.ts";
import { leastPayout, makePlan, payoutGas, units, weigh, type Plan } from "./plan.ts";
import type { Buyer } from "./swap.ts";

export const FLAG = "drops";
/** The tag of a hidden note changes this often, seconds: longer than between two drops, so one proof covers many snapshots. */
const DARK_PERIOD = 7 * 86_400;
const DAY = 86_400, PLAN_FRESH = 1800, PLAN_VALID = 7200, SWAP_GAS = 200_000n, MIN_SWAP = 50_000_000n;
/** Less ZEC than this waits for more: units, about the same money as MIN_SWAP. */
const MIN_ZEC = 500_000n;
/** Blocks to wait for a word about an expired swap when ZEC did come to the treasury, about ten minutes. */
const DOUBT = 1500;
/** Rent of the token accounts a swap may open: SOL that can leave besides the agreed sum. */
const SWAP_SPARE = 12_000_000n;

export interface DropsOptions {
  book: Book;
  net: DropsNet;
  buyer: Buyer;
  /** ZEC for this SOL by the market price, from another source than the route. */
  fair?: (lamports: bigint) => Promise<bigint>;
  treasury: Keypair;
  pool: PoolConfig;
  control: () => DropsControl;
  settings: () => Settings;
  mint: (ca: string) => Promise<{ program: string; decimals: number }>;
  price: (s: Settings) => Promise<number>;
  feed: { index(): Promise<{ count: number; rootSeq: string }>; events(from: number): Promise<SeenEvent[]> };
  /** our own wallets, never holders */
  ours: string[];
  microLamports: number;
  /** Length of the day for snapshots, seconds. Another one only on a local node. */
  day?: number;
  /** pause between payouts, seconds */
  gap: [number, number];
  now?: () => number;
  random?: (n: number) => number;
  log?: (message: string, extra?: Record<string, string | number | boolean>) => void;
  /** Dark Supply: which state of the pool a snapshot belongs to. */
  hold?: { countAt(rootSeq: bigint): Promise<number | null> };
  /** a power cut for tests */
  fault?: (point: string) => void;
}
interface Till {
  sol: bigint;
  zec: bigint;
  hasZec: boolean;
}
export interface Status {
  /** what it is doing or waiting for, for a person */
  note: string;
  /** somebody has to do something, empty when all is well */
  alert: string;
  till: Till | null;
  plan: Plan | null;
}
const show = (lamports: bigint) => String(Math.ceil(Number(lamports) / 1e5) / 1e4);
const big = (_: string, v: unknown) => (typeof v === "bigint" ? { $: String(v) } : v), unbig = (_: string, v: any) => (v && typeof v === "object" && typeof v.$ === "string" ? BigInt(v.$) : v);

export class Drops {
  readonly #o: DropsOptions;
  readonly #ata: PublicKey;
  readonly #zec: PublicKey;
  readonly #scope: Scope;
  readonly #me: string;
  #note = "";
  #alert = "";
  #till: Till | null = null;
  #incomeAt = 0;
  #planTry = 0;
  /** tries of the snapshot that is due */
  #late = 0;
  constructor(o: DropsOptions) {
    this.#o = o;
    this.#zec = mintOf(o.pool, ZEC);
    this.#ata = getAssociatedTokenAddressSync(this.#zec, o.treasury.publicKey);
    this.#scope = { cluster: o.pool.cluster, pool: o.pool.pool.toBytes() };
    this.#me = o.treasury.publicKey.toBase58();
  }
  #now = () => (this.#o.now ?? (() => Math.floor(Date.now() / 1000)))();
  #random = (n: number) => (this.#o.random ?? randomInt)(n);
  #say = (m: string, x: Record<string, string | number | boolean> = {}) => this.#o.log?.(m, x);
  get address() {
    return this.#me;
  }
  get plan(): Plan | null {
    const s = this.#o.book.get("plan");
    return s ? JSON.parse(s, unbig) : null;
  }
  get status(): Status {
    return { note: this.#note, alert: this.#alert, till: this.#till, plan: this.plan };
  }

  /** One step. true: there is more to do right away. */
  async step(): Promise<boolean> {
    const { book, control, settings } = this.#o, c = control(), s = settings();
    // What is already signed is brought to an end always: with the flag off and after the stop button too.
    const run = book.openRun(), out = book.openPayout();
    if (run?.raw) return this.#watchRun(run, c.running);
    if (out?.raw) return this.#watchPayout(out, c.running);
    if ((s.flags[FLAG] ?? "off") === "off") return (this.#alert = ""), this.#wait("The update is off");
    await this.#readTill();
    this.#checkGas(c);
    await this.#income();
    if (!s.token.ca) return this.#wait("No token yet: set the CA first");
    await this.#snapshot(s, c);
    if (this.#till!.zec < book.owed() + (out ? out.amount + out.fee : 0n)) throw new Error("the treasury holds less ZEC than the books say, drops are stopped");
    if (run) return !c.running ? this.#wait("Stopped") : run.lamports ? this.#signRun(run, c) : this.#share(run);
    if (out) return c.running ? this.#signPayout(out) : this.#wait("Stopped");
    await this.#replan(s, c);
    if (!c.running) return this.#wait("Stopped");
    const paying = await this.#nextPayout(c);
    return paying === "none" ? this.#startRun(s, c) : paying === "made";
  }
  #wait(note: string) {
    this.#note = note;
    return false;
  }

  // The treasury
  /** The final state, never older than our own last action. */
  async #readTill() {
    const [me, zec] = await this.#o.net.accounts([this.#o.treasury.publicKey, this.#ata], Number(this.#o.book.get("slot") ?? 0));
    const has = zec?.owner === TOKEN_PROGRAM_ID.toBase58();
    this.#till = { sol: me?.lamports ?? 0n, zec: has ? view(zec!.data).getBigUint64(64, true) : 0n, hasZec: has };
  }
  /** ZEC on the treasury that is promised to nobody. */
  #spare = () => this.#till!.zec - this.#o.book.owed();
  /** Payouts cost SOL even when the drops themselves come in ZEC. Called when there is something to send: an empty treasury bothers nobody. */
  #checkGas(c: DropsControl) {
    const { book, microLamports } = this.#o, sol = this.#till!.sol, people = Math.min(book.holders().filter((h) => h.active).length, c.payoutsPerDay), need = payoutGas(microLamports) * BigInt(people + 3);
    this.#alert = sol < need && (book.owed() > 0n || this.#spare() >= MIN_ZEC || !!book.openPayout()) ? `Not enough SOL for network fees on the treasury: ${show(sol)} there, send ${show(need * 3n > 5_000_000n ? need * 3n : 5_000_000n)} SOL` : "";
  }
  async #income() {
    if (this.#now() - this.#incomeAt < 60) return;
    const { book, net } = this.#o;
    let more = false;
    for (const [asset, cursor, least, account] of [[1, "income", 1_000_000n, undefined], [ZEC, "income/zec", 10_000n, this.#ata.toBase58()]] as const) {
      const list = await net.income(this.#me, book.get(cursor), account);
      book.atomic(() => {
        for (const x of list) if (x.amount >= least) book.addIncome(x.sig, asset, x.at, x.amount);
        if (list.length) book.set(cursor, list.at(-1)!.sig);
      });
      more ||= list.length >= 100;
    }
    if (!more) this.#incomeAt = this.#now();
  }

  // Snapshots
  /** The day is split into equal parts with one random moment in each: nobody knows it in advance, it is not shown anywhere. */
  async #snapshot(s: Settings, c: DropsControl) {
    const { book, net } = this.#o, now = this.#now(), part = Math.floor((this.#o.day ?? DAY) / c.snapshotsPerDay), slot = Math.floor(now / part), saved = book.get("snap")?.split("/").map(Number);
    if (!saved || saved[0] !== slot || saved[2] !== part) {
      // Only what is left of the current part: a restart does not miss it and does not look back.
      const left = (slot + 1) * part - now;
      book.set("snap", [slot, now + this.#random(Math.max(1, left)), part].join("/"));
      return;
    }
    if (saved[1]! < 0 || now < saved[1]!) return;
    const holders = book.holders().filter((h) => h.active && !isDark(h.wallet)), m = await this.#o.mint(s.token.ca), usd = await this.#o.price(s), program = new PublicKey(m.program), amounts = new Map<string, bigint>();
    const atas = holders.map((h) => getAssociatedTokenAddressSync(new PublicKey(s.token.ca), new PublicKey(h.wallet), true, program)), dark = this.#o.hold && s.flags[SUPPLY] === "on" ? this.#o.hold : null;
    // With every hundred accounts comes the tree of the pool, from the same moment. The same tree everywhere: no token is on a wallet and hidden at once.
    const list: Awaited<ReturnType<DropsNet["accounts"]>> = [], seqs = new Set<bigint>();
    for (let i = 0; i === 0 || i < atas.length; i += 99) {
      const [tree, ...part] = await net.accounts([this.#o.pool.tree, ...atas.slice(i, i + 99)]);
      if (tree) seqs.add(view(tree.data).getBigUint64(48, true));
      list.push(...part);
    }
    holders.forEach((h, i) => amounts.set(h.wallet, list[i]?.owner === m.program ? view(list[i]!.data).getBigUint64(64, true) : 0n));
    let point: { count: number; period: number } | undefined;
    if (dark) {
      const count = seqs.size === 1 ? await dark.countAt([...seqs][0]!).catch(() => null) : null;
      // Somebody used the pool right now or the pool data is late: once more in a moment. It does not get better: the snapshot is taken for open balances only.
      if (count === null && ++this.#late < 10) return;
      if (count !== null) point = { count, period: Math.floor(now / DARK_PERIOD) };
    }
    this.#late = 0;
    book.addSnap(now, usd, amounts, point);
    book.set("snap", [slot, -1, part].join("/"));
  }
  /** Never holders: our wallets, the creator, everything from the list in the admin panel. The curve and the pools can not sign up at all, they have no key. */
  async excluded(s: Settings, c: DropsControl): Promise<Set<string>> {
    const out = new Set([this.#me, CREATOR, ...this.#o.ours, ...s.team.wallets, ...c.exclude]);
    if (s.token.ca) {
      const curve = readCurve((await this.#o.net.accounts([new PublicKey(curveAddress(s.token.ca))]))[0]);
      if (curve) out.add(curve.creator);
    }
    return out;
  }

  // Dry run
  async #pool(): Promise<PoolView> {
    return readPool((await this.#o.net.accounts([this.#o.pool.pool]))[0]!.data);
  }
  #room = (p: PoolView) => { const a = p.assets[ZEC - 1]!; return a.cap > a.total ? a.cap - a.total : 0n; };
  /** The plan stays the same for half an hour: the admin approves exactly what is on the screen. */
  async #replan(s: Settings, c: DropsControl) {
    const { book } = this.#o, now = this.#now(), have = this.plan;
    if (have && (now - have.at < PLAN_FRESH || (c.approve === have.id && now - have.at < PLAN_VALID))) return;
    if (now - this.#planTry < 60) return;
    this.#planTry = now;
    const made = await this.#makePlan(s, c);
    if (typeof made === "string") {
      if (have) book.set("plan", "");
      book.set("why", made);
    } else {
      book.set("why", "");
      book.set("plan", JSON.stringify(made, big));
    }
  }
  async #makePlan(s: Settings, c: DropsControl): Promise<Plan | string> {
    const { book, microLamports } = this.#o, now = this.#now(), snaps = book.freshSnaps();
    if (snaps.length < c.snapshotsPerDay) return `Collecting snapshots: ${snaps.length} of ${c.snapshotsPerDay}`;
    const { decimals } = await this.#o.mint(s.token.ca), active = new Set(book.holders().filter((h) => h.active).map((h) => h.wallet)), out = await this.excluded(s, c);
    const weighed = weigh(snaps, book.amounts(), decimals, c.minHoldUsd, out).filter((w) => active.has(w.wallet));
    if (!weighed.length) return "Nobody holds enough to take part yet";
    const gas = payoutGas(microLamports), owed = new Map(book.holders().map((h) => [h.wallet, h.owed]));
    const pool = await this.#pool(), room = (this.#room(pool) * BigInt(c.poolPct)) / 100n - book.owed();
    const ready = this.#zecPart(c, room), zec = typeof ready === "string" ? 0n : ready;
    // ZEC that is already here does not wait for a swap that does not work out.
    const swap = await this.#solPart(c, weighed.length, gas, room - zec).catch((e) => { if (!zec) throw e; return "The swap does not answer, only ZEC goes out"; });
    if (typeof swap === "string" && !zec) return typeof ready === "string" && this.#spare() >= MIN_ZEC ? ready : swap;
    if (this.#alert) return this.#alert;
    const { lamports, expected } = typeof swap === "string" ? { lamports: 0n, expected: 0n } : swap;
    const least = leastPayout(c, gas, lamports ? Number(lamports) / Number(expected) : book.rate(), pool.assets[ZEC - 1]!.minDeposit);
    const plan = makePlan({ at: now, lamports, zec, expected, control: c, weighed, owed, snaps: snaps.map((x) => x.id), gas, swapGas: SWAP_GAS, least, feeBps: pool.feeBps });
    // Better one good drop than ten where nearly everybody gets a promise.
    if (plan.paysOut * 2n < plan.lines.reduce((a, l) => a + l.total, 0n)) return "Most shares are too small to pay out yet, the money adds up";
    return plan;
  }
  /** ZEC that came as it is. A string: why not now. */
  #zecPart(c: DropsControl, room: bigint): bigint | string {
    const today = units(c.dailyZec, 8) - this.#o.book.zecSince(this.#now() - DAY), zec = [this.#spare(), today, room].reduce((a, b) => (a < b ? a : b));
    return zec >= MIN_ZEC ? zec : this.#spare() < MIN_ZEC ? "Waiting for ZEC" : today < MIN_ZEC ? "The daily limit of ZEC is used up" : "The pool is near its ZEC limit, ZEC waits on the treasury";
  }
  /** SOL for the swap and what it gives. A string: why not now. */
  async #solPart(c: DropsControl, people: number, gas: bigint, room: bigint): Promise<{ lamports: bigint; expected: bigint } | string> {
    const { book, buyer } = this.#o, now = this.#now();
    // Gas for this drop and one more, or the reserve from the settings, whatever is larger.
    const reserve = [units(c.gasSol, 9), gas * BigInt(people) * 2n + SWAP_SPARE + SWAP_GAS].reduce((a, b) => (a > b ? a : b));
    let lamports = this.#till!.sol - reserve;
    const today = units(c.dailySol, 9) - book.swappedSince(now - DAY);
    if (today < MIN_SWAP) return "The daily limit is used up";
    if (lamports > today) lamports = today;
    if (lamports < MIN_SWAP) return "Waiting for SOL or ZEC";
    if (now < Number(book.get("swap/rest") ?? 0) && this.#spare() >= MIN_ZEC) return "The last swap did not pass, only ZEC goes out";
    let expected = await buyer.quote(lamports);
    if (expected > room) {
      // A little less than fits, the rest waits on the treasury.
      lamports = room > 0n ? (((lamports * room) / expected) * 99n) / 100n : 0n;
      if (lamports < MIN_SWAP) return "The pool is near its ZEC limit, SOL waits on the treasury";
      expected = await buyer.quote(lamports);
    }
    // A route may be honest and still terrible: too little money in the pools it goes through.
    const fair = await this.#o.fair?.(lamports);
    if (fair && expected * 100n < fair * 97n) return "The swap rate is more than 3% below the market, waiting";
    return { lamports, expected };
  }

  // Swap
  async #startRun(s: Settings, c: DropsControl) {
    const { book, buyer } = this.#o, p = this.plan, now = this.#now();
    if (!p) return this.#wait(book.get("why") || "Counting");
    if (c.approve !== p.id && !(c.auto && book.doneRuns() > 0)) return this.#wait("A dry run is ready, waiting for approval");
    // Everything is checked again right before the money moves.
    const drop = (why: string) => (book.set("plan", ""), book.set("why", why), (this.#planTry = 0), this.#wait(why));
    if (now - p.at > PLAN_VALID) return drop("The approved dry run is too old, counting again");
    if (String(book.freshSnaps().map((x) => x.id).filter((id) => p.snaps.includes(id))) !== String(p.snaps)) return drop("Counting again");
    if (p.lamports && this.#till!.sol < p.lamports + SWAP_SPARE + SWAP_GAS) return drop("SOL left the treasury, counting again");
    if (this.#spare() < p.zec) return drop("ZEC left the treasury, counting again");
    if (this.#alert) return this.#wait(this.#alert);
    if ((p.lamports && book.swappedSince(now - DAY) + p.lamports > units(c.dailySol, 9)) || (p.zec && book.zecSince(now - DAY) + p.zec > units(c.dailyZec, 8))) return drop("Over the daily limit, counting again");
    if (((this.#room(await this.#pool()) * BigInt(c.poolPct)) / 100n) < p.min + p.zec + book.owed()) return drop("No room in the pool any more, counting again");
    if (p.lamports && (await buyer.quote(p.lamports)) < p.min) return drop("The rate moved, counting again");
    const active = new Set(book.holders().filter((h) => h.active).map((h) => h.wallet)), out = await this.excluded(s, c), weights = new Map(p.weights.filter(([w]) => active.has(w) && !out.has(w)).map(([w, x]) => [w, BigInt(x)]));
    if (!weights.size) return drop("Nobody is left in the dry run, counting again");
    book.startRun(now, p.lamports, p.zec, p.min, weights, p.snaps);
    book.set("plan", "");
    this.#say("drop started", { sol: Number(p.lamports) / 1e9, zec: Number(p.zec) / 1e8, holders: weights.size });
    this.#o.fault?.("run:started");
    return true;
  }
  /** A drop without a swap: the ZEC is here, it only has to be written down who it belongs to. */
  #share(r: Run) {
    const { book } = this.#o;
    if (this.#spare() < r.zec) {
      book.cancelRun(r.id);
      return this.#wait("ZEC left the treasury, counting again");
    }
    book.creditRun(r.id, 0n, r.zec);
    this.#say("ZEC shared out without a swap", { zec: Number(r.zec) / 1e8 });
    this.#o.fault?.("run:credited");
    return true;
  }
  async #signRun(r: Run, c: DropsControl) {
    const { book, net, buyer, treasury, microLamports } = this.#o, now = this.#now();
    if (now < r.retry) return this.#wait("The swap did not pass, trying again soon");
    // Nothing is in flight here. An hour without a swap: the people keep their snapshots, the SOL stays.
    if (now - r.at > 3600) {
      book.cancelRun(r.id);
      // The ZEC of this drop does not wait for the next try with it.
      book.set("swap/rest", String(now + DAY / 4));
      this.#say("swap given up, nothing was spent");
      return this.#wait("The swap did not pass, counting again");
    }
    const { blockhash, lastValidBlockHeight } = await net.blockhash(), before = this.#till!.zec, keep = this.#till!.sol - r.lamports - SWAP_SPARE;
    if (keep < 0n) throw new Error("not enough SOL on the treasury for the swap");
    let tx: VersionedTransaction;
    try {
      tx = await buyer.build({ owner: treasury.publicKey, lamports: r.lamports, min: r.expected, before, keep, blockhash, microLamports });
    } catch (e) {
      book.unsignRun(r.id, now + 30);
      throw e;
    }
    // A stop pressed while Jupiter was answering counts.
    if (!this.#o.control().running) return this.#wait("Stopped");
    tx.sign([treasury]);
    const raw = tx.serialize();
    book.signRun(r.id, { raw, sig: base58.encode(tx.signatures[0]!), last: lastValidBlockHeight, min: r.expected, before });
    this.#o.fault?.("run:signed");
    await net.send(raw).catch((e) => this.#say("swap not accepted by the node", { reason: String(e.message).slice(0, 200) }));
    this.#o.fault?.("run:sent");
    this.#note = "Swapping SOL into ZEC";
    return true;
  }
  /**
   * The state decides, not the word of a node: ZEC grew by at least the minimum or the swap did not happen.
   * The other way round it is not enough: somebody may have sent ZEC to the treasury at the same moment. Then the transaction itself says what it brought, the rest waits for the next drop.
   */
  async #watchRun(r: Run, running: boolean) {
    const { book, net } = this.#o, at = await net.final(), s = await net.signature(r.sig!);
    this.#note = "Swapping SOL into ZEC";
    if (!(s?.final) && at.height <= r.last) {
      if (running && !s) await net.send(r.raw!).catch(() => {});
      return true;
    }
    const slot = Math.max(at.slot, s?.slot ?? 0), [a] = await net.accounts([this.#ata], slot), zec = a?.owner === TOKEN_PROGRAM_ID.toBase58() ? view(a.data).getBigUint64(64, true) : 0n;
    const passed = !!s && !s.failed;
    let got: bigint | null = null;
    if (passed || (!s && zec - r.before! >= r.min!)) {
      const brought = await net.tokenChange(r.sig!, this.#ata.toBase58());
      if (brought === null && at.height <= r.last + DOUBT) return true;
      // No node remembers it for ten minutes: only a transaction seen as passed counts.
      got = brought ?? (passed ? (zec > r.before! ? zec - r.before! : 0n) : null);
      if (!passed && !got) got = null;
    }
    if (got !== null) {
      // Never more than there is: the owner may have taken some ZEC back meanwhile.
      const spare = zec - book.owed(), left = spare > got ? spare - got : 0n;
      book.set("slot", String(slot));
      book.creditRun(r.id, got < spare ? got : spare > 0n ? spare : 0n, left < r.zec ? left : r.zec);
      this.#say("swap done", { zec: Number(got) / 1e8, sig: r.sig! });
      this.#o.fault?.("run:credited");
      return true;
    }
    book.unsignRun(r.id, this.#now() + 20 * Math.min(r.attempts, 10));
    return true;
  }

  // Payouts
  /** "wait": there is something to pay, but not now. No new swap starts until then: ZEC that can not leave is not bought. */
  async #nextPayout(c: DropsControl): Promise<"made" | "wait" | "none"> {
    const { book, feed, microLamports } = this.#o, now = this.#now(), rate = book.rate();
    const waiting = book.holders().filter((h) => h.active && h.owed > 0n);
    if (!waiting.length) return "none";
    const pool = await this.#pool(), a = pool.assets[ZEC - 1]!, gas = payoutGas(microLamports), least = leastPayout(c, gas, rate, a.minDeposit), out = await this.excluded(this.#o.settings(), c), ready = waiting.filter((h) => h.owed >= least && !out.has(h.wallet));
    if (!ready.length) return "none";
    if (now < Number(book.get("next") ?? 0)) return this.#hold(this.#note === "Stopped" ? "Paying out" : this.#note || "Paying out", false);
    if (pool.paused) return this.#hold("Deposits into the pool are paused, payouts wait");
    if (book.paidSince(now - DAY) >= c.payoutsPerDay) return this.#hold("The daily number of payouts is reached, the rest goes tomorrow");
    if (this.#till!.sol < gas * 3n) return this.#hold(this.#alert || "Not enough SOL for network fees on the treasury");
    const fits = ready.filter((h) => splitDeposit(h.owed, pool.feeBps).amount <= this.#room(pool));
    if (!fits.length) return this.#hold("The pool is at its ZEC limit, payouts wait for room");
    // A random order: the place in the list says nothing about the holder.
    const h = fits[this.#random(fits.length)]!, { amount, fee } = splitDeposit(h.owed, pool.feeBps), number = randomNoteNumber(), { ct } = sealDrop(parseDropAddress(h.address, this.#scope), ZEC, amount, number), { count } = await feed.index();
    book.addPayout({ at: now, wallet: h.wallet, address: h.address, amount, fee, number, ct, since: count });
    this.#o.fault?.("payout:created");
    return "made";
  }
  #hold(note: string, pause = true): "wait" {
    this.#note = note;
    if (pause) this.#o.book.set("next", String(this.#now() + 60));
    return "wait";
  }
  async #signPayout(p: Payout) {
    const { book, net, treasury, pool, microLamports } = this.#o;
    if (p.attempts >= 5) {
      // Nothing is in flight: the money goes back to what is owed, somebody else may be next.
      book.voidPayout(p);
      book.set("next", String(this.#now() + 600));
      throw new Error("a payout was refused five times, it will be tried again later");
    }
    const partial = dropPartial(parseDropAddress(p.address, this.#scope), p.number), me = treasury.publicKey, bh = await net.blockhash();
    if (!this.#o.control().running) return this.#wait("Stopped");
    const t = legacyTx(bh, [treasury], [...budgetIxs(DEPOSIT_UNITS, microLamports), createAssociatedTokenAccountIdempotentInstruction(me, this.#ata, me, this.#zec), depositIx(pool, { from: me, asset: ZEC, amount: p.amount, fee: p.fee, partial, ct: p.ct })]);
    book.signPayout(p.id, { raw: t.raw, sig: t.signature, last: t.last });
    this.#o.fault?.("payout:signed");
    await net.send(t.raw).catch((e) => this.#say("payout not accepted by the node", { reason: String(e.message).slice(0, 200) }));
    this.#o.fault?.("payout:sent");
    this.#note = "Paying out";
    return true;
  }
  /** Final in the block: done. Expired: we look for this very note in the pool. Only when all data up to a block after the expiry shows no such note, a new transaction is signed. */
  async #watchPayout(p: Payout, running: boolean) {
    const { book, net, feed, pool } = this.#o, at = await net.final(), s = await net.signature(p.sig!);
    this.#note = "Paying out";
    if (s?.final && !s.failed) return this.#paid(p, p.sig!, s.slot);
    if (!s?.final && at.height <= p.last) {
      if (running && !s) await net.send(p.raw!).catch(() => {});
      return true;
    }
    const [tree] = await net.accounts([pool.tree], at.slot), chainSeq = view(tree!.data).getBigUint64(48, true), { rootSeq } = await feed.index();
    if (BigInt(rootSeq) < chainSeq) return true;
    const cm = String(commitment(dropPartial(parseDropAddress(p.address, this.#scope), p.number), ZEC, p.amount)), found = (await feed.events(p.since)).find((e) => e.event.type === "deposit" && String(e.event.cm) === cm);
    if (found) return this.#paid(p, found.signature, at.slot);
    book.unsignPayout(p.id);
    return true;
  }
  #paid(p: Payout, sig: string, slot: number) {
    const { book, gap } = this.#o, now = this.#now();
    book.donePayout(p.id, sig, now);
    book.set("slot", String(slot));
    book.set("next", String(now + gap[0] + this.#random(gap[1] - gap[0] + 1)));
    this.#say("payout done", { sig });
    this.#o.fault?.("payout:done");
    return true;
  }
}
