// Keeper of dark orders. Like the filler it has no state of its own that matters: open orders are in the pool data, and only the network says what is sold.
// The program checks the target, so the worst this service can do is to sell late or not at all.
// The price of a coin is asked once for all its orders, a quote only when the target is near: a thousand small orders of one coin cost as much as one.
import { ComputeBudgetProgram, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { SOL, closeLimitIx, coinProgram, hex, limitAddress, poolRoom, readLimit, settlePartIx, takePartIx, targetsMatch, vaultAddress, view, type CoinInfo, type LimitTerms, type SeenEvent } from "../../packages/account/src/index.ts";
import { SwapError } from "../../packages/swap/src/index.ts";
import { poolConfig, type PoolFile, type RpcChain } from "../client/index.ts";
import { errorText, fault, log, unix } from "./log.ts";
import type { OrdersDb } from "./orders-db.ts";
import { deliver, legacyTx, v1Tx } from "./tx.ts";
import type { CoinMarket } from "./market.ts";

interface Watched {
  nf1: Uint8Array;
  coin: CoinInfo;
  mint: string;
  terms: LimitTerms;
  sold: boolean[];
  /** the last attempts failed: wait longer */
  failed: number;
  notBefore: number;
  askedAt: number;
  reason?: string;
}
export interface KeeperOptions {
  chain: RpcChain;
  key: Keypair;
  pool: PoolFile;
  feed: { events(from: number): Promise<SeenEvent[]> };
  db: OrdersDb;
  market: CoinMarket;
  /** nf1 of the open orders whose targets are known: one list for everyone, so nobody asks about an order of their own */
  publish(list: string[]): void;
  /** gas fee, lamports: taken from the proceeds above the target */
  keep: bigint;
  parallel?: number;
  /** quotes a minute, for all orders together */
  quotes?: number;
  priceMs?: number;
}
/** We ask for a quote from this share of the target: the price is an average, the quote is exact. */
const NEAR = 0.97;
/** Jupiter and the programs of a route are several megabytes of code. */
const LOADED = 64 * 1024 * 1024;
export class Keeper {
  readonly #o: Required<KeeperOptions>;
  #cursor = 0;
  #open = new Map<string, Watched>();
  #running = new Map<string, Promise<void>>();
  #prices = new Map<string, number>();
  #pricedAt = 0;
  #pausedUntil = 0;
  #asked: number[] = [];
  #published = "-";
  constructor(o: KeeperOptions) {
    this.#o = { parallel: 4, quotes: 40, priceMs: 8000, ...o };
  }
  get open() {
    return this.#open.size;
  }
  idle = () => Promise.all(this.#running.values());

  async step() {
    const down = await this.#read().then(() => null, (e: unknown) => e), now = unix(), { db, parallel } = this.#o;
    db.purge(now);
    const known = new Map([...this.#open].map(([k]) => [k, db.get(k)]));
    this.#publish([...this.#open].filter(([k]) => known.get(k)?.targets).map(([k]) => k));
    // Returns go ahead of sales and do not depend on Jupiter: a cancel must not wait for anything.
    const ends = [...this.#open].filter(([k, o]) => known.get(k)?.secret || now > Number(o.terms.deadline) + 3);
    for (const [k, o] of ends) this.#start(k, o, () => this.#close(k, o, known.get(k)?.secret ?? undefined), parallel * 2);
    const busy = new Set(ends.map(([k]) => k)), wait = [...this.#open].filter(([k, o]) => !busy.has(k) && known.get(k)?.targets && now <= Number(o.terms.deadline) - 20);
    if (wait.length && now >= this.#pausedUntil) {
      if (Date.now() - this.#pricedAt >= this.#o.priceMs) {
        this.#pricedAt = Date.now();
        // No prices: what is known gets old, so orders are asked about one by one, slowly.
        this.#prices = await this.#o.market.prices([...new Set(wait.map(([, o]) => o.mint))]).catch((e) => (this.#limited(e), log("keeper", "no prices", { error: errorText(e) }), new Map()));
      }
      // Whoever was asked about longest ago goes ahead: nobody can push the rest out.
      for (const [k, o] of wait.sort(([, a], [, b]) => a.askedAt - b.askedAt)) {
        if (this.#running.size >= parallel) break;
        if (this.#running.has(k) || o.notBefore > now) continue;
        const targets = known.get(k)!.targets!, part = this.#ripe(o, targets.map((t) => t.minOut));
        if (part === null || !this.#allowed()) continue;
        o.askedAt = Date.now();
        this.#start(k, o, () => this.#sell(k, o, part), parallel);
      }
    }
    if (down) throw down;
  }
  /** Which part is worth a quote now. The cheapest target goes ahead. */
  #ripe(o: Watched, minOuts: bigint[]): number | null {
    const price = this.#prices.get(o.mint), left = o.terms.parts.map((p, i) => ({ i, out: minOuts[i] ?? 0n, each: Number(minOuts[i] ?? 0n) / Number(p.amount) })).filter((x) => !o.sold[x.i]).sort((a, b) => a.each - b.each);
    const x = left[0];
    if (!x) return null;
    // A coin nobody knows the price of: a quote now and then.
    if (price === undefined) return Date.now() - o.askedAt > 60_000 ? x.i : null;
    return price >= x.each * NEAR ? x.i : null;
  }
  #allowed() {
    const now = Date.now();
    this.#asked = this.#asked.filter((t) => now - t < 60_000);
    return this.#asked.length < this.#o.quotes && !!this.#asked.push(now);
  }
  #limited(e: unknown) {
    if (e instanceof SwapError && e.kind === "limited") this.#pausedUntil = unix() + Math.max(5, e.wait);
  }
  #start(k: string, o: Watched, f: () => Promise<void>, max: number) {
    if (this.#running.has(k) || this.#running.size >= max) return;
    const p = f().then(() => { o.failed = 0; }).catch((e) => {
      this.#limited(e);
      // A price that is not there yet is the usual state of an order, not a failure.
      if (e instanceof SwapError && e.kind === "price") return void (o.notBefore = unix() + 10);
      o.notBefore = unix() + Math.min(600, 5 * 2 ** Math.min(7, o.failed++));
      const error = errorText(e);
      if (error !== o.reason) log("keeper", "order waits, retrying", { reason: e instanceof SwapError ? e.kind : "error", error });
      o.reason = error;
    }).finally(() => this.#running.delete(k));
    this.#running.set(k, p);
  }
  #publish(list: string[]) {
    const text = list.sort().join();
    if (text === this.#published) return;
    this.#o.publish(list);
    this.#published = text;
  }
  async #read() {
    const list = await this.#o.feed.events(this.#cursor);
    for (const { event: e } of list) {
      if (e.type === "transact" && e.limit && e.coin) this.#open.set(hex(e.nf1), { nf1: e.nf1, coin: e.coin, mint: base58.encode(e.coin.mint), terms: e.limit, sold: e.limit.parts.map(() => false), failed: 0, notBefore: 0, askedAt: 0 });
      if (e.type === "sold") {
        const o = this.#open.get(hex(e.nf1));
        if (o) o.sold[e.part] = true;
        if (o?.sold.every(Boolean)) this.#end(hex(e.nf1));
      }
      if (e.type === "closed") this.#end(hex(e.nf1));
    }
    this.#cursor += list.length;
  }
  #end(k: string) {
    this.#open.delete(k);
    this.#o.db.drop(k);
  }
  async #close(k: string, o: Watched, secret?: Uint8Array) {
    const { chain, key, pool: file } = this.#o, pool = poolConfig(file), [a] = await chain.accounts([limitAddress(pool, o.nf1)[0]]), order = readLimit(a, pool);
    // Closed already, the event has just not arrived yet.
    if (!order) return void (o.notBefore = unix() + 5);
    const ix = closeLimitIx(pool, { nf1: o.nf1, mint: new PublicKey(o.coin.mint), rentPayer: order.rentPayer, ...(secret && { secret }) });
    const tx = legacyTx(await chain.blockhash(), [key], [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix]);
    fault("keeper:close-signed");
    const s = await deliver(chain, tx);
    fault("keeper:closed");
    log("keeper", secret ? "order cancelled by its owner" : "order ran out, the coins are back", { result: s, signature: tx.signature });
    if (s !== "ok") throw new Error("the return did not go through");
  }
  async #sell(k: string, o: Watched, part: number) {
    const { chain, key, pool: file, db, market, keep } = this.#o, pool = poolConfig(file), me = key.publicKey, [a, p] = await chain.accounts([limitAddress(pool, o.nf1)[0], pool.pool]), order = readLimit(a, pool), targets = db.get(k)?.targets;
    if (!order || !targets || !order.parts[part]?.amount) return void (o.notBefore = unix() + 5);
    if (!targetsMatch(o.terms, targets)) return db.drop(k);
    const amount = order.parts[part].amount, target = targets[part]!, mint = new PublicKey(o.coin.mint), program = coinProgram(o.coin.t22), hands = getAssociatedTokenAddressSync(mint, me, true, program);
    // The pool is full: the program would refuse, a try costs a quote.
    if (poolRoom(p!.data) < target.minOut) {
      o.notBefore = unix() + 30;
      if (o.reason !== "room") log("keeper", "no room in the pool for the proceeds of an order: it waits, raise the limit");
      o.reason = "room";
      return;
    }
    if ((await chain.balance(me.toBase58())) < market.needs) throw new Error("the filler is low on SOL: top it up");
    const bh = await chain.blockhash(), base = { nf1: o.nf1, coin: o.coin, filler: me, rentPayer: order.rentPayer };
    const tx = await market.build({
      mint, amount, minOut: target.minOut, filler: me, keep,
      account: createAssociatedTokenAccountIdempotentInstruction(me, hands, me, mint, program), take: takePartIx(pool, { ...base, fillerToken: hands, part }), settle: (pay) => settlePartIx(pool, { ...base, target, pay }),
      sign: (ixs, units, micro) => {
        try {
          return v1Tx(bh, key, ixs, units, micro, LOADED);
        } catch (e) {
          throw new SwapError("too-big", errorText(e));
        }
      },
    });
    // The owner could have cancelled while we asked for the route.
    if (db.get(k)?.secret) return;
    fault("keeper:signed");
    await chain.send(tx.raw);
    fault("keeper:sent");
    const s = await deliver(chain, tx);
    fault("keeper:landed");
    log("keeper", s === "ok" ? "a part of an order is sold" : "the sale did not go through", { result: s, signature: tx.signature });
    if (s !== "ok") throw new Error("the sale did not go through");
    o.sold[part] = true;
    delete o.reason;
    if (![...this.#open].some(([, x]) => x.mint === o.mint && x.sold.some((y) => !y))) await this.#tidy(hands, program).catch(() => {});
  }
  /** The rent of our empty token account comes back when nobody sells this coin any more. */
  async #tidy(hands: PublicKey, program: PublicKey) {
    const { chain, key } = this.#o, [a] = await chain.accounts([hands]);
    if (!a || (a.owner !== TOKEN_2022_PROGRAM_ID.toBase58() && !program.toBase58().startsWith("Tokenkeg")) || view(a.data).getBigUint64(64, true)) return;
    await deliver(chain, legacyTx(await chain.blockhash(), [key], [createCloseAccountInstruction(hands, key.publicKey, key.publicKey, [], program)]));
  }
}
/** SOL vault of the pool, for the logs of the operator. */
export const solVault = (file: PoolFile) => vaultAddress(poolConfig(file), SOL).toBase58();
