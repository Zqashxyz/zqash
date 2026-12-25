// Indexer: pool events in immutable chunks, the same for everyone. Nothing but blockchain data is here.
// The folder can be erased: everything is rebuilt byte for byte the same.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { base58 } from "@scure/base";
import { digestBytes, type SeenEvent } from "../../packages/account/src/index.ts";
import { chunkName, decodeChunk, encodeChunk, type FeedIndex, type PoolFile, type RpcChain } from "../client/index.ts";
import { writeAtomic } from "./config.ts";
import { PoolState, readTx, type RpcTx } from "./events.ts";
import { fault, log } from "./log.ts";

export interface IndexerOptions {
  dir: string;
  pool: PoolFile;
  chain: RpcChain;
  size?: number;
  /** finalized: what was published is never rolled back. */
  commitment?: "finalized" | "confirmed";
}
export class Indexer {
  readonly #o: Required<IndexerOptions>;
  #state: PoolState;
  #events: SeenEvent[] = [];
  #seen = new Set<string>();
  #loaded = false;
  constructor(o: IndexerOptions) {
    this.#o = { size: 256, commitment: "finalized", ...o };
    this.#state = new PoolState(o.pool.program);
  }
  get coins() {
    return this.#state.coins;
  }
  get count() {
    return this.#events.length;
  }
  /** index.json is written last: what it says is what is accepted. */
  #load() {
    const { dir, pool, size } = this.#o, path = join(dir, "index.json");
    this.#state = new PoolState(this.#o.pool.program);
    this.#events = [];
    this.#seen = new Set();
    if (existsSync(path)) {
      const i = JSON.parse(readFileSync(path, "utf8")) as FeedIndex;
      if (i.pool !== pool.pool || i.genesis !== pool.genesis || i.size !== size) throw new Error("the folder has data of another pool: use an empty one");
      for (const [mint, decimals, t22] of i.coins ?? []) this.#state.addCoin({ mint: base58.decode(mint), decimals, t22: t22 === 1 });
      for (let n = 0; n * size < i.count; n++) this.#events.push(...decodeChunk(readFileSync(join(dir, chunkName(n)))).slice(0, i.count - n * size));
      if (this.#events.length !== i.count) throw new Error("the data is damaged: erase the folder, it is rebuilt from the network");
      for (const e of this.#events) {
        this.#state.apply(e.event);
        this.#seen.add(e.signature);
      }
    }
    this.#loaded = true;
  }
  #publish(from: number) {
    const { dir, size, pool } = this.#o;
    for (let n = Math.floor(from / size); n * size < this.#events.length; n++) writeAtomic(join(dir, chunkName(n)), encodeChunk(this.#events.slice(n * size, (n + 1) * size)));
    fault("indexer:chunk-written");
    const i: FeedIndex = { v: 1, program: pool.program, pool: pool.pool, genesis: pool.genesis, count: this.#events.length, size, rootSeq: String(this.#state.rootSeq), root: base58.encode(digestBytes(this.#state.tree.root)), ...(this.#state.coins.length && { coins: this.#state.coins.map((c): [string, number, 0 | 1] => [base58.encode(c.mint), c.decimals, c.t22 ? 1 : 0]) }) };
    writeAtomic(join(dir, "index.json"), JSON.stringify(i));
  }
  /** Pool signatures newer than the last accepted one, from old to new. */
  async #signatures(): Promise<string[]> {
    const until = this.#events.at(-1)?.signature, out: string[] = [];
    for (let before: string | undefined; ; ) {
      const page = await this.#o.chain.rpc.call<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [
        this.#o.pool.pool, { limit: 1000, commitment: this.#o.commitment, ...(until && { until }), ...(before && { before }) },
      ]);
      // We do not read failed ones: they have no events, and anyone can send them.
      out.push(...page.filter((x) => !x.err && !this.#seen.has(x.signature)).map((x) => x.signature));
      if (page.length < 1000) return out.reverse();
      before = page.at(-1)!.signature;
    }
  }
  /** One pass. Returns how many events were added. */
  async step(): Promise<number> {
    if (!this.#loaded) {
      this.#load();
      writeAtomic(join(this.#o.dir, "pool.json"), JSON.stringify(this.#o.pool, null, 2) + "\n");
      if (!existsSync(join(this.#o.dir, "index.json"))) this.#publish(0);
    }
    const { program, pool } = this.#o.pool, start = this.count;
    let saved = this.count;
    try {
      let n = 0;
      for (const s of await this.#signatures()) {
        const tx = await this.#o.chain.rpc.call<RpcTx | null>("getTransaction", [s, { encoding: "json", commitment: this.#o.commitment, maxSupportedTransactionVersion: 1 }]);
        if (!tx) throw new Error("the node does not return the transaction yet");
        this.#events.push(...readTx(tx, program, pool, this.#state));
        this.#seen.add(s);
        if (++n % 50 === 0 && this.count > saved) {
          this.#publish(saved);
          saved = this.count;
        }
      }
      if (this.count > saved) this.#publish(saved);
    } catch (e) {
      // What was not accepted is dropped, next time we start from the saved state.
      this.#loaded = false;
      throw e;
    }
    if (this.count > start) log("indexer", "new events", { count: this.count, rootSeq: String(this.#state.rootSeq) });
    return this.count - start;
  }
}
