import type { PublicKey } from "@solana/web3.js";
import { SOL_MINT, ZEC_MINT } from "./terms.ts";

/** Rate for a set of standard amounts. The browser always asks for the same set, so
 *  the quote service does not learn the amount of the user. */
export interface Rung {
  amountIn: bigint;
  amountOut: bigint;
}
export const LADDER_ZEC = [1_000_000n, 10_000_000n, 100_000_000n, 1_000_000_000n, 5_000_000_000n, 10_000_000_000n];
export const JUPITER = "https://lite-api.jup.ag/swap/v1";

/** Why the swap did not work now. In each of these cases the money stays in the order. */
export type SwapFailure = "no-route" | "price" | "limited" | "too-big" | "unavailable" | "untrusted";
export class SwapError extends Error {
  readonly kind: SwapFailure;
  /** seconds: do not ask earlier */
  readonly wait: number;
  constructor(kind: SwapFailure, message: string, wait = 0) {
    super(message);
    this.kind = kind;
    this.wait = wait;
  }
}
export interface JupiterOptions {
  dexes?: string;
  maxAccounts?: number;
  /** what is sold, ZEC by default */
  mint?: PublicKey;
  base?: string;
  /** Server only. */
  key?: string;
  fetch?: typeof fetch;
}
/** One request to Jupiter. Any refusal comes as a SwapError. */
export async function jupiter<T>(path: string, o: JupiterOptions, body?: unknown): Promise<T> {
  let r: Response, j: any;
  try {
    r = await (o.fetch ?? fetch)((o.base ?? JUPITER) + path, {
      credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10_000),
      headers: { ...(o.key && { "x-api-key": o.key }), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    });
    j = await r.json().catch(() => null);
  } catch {
    throw new SwapError("unavailable", "Jupiter does not answer");
  }
  if (r.status === 429) throw new SwapError("limited", "Jupiter: 429", Number(r.headers.get("retry-after")) || 5);
  const why = String(j?.error ?? "").slice(0, 200);
  if (r.status >= 500 || !j) throw new SwapError("unavailable", `Jupiter: HTTP ${r.status}`);
  if (!r.ok || j.error) throw new SwapError(/route|tradable/i.test(`${j.errorCode} ${why}`) ? "no-route" : "unavailable", `Jupiter: ${r.status} ${why}`);
  return j as T;
}

export interface JupiterQuote {
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
}
export async function jupiterQuote(amountIn: bigint, o: { slippageBps: number } & JupiterOptions) {
  const q = new URLSearchParams({ inputMint: (o.mint ?? ZEC_MINT).toBase58(), outputMint: SOL_MINT.toBase58(), amount: String(amountIn), slippageBps: String(o.slippageBps) });
  if (o.dexes) q.set("dexes", o.dexes);
  if (o.maxAccounts) q.set("maxAccounts", String(o.maxAccounts));
  const j = await jupiter<JupiterQuote>(`/quote?${q}`, o);
  if (!/^\d+$/.test(j.outAmount)) throw new SwapError("unavailable", "Jupiter: no amount in the quote");
  return j;
}

export async function loadLadder(o: JupiterOptions & { pauseMs?: number } = {}): Promise<Rung[]> {
  const out: Rung[] = [];
  for (const amountIn of LADDER_ZEC) {
    if (out.length) await new Promise((r) => setTimeout(r, o.pauseMs ?? 1100));
    const q = await jupiterQuote(amountIn, { ...o, slippageBps: 0 });
    out.push({ amountIn, amountOut: BigInt(q.outAmount) });
  }
  return out;
}

/** A careful estimate: the worse rate of the two neighbouring steps. Nothing is estimated above the top step. */
export function estimateOut(ladder: Rung[], amountIn: bigint): bigint {
  const l = [...ladder].sort((a, b) => (a.amountIn < b.amountIn ? -1 : 1));
  const top = l.findIndex((x) => x.amountIn >= amountIn);
  if (amountIn <= 0n || top < 0) throw new Error("amount outside the quote set");
  return l
    .slice(Math.max(0, top - 1), top + 1)
    .map((x) => (amountIn * x.amountOut) / x.amountIn)
    .reduce((a, b) => (a < b ? a : b));
}

/** The minimum that goes into the proof: net to the recipient, after the gas fee. */
export function minOut(estimated: bigint, slippageBps: number, gasFee: bigint): bigint {
  const v = (estimated * BigInt(10_000 - slippageBps)) / 10_000n - gasFee;
  if (v <= 0n) throw new Error("amount is too small to swap");
  return v;
}
