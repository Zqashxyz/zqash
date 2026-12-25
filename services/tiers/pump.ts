// The pump.fun bonding curve: a price for the first minutes of a coin, when the market does not know it yet.
import { PublicKey } from "@solana/web3.js";
import { view } from "../../packages/account/src/bytes.ts";

const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"), WSOL = "So11111111111111111111111111111111111111112";
export interface Quote {
  mint: string;
  symbol: string;
  decimals: number;
}
/** What a curve may be paired with. Compared by the exact mint: a token that calls itself ZEC is not here. */
const QUOTES: readonly Quote[] = [{ mint: WSOL, symbol: "SOL", decimals: 9 }, { mint: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", symbol: "ZEC", decimals: 8 }];
export const quoteByMint = (mint: string): Quote | null => QUOTES.find((q) => q.mint === mint) ?? null;
export const curveAddress = (mint: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode("bonding-curve"), new PublicKey(mint).toBytes()], PUMP)[0].toBase58();
export interface Curve {
  virtualTokens: bigint;
  virtualQuote: bigint;
  realQuote: bigint;
  /** all sold, the coin trades in a pool */
  complete: boolean;
  creator: string;
  mayhem: boolean;
  /** the mint the coin is sold for */
  quoteMint: string;
  holderRewards: boolean;
}
/** Fields are appended by upgrades: an older account is shorter, what is missing is false. */
export function readCurve(a: { owner: string; data: Uint8Array } | null | undefined): Curve | null {
  if (!a || a.owner !== PUMP.toBase58() || a.data.length < 49) return null;
  const d = a.data, v = view(d), key = (at: number) => (d.length >= at + 32 ? new PublicKey(d.subarray(at, at + 32)).toBase58() : PublicKey.default.toBase58()), quote = key(83);
  return { virtualTokens: v.getBigUint64(8, true), virtualQuote: v.getBigUint64(16, true), realQuote: v.getBigUint64(32, true), complete: d[48] === 1, creator: key(49), mayhem: d[81] === 1, quoteMint: quote === PublicKey.default.toBase58() ? WSOL : quote, holderRewards: d[124] === 1 };
}
/** Dollars per whole token, through the market price of what the coin is paired with. No number after the coin has left the curve and for an unknown pair. */
export async function curveUsd(c: Curve | null, decimals: number, usdOf: (mint: string) => Promise<number>): Promise<number | null> {
  const q = c && !c.complete && c.virtualTokens > 0n ? quoteByMint(c.quoteMint) : null;
  return c && q && (Number(c.virtualQuote) / 10 ** q.decimals / (Number(c.virtualTokens) / 10 ** decimals)) * (await usdOf(q.mint));
}
