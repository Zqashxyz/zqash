// Names and prices of the coins in the pool, one file for everyone: a site that asked for one price would tell who holds that coin.
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { FIRST_WIDE, cleanLabel, coinLabel, view, type CoinInfo } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { writeAtomic } from "./config.ts";
import { errorText, log } from "./log.ts";

/** Dollars for a SOL: a target of a dark order is in SOL. */
const SOL_MINT = "So11111111111111111111111111111111111111112";
const METAPLEX = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"), PRICES = "https://lite-api.jup.ag/price/v3";
/** Coins on SPL Token keep their name in a separate account. */
export function metaplexLabel(d: Uint8Array): { name: string; symbol: string } | null {
  try {
    let at = 65;
    const text = () => {
      const n = view(d).getUint32(at, true), s = new TextDecoder().decode(d.subarray(at + 4, at + 4 + n));
      at += 4 + n;
      return cleanLabel(s.replaceAll("\0", ""));
    };
    return { name: text(), symbol: text() };
  } catch {
    return null;
  }
}
/** coins.json: by number, the same for everyone. usd: per whole coin, absent when nobody knows. */
export type CoinFile = Record<number, { name: string; symbol: string; usd?: number }>;
export interface CoinDeskOptions {
  dir: string;
  chain: RpcChain;
  coins: () => CoinInfo[];
  prices?: string;
  fetch?: typeof fetch;
}
export class CoinDesk {
  readonly #o: CoinDeskOptions;
  #labels = new Map<string, { name: string; symbol: string }>();
  #usd = new Map<string, number>();
  #at = 0;
  constructor(o: CoinDeskOptions) {
    this.#o = o;
  }
  /** At most once a minute, and at once when there is a new coin. A price that is not known is absent, not zero. */
  async step() {
    const list = this.#o.coins().map((c) => ({ ...c, id: base58.encode(c.mint) })), fresh = list.filter((c) => !this.#labels.has(c.id));
    if (!list.length || (!fresh.length && Date.now() - this.#at < 60_000)) return;
    this.#at = Date.now();
    for (let i = 0; i < fresh.length; i += 50) {
      const part = fresh.slice(i, i + 50), a = await this.#o.chain.accounts(part.map((c) => (c.t22 ? new PublicKey(c.mint) : PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX.toBytes(), c.mint], METAPLEX)[0])));
      part.forEach((c, n) => this.#labels.set(c.id, (a[n] && (c.t22 ? coinLabel(a[n].data) : metaplexLabel(a[n].data))) || { name: "", symbol: "" }));
    }
    for (let i = 0; i < list.length; i += 49) {
      const ids = [SOL_MINT, ...list.slice(i, i + 49).map((c) => c.id)];
      try {
        const r = await (this.#o.fetch ?? fetch)(`${this.#o.prices ?? PRICES}?ids=${ids.join()}`, { signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = (await r.json()) as Record<string, { usdPrice?: number } | null>;
        for (const id of ids) {
          const usd = j[id]?.usdPrice;
          typeof usd === "number" && usd > 0 && Number.isFinite(usd) ? this.#usd.set(id, usd) : this.#usd.delete(id);
        }
      } catch (e) {
        // An old price is worse than none.
        ids.forEach((id) => this.#usd.delete(id));
        log("coins", "no prices", { error: errorText(e) });
      }
    }
    const file: CoinFile = Object.fromEntries([[1, { name: "Solana", symbol: "SOL", ...(this.#usd.has(SOL_MINT) && { usd: this.#usd.get(SOL_MINT)! }) }], ...list.map((c, n) => [n + FIRST_WIDE, { ...this.#labels.get(c.id)!, ...(this.#usd.has(c.id) && { usd: this.#usd.get(c.id)! }) }])] as [number, CoinFile[number]][]);
    writeAtomic(join(this.#o.dir, "coins.json"), JSON.stringify(file));
  }
}
