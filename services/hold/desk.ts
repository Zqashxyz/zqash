// Checks proofs of holding. Keeps both roots of the pool after every event and takes nothing about the pool from whoever proves.
// It never learns the notes, their spent marks or the exact amount.
import { existsSync, readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { FIRST_WIDE, PoolMirror, TICKET_DAYS, bagAddress, bagVault, digestBytes, hex, holdPublics, readHold, view, type PoolConfig, type SeenEvent } from "../../packages/account/src/index.ts";
import { loadHold } from "../../crates/hold-wasm/js/hold.mjs";
import type { FeedIndex, RpcChain } from "../client/index.ts";
import { cached } from "../admin/pool-view.ts";
import { HttpError } from "../tiers/http.ts";

export const FLAG = "supply";
/** The body of a request with a proof. */
export const HOLD_BODY = 400_000;
/** A state of the pool counts as the present one for this long after the next event: the proof has to be made and to travel. */
const FRESH = 120;
/** Tickets of a period go only to notes hidden before it began: one bag moved from the wallet into an account, or from account to account, does not collect them again. */
export const periodStart = (epoch: number) => epoch * TICKET_DAYS * 86_400;
export type Verifier = Awaited<ReturnType<typeof loadHold>>;
/** In a release the file lies next to the service, in the sources next to its wrapper. */
export const loadVerifier = () => {
  const near = new URL("./zqash_hold.wasm", import.meta.url);
  return loadHold(readFileSync(process.env.ZQASH_HOLD_WASM ?? (existsSync(near) ? near : new URL("../../crates/hold-wasm/js/zqash_hold.wasm", import.meta.url))));
};

export interface PoolFeed {
  index(): Promise<Pick<FeedIndex, "count" | "rootSeq" | "coins">>;
  events(from: number): Promise<SeenEvent[]>;
}
export interface Held {
  at: number;
  count: number;
  least: bigint;
  /** hex */
  tags: string[];
}
export class HoldDesk {
  readonly #feed: PoolFeed;
  readonly #load: () => Promise<Verifier>;
  #verifier: Promise<Verifier> | null = null;
  #mirror = new PoolMirror();
  #coins: FeedIndex["coins"];
  #busy: Promise<void> | null = null;
  #at = 0;
  /** The code of the verifier is loaded with the first proof: a trouble with it must not stop the rest of the service. */
  constructor(feed: PoolFeed, load: () => Promise<Verifier> = loadVerifier) {
    this.#feed = feed;
    this.#load = load;
  }
  /** Reads what is new. Many requests at once make one reading. */
  sync(force = false): Promise<void> {
    if (!force && Date.now() - this.#at < 1500) return Promise.resolve();
    return (this.#busy ??= (async () => {
      try {
        const i = await this.#feed.index();
        this.#coins = i.coins;
        if (i.count > this.#mirror.count) this.#mirror.apply(await this.#feed.events(this.#mirror.count));
        this.#at = Date.now();
      } catch (e) {
        // Half of the events may be in: from the beginning next time.
        this.#mirror = new PoolMirror();
        this.#at = 0;
        throw e;
      } finally {
        this.#busy = null;
      }
    })());
  }
  /** The number of pool events when the tree had this rootSeq. null: the pool data is not there yet. */
  async countAt(rootSeq: bigint): Promise<number | null> {
    await this.sync(true);
    const n = this.#mirror.points.findIndex((p) => p.rootSeq === rootSeq);
    return n < 0 ? null : n;
  }
  /** The number of the token in the pool. null: nobody has hidden it yet. */
  asset(ca: string): number | null {
    const n = this.#coins?.findIndex((c) => c[0] === ca) ?? -1;
    return n < 0 ? null : FIRST_WIDE + n;
  }
  /** now: the notes must be unspent at this moment, seconds. by: and hidden not later than this. Without `now` the caller looks at `at` and `count` itself. */
  async check(x: unknown, o: { ca: string; purpose: number; period: number; context: Uint8Array; now?: number; by?: number }): Promise<Held> {
    const h = readHold(x);
    if (!h) throw new HttpError(400, "format");
    await this.sync();
    if (h.count > this.#mirror.count) await this.sync(true);
    const points = this.#mirror.points, asset = this.asset(o.ca), a = points[h.at], b = points[h.count], next = points[h.count + 1];
    // The browser may know an event before we do.
    if (asset === null || !a || !b) throw new HttpError(409, "retry");
    if (o.now !== undefined && next && next.time + FRESH < o.now) throw new HttpError(409, "retry");

    if (o.by !== undefined && a.time > o.by) throw new HttpError(400, "too early");
    const verifier = await (this.#verifier ??= this.#load().catch((e) => ((this.#verifier = null), Promise.reject(e))));
    if (!verifier.verify({ publics: holdPublics({ root: a.root, spent: b.spent, asset, purpose: o.purpose, period: o.period, least: h.least, tags: h.tags, context: o.context }), proof: h.proof })) throw new HttpError(400, "proof");
    return { at: h.at, count: h.count, least: h.least, tags: h.tags.map((t) => hex(digestBytes(t))) };
  }
}

export interface Supply {
  /** in the vault of the pool */
  hidden: string;
  supply: string;
  decimals: number;
  vault: string;
}
/** How much of the token is hidden, straight from the chain: the balance of the vault and the supply of the mint. */
export const supplyReader = (chain: RpcChain, pool: PoolConfig) => {
  const by = new Map<string, () => Promise<Supply>>();
  return (ca: string) => {
    let f = by.get(ca);
    if (!f) by.set(ca, (f = cached(20_000, async () => {
      const mint = new PublicKey(ca), vault = bagVault(pool, bagAddress(pool, mint)), [v, m] = await chain.accounts([vault, mint]);
      if (!m) throw new Error("no mint");
      return { hidden: String(v && v.data.length >= 72 ? view(v.data).getBigUint64(64, true) : 0n), supply: String(view(m.data).getBigUint64(36, true)), decimals: m.data[44]!, vault: vault.toBase58() };
    })));
    return f();
  };
};
