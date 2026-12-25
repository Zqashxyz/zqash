// The pump.fun bonding curve: a price for the first minutes of a coin, when the market does not know it yet.
import { PublicKey } from "@solana/web3.js";
import { view } from "../../packages/account/src/bytes.ts";

const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"), WSOL = "So11111111111111111111111111111111111111112";
export const curveAddress = (mint: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode("bonding-curve"), new PublicKey(mint).toBytes()], PUMP)[0].toBase58();
export interface Curve {
  virtualTokens: bigint;
  virtualQuote: bigint;
  realQuote: bigint;
  /** all sold, the coin trades in a pool */
  complete: boolean;
  creator: string;
  mayhem: boolean;
  quoteIsSol: boolean;
  holderRewards: boolean;
}
/** Fields are appended by upgrades: an older account is shorter, what is missing is false. */
export function readCurve(a: { owner: string; data: Uint8Array } | null | undefined): Curve | null {
  if (!a || a.owner !== PUMP.toBase58() || a.data.length < 49) return null;
  const d = a.data, v = view(d), key = (at: number) => (d.length >= at + 32 ? new PublicKey(d.subarray(at, at + 32)).toBase58() : PublicKey.default.toBase58()), quote = key(83);
  return { virtualTokens: v.getBigUint64(8, true), virtualQuote: v.getBigUint64(16, true), realQuote: v.getBigUint64(32, true), complete: d[48] === 1, creator: key(49), mayhem: d[81] === 1, quoteIsSol: quote === PublicKey.default.toBase58() || quote === WSOL, holderRewards: d[124] === 1 };
}
/** SOL per whole token. No number after the coin has left the curve. */
export const curvePrice = (c: Curve | null, decimals: number): number | null =>
  c && !c.complete && c.quoteIsSol && c.virtualTokens > 0n ? Number(c.virtualQuote) / 1e9 / (Number(c.virtualTokens) / 10 ** decimals) : null;
