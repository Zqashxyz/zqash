// How much of the token the main wallet holds and what it is worth in dollars. We ask only about the main wallet: it is known anyway.
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { unbase64, view } from "../../packages/account/src/bytes.ts";
import type { Plan, Settings } from "../admin/settings.ts";
import { cached } from "../admin/pool-view.ts";
import type { RpcChain } from "../client/index.ts";
import { curveAddress, curveUsd, quoteByMint, readCurve } from "./pump.ts";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export interface JupiterAccess {
  base: string;
  key?: string | undefined;
  fetch?: typeof fetch;
  pauseMs?: number;
}
/** Without a key: lite-api, with a key: api. The key lives on the server and does not get into errors. ZQASH_TIERS_JUPITER: another address, for a rehearsal. */
export const jupiterAccess = (key?: string): JupiterAccess => ({ base: process.env.ZQASH_TIERS_JUPITER ?? (key ? "https://api.jup.ag" : "https://lite-api.jup.ag"), ...(key && { key }) });
/** The Jupiter limit is shared by every service that uses the key. On a 429 we try the keyless endpoint, then wait and repeat. */
export async function jupiter(j: JupiterAccess, path: string, body?: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      return await ask(i % 2 && j.key ? { ...j, base: "https://lite-api.jup.ag", key: undefined } : j, path, body);
    } catch (e) {
      if (i >= 3 || !(e as Error).message.includes("HTTP 429")) throw e;
      await new Promise((r) => setTimeout(r, (j.pauseMs ?? 900) * (i + 1)));
    }
  }
}
async function ask(j: JupiterAccess, path: string, body?: unknown): Promise<any> {
  const r = await (j.fetch ?? fetch)(j.base + path, {
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    headers: { ...(body !== undefined && { "content-type": "application/json" }), ...(j.key && { "x-api-key": j.key }) }, signal: AbortSignal.timeout(12_000),
  });
  const x = (await r.json().catch(() => null)) as any;
  if (!r.ok || !x) throw new Error(`Jupiter: HTTP ${r.status} ${String(x?.error ?? "").slice(0, 120)}`);
  return x;
}
export interface MintInfo {
  program: string;
  decimals: number;
}
export class TokenDesk {
  readonly #chain: RpcChain;
  readonly #mainnet: boolean;
  readonly #jupiter: JupiterAccess;
  #mints = new Map<string, MintInfo>();
  #prices = new Map<string, () => Promise<number>>();
  constructor(chain: RpcChain, o: { mainnet: boolean; jupiter: JupiterAccess }) {
    this.#chain = chain;
    this.#mainnet = o.mainnet;
    this.#jupiter = o.jupiter;
  }
  /** Is it a token at all. */
  async mint(ca: string): Promise<MintInfo> {
    const have = this.#mints.get(ca);
    if (have) return have;
    const [a] = await this.#chain.accounts([ca]);
    if (!a || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((p) => p.toBase58() === a.owner) || a.data.length < 82 || a.data[45] !== 1 || (a.data.length > 165 && a.data[165] !== 1)) throw new Error("not a token mint");
    const m = { program: a.owner, decimals: a.data[44]! };
    this.#mints.set(ca, m);
    return m;
  }
  /** Dollars per whole token. On mainnet the market only. */
  price(s: Settings): Promise<number> {
    if (!this.#mainnet) return s.token.testPriceUsd > 0 ? Promise.resolve(s.token.testPriceUsd) : Promise.reject(new Error("test price is not set"));
    return this.market(s.token.ca);
  }
  solPrice = (s: Settings) => (this.#mainnet ? this.market(SOL_MINT) : Promise.resolve(s.token.testSolUsd));
  /** Dollars per whole token on the open market. */
  market(mint: string) {
    let f = this.#prices.get(mint);
    // The rate is gone: we live on the last one for 10 minutes so that a Jupiter outage does not take a tier away from anyone.
    if (!f) this.#prices.set(mint, (f = cached(20_000, async () => {
      const p = Number((await jupiter(this.#jupiter, `/price/v3?ids=${mint}`).catch((e) => { if (quoteByMint(mint)) throw e; }))?.[mint]?.usdPrice);
      if (p > 0) return p;
      const c = quoteByMint(mint) ? null : await this.#curve(mint);
      if (!c) throw new Error("no market price");
      return c;
    }, 600_000)));
    return f();
  }
  /** The market is silent about the token: the price of its pump.fun curve. */
  async #curve(mint: string): Promise<number | null> {
    const { decimals } = await this.mint(mint), [a] = await this.#chain.accounts([curveAddress(mint)]);
    return curveUsd(readCurve(a), decimals, (quote) => this.market(quote));
  }
  /** Confirmed and without a cache: a purchase is visible at once. */
  async balance(ca: string, wallet: string): Promise<bigint> {
    const { program } = await this.mint(ca), owner = new PublicKey(wallet), ata = getAssociatedTokenAddressSync(new PublicKey(ca), owner, true, new PublicKey(program)).toBase58();
    const [a] = await this.#chain.accounts([ata]);
    // Somebody may have sent SOL to this address before it became a token account.
    return (a?.owner === program ? view(a.data).getBigUint64(64, true) : 0n) + (await this.#elsewhere(ca, owner.toBase58(), ata));
  }
  /**
   * Tokens in other accounts of the same wallet. This is rare, and public nodes refuse the search by owner or allow 10 of them in 10 seconds:
   * once in 10 minutes per wallet, and no answer means there are none, so that a crowd does not leave holders without their tier.
   */
  readonly #others = new Map<string, { at: number; amount: Promise<bigint> }>();
  #elsewhere(ca: string, wallet: string, ata: string): Promise<bigint> {
    const k = ca + wallet, have = this.#others.get(k);
    if (have && Date.now() - have.at < 600_000) return have.amount;
    const ask = this.#chain.rpc.call("getTokenAccountsByOwner", [wallet, { mint: ca }, { commitment: "confirmed", encoding: "base64" }])
      .then((r: any) => r.value.reduce((n: bigint, x: any) => (x.pubkey === ata ? n : n + view(unbase64(x.account.data[0])).getBigUint64(64, true)), 0n), () => 0n);
    // A queue at the nodes must not hold the answer.
    const amount = Promise.race([ask, new Promise<bigint>((ok) => setTimeout(ok, 1500, 0n))]);
    if (this.#others.size > 5000) this.#others.clear();
    this.#others.set(k, { at: Date.now(), amount });
    // It came late: the next look already has it.
    void ask.then((n) => this.#others.set(k, { at: Date.now(), amount: Promise.resolve(n) }));
    return amount;
  }
}
export const planFor = (s: Settings, usd: number): Plan => s.plans.findLast((p) => usd >= p.minUsd * (1 - s.slackPct / 100)) ?? s.plans[0]!;
