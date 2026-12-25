import { decode, encode, type Feed, type Quotes, type SeenEvent } from "../../packages/account/src/index.ts";
import { estimateOut, minOut, type Rung } from "../../packages/swap/src/quote.ts";

/** Index of the pool data. The files are the same for everyone, a request says only "give me chunk number N". */
export interface FeedIndex {
  v: 1;
  program: string;
  pool: string;
  genesis: string;
  /** events in total */
  count: number;
  /** events per chunk. A full chunk never changes again. */
  size: number;
  rootSeq: string;
  root: string;
  /** coins added to the pool, from number 256: mint, decimals, 1 for Token-2022. Absent while there are none. */
  coins?: [string, number, 0 | 1][];
}
export const chunkName = (n: number) => `${String(n).padStart(6, "0")}.json`;
export const encodeChunk = (e: SeenEvent[]) => encode(e);
export const decodeChunk = (b: Uint8Array) => decode<SeenEvent[]>(b);

async function get(url: string, cache: RequestCache): Promise<Uint8Array> {
  const r = await fetch(url, { cache, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`pool data: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
/** Downloads whole chunks and gives them to the account. The account decides by itself what is its own. */
export class HttpFeed implements Feed {
  readonly #base: string;
  constructor(base: string) {
    this.#base = base.replace(/\/$/, "");
  }
  index = async () => JSON.parse(new TextDecoder().decode(await get(`${this.#base}/index.json`, "no-store"))) as FeedIndex;
  /** Another file next to the pool data, also the same for everyone. */
  file = async (name: string) => JSON.parse(new TextDecoder().decode(await get(`${this.#base}/${name}.json`, "no-store")));
  async events(from: number): Promise<SeenEvent[]> {
    const { count, size } = await this.index(), out: SeenEvent[] = [];
    for (let n = Math.floor(from / size); n * size < count; n++) {
      const full = (n + 1) * size <= count;
      const list = decodeChunk(await get(`${this.#base}/${chunkName(n)}`, full ? "default" : "no-store"));
      if (list.length < Math.min(size, count - n * size)) throw new Error("pool data: the chunk is shorter than the index says");
      out.push(...list.slice(Math.max(0, from - n * size)));
    }
    return out;
  }
}
/** We take the rate as a set of standard amounts: the service does not learn the amount of the user. */
export class HttpQuotes implements Quotes {
  readonly #url: string;
  readonly #slippageBps: number;
  constructor(base: string, slippageBps = 100) {
    this.#url = base.replace(/\/$/, "") + "/rates.json";
    this.#slippageBps = slippageBps;
  }
  rates = async () => decode<Rung[]>(await get(this.#url, "no-store"));
  async minOut(amountIn: bigint) {
    return minOut(estimateOut(await this.rates(), amountIn), this.#slippageBps, 0n);
  }
}
