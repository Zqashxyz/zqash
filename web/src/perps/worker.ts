// Perps inside the account worker. A trade is a list of small steps. Before a step sends anything it is written down, and after a break the balances tell whether it happened:
// nothing that moves money is ever sent twice on a guess. The key of a fresh wallet signs here and does not leave.
import { AccountLayout } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { decode, encode, type FreshWallet } from "../../../packages/account/src/index.ts";
import type { RpcChain } from "../../../services/client/index.ts";
import { checkMove, checkWithdraw, coins, fromPriceLots, lotsFor, orderMessage, toPriceLots, units, type GumMarket } from "../../../packages/swap/src/perps/gum.ts";
import { ApiError, accountOf, type GumPort, type LinePort, type Position } from "./api.ts";
import { depositTx, swapTx, usdcAccount, type Ready } from "./swap.ts";
import { KEEP, WITHDRAWAL, type PerpMarket, type PerpOrder, type PerpProblem, type PerpView, type Stage } from "./types.ts";

type Sent =
  | ({ what: "solana"; next: Stage } & Ready)
  /** in or out: the balance on the other side was this */
  | { what: "move"; way: "in" | "out"; at: number; before: bigint; amount: bigint }
  | { what: "order"; at: number; id: string }
  | { what: "home"; at: number; spot: bigint; id?: string };
export interface Job {
  index: number;
  address: string;
  symbol: string;
  long: boolean;
  lev: number;
  spend: bigint;
  shown: bigint;
  stage: Stage;
  leaving: boolean;
  usd: bigint;
  /** USDC that was on the wallet before us: not ours to move */
  had: bigint;
  at: PerpView["at"];
  /** the margin when the order went out, the size of the position, and what closing it gave */
  paid?: bigint;
  size?: string;
  result?: bigint;
  sent?: Sent;
  problem?: PerpProblem;
  /** failures in a row */
  tries: number;
  /** when the stage began */
  since: number;
}
export interface PerpsPorts {
  chain: Pick<RpcChain, "blockhash" | "blockHeight" | "balance" | "accounts" | "send" | "status" | "priority">;
  gum: GumPort;
  store: { get(n: string): Promise<Uint8Array | null>; put(e: Record<string, Uint8Array | null>): Promise<void> };
  lock: <T>(name: string, f: () => Promise<T>) => Promise<T>;
  wallet(index: number): FreshWallet;
  /** The wallet goes back into the hidden balance, as always. */
  sendBack(index: number): Promise<void>;
  changed(): void;
  /** a test has its own */
  tx?: { swap: typeof swapTx; deposit: typeof depositTx };
  now?: () => number;
}
/** A signature for GUM lives less than two minutes. After this long an action that left no trace will never happen. */
const DEAD = 150_000;
/** A look asks several things one after another, each has a limit of its own. All together they may not take longer: the user is waiting for the answer. */
const LOOK = 45_000;
/** The way in. From any of these the way back starts where the money is. */
const BACK: Partial<Record<Stage, Stage>> = { swap: "sell", deposit: "sell", in: "home", order: "close", open: "close", stopped: "close" };
const NAME = "perps", most = (x: bigint) => (x * 98n) / 100n, lower = (a: bigint, b: bigint) => (a < b ? a : b);
const usd = (x: bigint) => `${x / 1_000_000n}.${String(x % 1_000_000n).padStart(6, "0")}`;
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), to64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const key = (w: FreshWallet) => Keypair.fromSecretKey(w.secretKey), sign = (m: Uint8Array, w: FreshWallet) => ed25519.sign(m, w.secretKey.slice(0, 32));
const lotsOf = (m: PerpMarket): GumMarket => ({ symbol: m.symbol, baseDecimals: m.baseDecimals, baseLotSize: m.baseLotSize, quoteLotSize: m.quoteLotSize });

export class PerpsDesk {
  readonly #o: PerpsPorts;
  readonly #now: () => number;
  readonly #tx: NonNullable<PerpsPorts["tx"]>;
  #jobs: Job[] = [];
  #lines = new Map<number, LinePort>();
  #positions = new Map<number, Position>();
  #wait = new Map<number, number>();
  #misses = new Map<number, number>();
  /** the trade whose step runs now, and the trades that wait because GUM has too many requests */
  #active: number | undefined;
  #busy = new Set<number>();
  constructor(o: PerpsPorts) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
    o.gum.onBusy = () => {
      if (this.#active === undefined || this.#busy.has(this.#active)) return;
      this.#busy.add(this.#active);
      o.changed();
    };
    this.#tx = o.tx ?? { swap: swapTx, deposit: depositTx };
  }
  async open() {
    this.#jobs = await this.#load();
  }
  close() {
    this.#lines.forEach((l) => l.close());
    this.#lines.clear();
    this.#positions.clear();
    this.#busy.clear();
    this.#jobs = [];
  }
  has = (index: number) => this.#jobs.some((j) => j.index === index);
  get busy() {
    return this.#jobs.length > 0;
  }
  get view(): PerpView[] {
    return this.#jobs.map((j) => {
      const p = this.#positions.get(j.index), problem = j.problem && j.problem !== "network" && j.problem !== "slow" ? j.problem : this.#busy.has(j.index) ? "busy" : j.problem;
      return { index: j.index, address: j.address, symbol: j.symbol, long: j.long, lev: j.lev, stage: j.stage, leaving: j.leaving, usd: j.usd, ...(!j.usd && j.spend && { sol: j.spend }), at: j.at, ...(problem && { problem }), ...(j.size && j.leaving && !p && { closed: { size: j.size, ...(j.result !== undefined && { result: j.result }) } }), ...(p && (j.stage === "open" || j.stage === "close") && { position: { long: p.long, size: p.size, entry: p.entry, mark: p.mark, pnl: p.pnl, liq: p.liq, funding: p.funding } }) };
    });
  }
  #load = async () => { const b = await this.#o.store.get(NAME); return b ? decode<Job[]>(b) : []; };
  async #save(j: Job) {
    const i = this.#jobs.findIndex((x) => x.index === j.index);
    i < 0 ? this.#jobs.push(j) : (this.#jobs[i] = j);
    await this.#o.store.put({ [NAME]: encode(this.#jobs) });
    this.#o.changed();
  }
  async #drop(j: Job) {
    this.#jobs = this.#jobs.filter((x) => x.index !== j.index);
    await this.#o.store.put({ [NAME]: encode(this.#jobs) });
    this.#lines.get(j.index)?.close();
    this.#lines.delete(j.index);
    this.#positions.delete(j.index);
    this.#busy.delete(j.index);
    this.#o.changed();
  }
  /** Another tab may have moved on: the records are read again under the lock. */
  #with = <T>(f: () => Promise<T>) => this.#o.lock(NAME, async () => { this.#jobs = await this.#load(); return f(); });
  #job(index: number) {
    const j = this.#jobs.find((x) => x.index === index);
    if (!j) throw new Error("no-wallet");
    return j;
  }
  #go(j: Job, stage: Stage) {
    j.stage = stage;
    j.since = this.#now();
    j.tries = 0;
    delete j.problem;
    delete j.sent;
  }

  start = (index: number, o: PerpOrder) => this.#with(async () => {
    if (this.has(index)) throw new Error("busy");
    if (!Number.isInteger(o.lev) || o.lev < 1 || o.lev > 10 || o.spend <= 0n || o.shown <= 0n) throw new Error("too-small");
    const { address } = this.#o.wallet(index);
    if ((await this.#o.chain.balance(address)) < o.spend + KEEP) throw new Error("insufficient");
    if (!(await this.#o.gum.gate()).open) throw new Error("retrying");
    await this.#save({ index, address, symbol: o.symbol, long: o.long, lev: o.lev, spend: o.spend, shown: o.shown, stage: "swap", leaving: false, usd: 0n, had: await this.#usdc(address), at: { wallet: 0n, balance: 0n, trading: 0n }, tries: 0, since: this.#now() });
  });
  leave = (index: number) => this.#with(async () => {
    const j = this.#job(index);
    j.leaving = true;
    j.tries = 0;
    delete j.problem;
    await this.#save(j);
    this.#wait.delete(index);
  });
  again = (index: number, shown: bigint) => this.#with(async () => {
    const j = this.#job(index);
    if (j.stage !== "stopped" || j.leaving) throw new Error("busy");
    j.shown = shown;
    this.#go(j, j.at.trading > 0n ? "order" : j.at.balance > 0n ? "in" : "deposit");
    await this.#save(j);
    this.#wait.delete(index);
  });
  /** This device knows nothing about the wallet, for example after the account was opened from its key. GUM is asked about this one wallet only when the user opens it. */
  look = (index: number) => this.#with(async () => {
    if (this.has(index)) return;
    const { address } = this.#o.wallet(index);
    // Only reads: whatever comes after the limit is thrown away.
    const read = async () => {
      const at = { wallet: 0n, ...(await this.#o.gum.balances(address)) };
      if (at.balance + at.trading < 10_000n) return null;
      const line = this.#o.gum.line(accountOf(address)), p = at.trading ? await line.position().finally(() => line.close()) : null;
      return { at, p, had: await this.#usdc(address) };
    };
    let t: ReturnType<typeof setTimeout>;
    const found = await Promise.race([read(), new Promise<never>((_, no) => (t = setTimeout(() => no(new ApiError(0, "HTTP no answer")), LOOK)))]).finally(() => clearTimeout(t));
    if (!found) return;
    const { at, p, had } = found;
    if (p) this.#positions.set(index, p);
    await this.#save({ index, address, symbol: p?.symbol ?? "", long: p?.long ?? true, lev: 0, spend: 0n, shown: 0n, stage: p ? "open" : "stopped", leaving: false, usd: at.balance + at.trading, had, at, tries: 0, since: this.#now(), ...(!p && { problem: "gone" as const }) });
  });

  /** Moves everything one step. True: there is something to do soon. */
  async tick(): Promise<boolean> {
    let soon = false;
    for (const { index } of [...this.#jobs]) {
      if ((this.#wait.get(index) ?? 0) > this.#now()) continue;
      await this.#with(async () => {
        const j = this.#jobs.find((x) => x.index === index);
        if (!j) return;
        let pause = 1500;
        this.#active = index;
        try {
          pause = await this.#step(j);
          if (this.#busy.delete(index)) this.#o.changed();
        } catch (e) {
          const refused = e instanceof ApiError && e.sure;
          j.tries++;
          // Too many requests: nothing happened, and it is not a refusal.
          const crowded = e instanceof ApiError && e.status === 429;
          crowded ? this.#busy.add(index) : this.#busy.delete(index);
          if (crowded) { if (j.problem === "refused") delete j.problem; }
          else if (e instanceof ApiError && e.status === 451) {
            this.#go(j, "stopped");
            j.problem = "country";
          } else if (/insufficient (lamports|funds)|no record of a prior credit|custom program error: 0x1\b/i.test(String((e as Error).message))) j.problem = "no-gas";
          else if ((e as Error).message === "price moved") j.problem = "price-moved";
          else if (refused && j.tries > 3) j.problem = "refused";
          else if (j.tries > 1) j.problem = "network";
          if (j.stage !== "stopped" || j.leaving) pause = Math.min(30_000, 2000 * j.tries);
          await this.#save(j);
        } finally {
          this.#active = undefined;
        }
        this.#wait.set(index, this.#now() + pause);
      });
      soon = true;
    }
    return soon;
  }
  #line(j: Job) {
    let l = this.#lines.get(j.index);
    if (!l) this.#lines.set(j.index, (l = this.#o.gum.line(accountOf(j.address))));
    return l;
  }
  async #usdc(address: string) {
    const [a] = await this.#o.chain.accounts([usdcAccount(address)]);
    return a ? AccountLayout.decode(a.data).amount : 0n;
  }
  async #see(j: Job) {
    const [sum, own] = await Promise.all([this.#o.gum.balances(j.address), this.#usdc(j.address)]);
    j.at = { wallet: own > j.had ? own - j.had : 0n, ...sum };
    return j.at;
  }
  /** A signed Solana transaction may be sent any number of times, it works once. */
  async #solana(j: Job, t: Ready, next: Stage) {
    j.sent = { what: "solana", next, ...t };
    await this.#save(j);
    await this.#o.chain.send(t.raw).catch((e) => { if (/insufficient|0x1\b|simulation failed/i.test(String(e.message))) { delete j.sent; throw e; } });
    return 1200;
  }

  /** What became of the thing we sent. null: it is settled, go on. */
  async #settle(j: Job): Promise<number | null> {
    const s = j.sent!, old = this.#now() - ("at" in s ? s.at : 0) > DEAD;
    if (s.what === "solana") {
      const r = await this.#o.chain.status(s.signature);
      if (r === "ok") return this.#go(j, s.next), null;
      if (r === "failed" || (await this.#o.chain.blockHeight()) > s.last) {
        delete j.sent;
        if (r === "failed" && ++j.tries > 2) j.problem = "price-moved";
        return Math.min(20_000, 1000 * (j.tries + 1));
      }
      await this.#o.chain.send(s.raw).catch(() => {});
      return 1500;
    }
    if (s.what === "move") {
      const at = await this.#see(j);
      if ((s.way === "in" ? at.trading : at.balance) >= s.before + most(s.amount)) return this.#go(j, s.way === "in" ? "order" : "out"), null;
      if (!old) return 2500;
      delete j.sent;
      return null;
    }
    if (s.what === "order") {
      const line = this.#line(j), closing = j.stage === "close", p = await line.position(), o = line.outcome(s.id);
      if (closing ? !p : p) {
        if (p) j.size = p.size;
        p ? this.#positions.set(j.index, p) : this.#positions.delete(j.index);
        return this.#go(j, closing ? "out" : "open"), null;
      }
      if (o === "filled" && !old) return 1000;
      if (o === undefined && !old) return 1500;
      delete j.sent;
      if (closing) return ++j.tries, null;
      this.#go(j, "stopped");
      j.problem = o === "refused" ? "refused" : "price-moved";
      return null;
    }
    if (s.id) {
      const r = await this.#o.gum.withdrawal(s.id);
      if (r === "wait") return 2500;
      if (r === "done") return this.#go(j, "arrive"), null;
      delete j.sent;
      return null;
    }
    const at = await this.#see(j);
    if (at.balance < s.spot) return this.#go(j, "arrive"), null;
    if (!old) return 2500;
    delete j.sent;
    return null;
  }
  async #step(j: Job): Promise<number> {
    if (j.sent) {
      const pause = await this.#settle(j);
      await this.#save(j);
      if (pause !== null) return pause;
    }
    if (j.leaving && BACK[j.stage]) this.#go(j, BACK[j.stage]!);
    const pause = await this.#act(j);
    // After the last step there is nothing to write down.
    if (this.has(j.index)) await this.#save(j);
    return pause;
  }
  async #act(j: Job): Promise<number> {
    const { chain, gum } = this.#o, w = this.#o.wallet(j.index), account = accountOf(j.address);
    const fail = (p: PerpProblem) => {
      this.#go(j, "stopped");
      j.problem = p;
      // The margin is lost or partly lost: from here only what is left counts.
      if (p === "gone") (j.usd = j.at.wallet + j.at.balance + j.at.trading), (j.spend = 0n);
      return 2000;
    };
    switch (j.stage) {
      case "swap": {
        // The transaction could have landed while nobody was looking.
        const have = await this.#usdc(j.address);
        if (have > j.had) return this.#go(j, "deposit"), 0;
        const sol = await this.#market("SOL");
        return this.#solana(j, await this.#tx.swap(chain, key(w), { buy: "USDC", amount: j.spend, least: (j.spend * BigInt(Math.round(sol.bestBid * 1e6)) * 98n) / (100n * 1_000_000_000n) }), "deposit");
      }
      case "deposit": {
        const have = (await this.#usdc(j.address)) - j.had;
        if (have <= 0n) return this.#late(j, 60_000), 1500;
        const to = await gum.depositAddress(j.address);
        j.usd = have;
        j.at = { ...j.at, wallet: have };
        return this.#solana(j, await this.#tx.deposit(chain, key(w), to, have), "credit");
      }
      case "credit": {
        const at = await this.#see(j);
        if (at.balance >= most(j.usd)) return this.#go(j, j.leaving ? "home" : "in"), 0;
        return this.#late(j, 120_000), 2500;
      }
      case "in": {
        const at = await this.#see(j);
        if (at.balance < 10_000n) return at.trading ? (this.#go(j, "order"), 0) : fail("gone");
        if ((await gum.account(j.address)) !== account) throw new Error("another account");
        await this.#move(j, "in", at.balance, at.trading);
        return 800;
      }
      case "order": {
        const line = this.#line(j), p = await line.position();
        if (p) return (j.size = p.size), this.#positions.set(j.index, p), this.#go(j, "open"), 0;
        const { trading } = await this.#see(j), m = await this.#market(j.symbol), q = await line.quote(j.symbol), price = units(String(j.long ? q.ask : q.bid), 6);
        // Not worse than 2% from what the user saw, and not worse than 1% from now.
        const limit = j.long ? lower((price * 101n) / 100n, (j.shown * 102n) / 100n) : (() => { const a = (price * 99n) / 100n, b = (j.shown * 98n) / 100n; return a > b ? a : b; })();
        if (j.long ? limit < price : limit > price) return fail("price-moved");
        const lots = lotsFor(lotsOf(m), trading * BigInt(j.lev), price);
        if (lots <= 0n || !j.lev) return fail("refused");
        j.paid = trading;
        await this.#order(j, m, { buys: j.long, lots, limit, onlyReduce: false });
        return 500;
      }
      case "open": {
        const p = await this.#line(j).position(), missed = p ? 0 : (this.#misses.get(j.index) ?? 0) + 1;
        this.#misses.set(j.index, missed);
        if (p) {
          this.#positions.set(j.index, p);
          Object.assign(j, { symbol: p.symbol, long: p.long, size: p.size });
          delete j.problem;
          return 2000;
        }
        if (missed < 2) return 1500;
        // Closed on gum.ag or taken over.
        this.#positions.delete(j.index);
        await this.#see(j);
        return fail("gone");
      }
      case "stopped": return await this.#see(j), 15_000;
      case "close": {
        const line = this.#line(j), p = await line.position();
        if (!p) {
          // Nothing was ever in the trading account: the money is one step back.
          const at = await this.#see(j);
          return this.#go(j, at.trading >= 10_000n ? "out" : at.balance >= 10_000n ? "home" : "sell"), 0;
        }
        this.#positions.set(j.index, p);
        const m = await this.#market(p.symbol), q = await line.quote(p.symbol), off = BigInt(Math.min(4, 1 + j.tries)), price = units(String(p.long ? q.bid : q.ask), 6);
        await this.#order(j, m, { buys: !p.long, lots: units(p.size, m.baseDecimals) / BigInt(m.baseLotSize), limit: (price * (p.long ? 100n - off : 100n + off)) / 100n, onlyReduce: true });
        return 500;
      }
      case "out": {
        const at = await this.#see(j);
        // The sum can be a few seconds old: whatever turns up after the first transfer goes with the next one.
        if (at.trading < 10_000n) return this.#go(j, "home"), 0;
        if (j.size && j.paid !== undefined) j.result = at.trading + at.balance - j.paid;
        // Refused twice: a cent stays behind, it may be held by a fee that is not settled yet.
        await this.#move(j, "out", at.trading - (j.tries > 1 ? 10_000n : 0n), at.balance);
        return 800;
      }
      case "home": {
        const at = await this.#see(j);
        // The fee would eat all of it.
        if (at.balance <= WITHDRAWAL + 10_000n) return this.#go(j, "sell"), 0;
        const text = usd(at.balance), q = await gum.withdrawQuote(j.address, text), message = b64(q.message);
        checkWithdraw(message, { owner: j.address, to: j.address, amount: at.balance });
        j.usd = at.balance - WITHDRAWAL;
        const sent: Sent = (j.sent = { what: "home", at: this.#now(), spot: at.balance });
        await this.#save(j);
        try {
          sent.id = await gum.withdraw(q.transaction, base58.encode(sign(message, w)));
        } catch (e) {
          if (e instanceof ApiError && e.sure) delete j.sent;
          throw e;
        }
        return 2500;
      }
      case "arrive": {
        const at = await this.#see(j);
        if (at.wallet > 0n || (at.balance < 10_000n && at.trading < 10_000n && this.#now() - j.since > DEAD)) return this.#go(j, "sell"), 0;
        return this.#late(j, 180_000), 2500;
      }
      case "sell": {
        const have = (await this.#usdc(j.address)) - j.had;
        if (have < 50_000n) {
          // Nothing worth a withdrawal may stay with GUM. If it does not answer, the wallet still goes back: its records are found again by look().
          const at = await this.#see(j).catch((e) => { if (j.tries < 3) throw e; });
          return this.#go(j, at && at.trading > WITHDRAWAL + 50_000n ? "out" : at && at.balance > WITHDRAWAL + 50_000n ? "home" : "back"), 0;
        }
        j.usd = have;
        const sol = await this.#market("SOL");
        return this.#solana(j, await this.#tx.swap(chain, key(w), { buy: "SOL", amount: have, least: (have * 1_000_000_000n * 98n) / (100n * BigInt(Math.round(sol.bestAsk * 1e6))) }), "back");
      }
      case "back":
        await this.#o.sendBack(j.index).catch((e) => { if (e.message !== "busy") throw e; });
        await this.#drop(j);
        return 0;
    }
  }
  #late(j: Job, ms: number) {
    if (this.#now() - j.since > ms) j.problem = "slow";
  }
  async #market(symbol: string) {
    const m = (await this.#o.gum.markets()).find((x) => x.symbol === symbol);
    if (!m) throw new ApiError(503, "no such market");
    return m;
  }
  async #move(j: Job, way: "in" | "out", amount: bigint, before: bigint) {
    const w = this.#o.wallet(j.index), account = accountOf(j.address), tx = b64(await this.#o.gum.build(way, j.address, account, amount)), c = checkMove(tx, { kind: way, amount, owner: j.address, account });
    j.sent = { what: "move", way, at: this.#now(), before, amount };
    await this.#save(j);
    try {
      await this.#o.gum.send(way, j.address, to64(c.signed(sign(c.message, w))));
    } catch (e) {
      // Refused: it did not happen. No answer: the balance will tell.
      if (!(e instanceof ApiError) || !e.sure) return;
      delete j.sent;
      throw e;
    }
  }
  async #order(j: Job, market: PerpMarket, o: { buys: boolean; lots: bigint; limit: bigint; onlyReduce: boolean }) {
    const line = this.#line(j), m = lotsOf(market), w = this.#o.wallet(j.index), blockhash = await line.blockhash(), id = BigInt(this.#now()) * 1000n + BigInt(crypto.getRandomValues(new Uint16Array(1))[0]! % 1000), priceLots = toPriceLots(m, o.limit);
    const signature = base58.encode(sign(orderMessage(j.address, blockhash, { symbol: m.symbol, buys: o.buys, lots: o.lots, priceLots, onlyReduce: o.onlyReduce, id }), w));
    j.sent = { what: "order", at: this.#now(), id: String(id) };
    await this.#save(j);
    try {
      await line.place(j.address, { subaccountId: 0, symbol: m.symbol, side: o.buys ? "Bid" : "Ask", orderType: "market", price: Number(usd(fromPriceLots(m, priceLots))), quantity: Number(coins(m, o.lots)), reduceOnly: o.onlyReduce, timeInForce: "ImmediateOrCancel", clientOrderId: String(id), tradingAccount: accountOf(j.address), recentBlockhash: blockhash, signature }, String(id));
    } catch (e) {
      if (!(e instanceof ApiError) || !e.sure) return;
      delete j.sent;
      if (o.onlyReduce) throw e;
      this.#go(j, "stopped");
      j.problem = "refused";
    }
  }
}
