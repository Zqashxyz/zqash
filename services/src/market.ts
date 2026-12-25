// Where the keeper sells coins and how it learns their price in SOL. jupiter: real. test: a rate from a function, the filler pays SOL of its own.
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { SOL_MINT, SwapError, jupiterSwap, type JupiterOptions, type Pay } from "../../packages/swap/src/index.ts";
import type { Signed } from "./tx.ts";

export interface SaleArgs {
  mint: PublicKey;
  amount: bigint;
  minOut: bigint;
  filler: PublicKey;
  keep: bigint;
  account: TransactionInstruction;
  take: TransactionInstruction;
  settle(pay: Pay): TransactionInstruction;
  /** SwapError "too-big": does not fit */
  sign(ixs: TransactionInstruction[], units: number, microLamports: number): Signed;
}
export interface CoinMarket {
  /** lamports for the smallest unit of a coin. A coin without a price is absent. */
  prices(mints: string[]): Promise<Map<string, number>>;
  /** SwapError "price": not there yet. */
  build(a: SaleArgs): Promise<Signed>;
  /** SOL of its own the filler must have */
  readonly needs: bigint;
}
/** take and settle with a note: two token transfers and the tree. */
const PROGRAM_UNITS = 260_000;
/** The route did not fit: we ask for a shorter one. The transaction is v1, up to 64 accounts and no address tables. In an ordinary one, 1232 bytes, a sale on the pump.fun curve does not fit at all. */
const ACCOUNTS = [48, 40, 28, 18];

export const testMarket = (rate: (mint: string) => number | undefined): CoinMarket => ({
  needs: 50_000_000n,
  prices: async (mints) => new Map(mints.flatMap((m) => { const r = rate(m); return r === undefined ? [] : [[m, r] as const]; })),
  async build(a) {
    const out = BigInt(Math.floor(Number(a.amount) * (rate(a.mint.toBase58()) ?? 0)));
    if (out < a.minOut + a.keep) throw new SwapError("price", "the target is not reached");
    return a.sign([a.account, a.take, a.settle({ exact: out - a.keep })], PROGRAM_UNITS + 60_000, 0);
  },
});
export function jupiterMarket({ prices, microLamports, ...o }: JupiterOptions & { prices?: string; microLamports: number }): CoinMarket {
  const base = prices ?? "https://lite-api.jup.ag/price/v3";
  return {
    needs: 15_000_000n,
    async prices(mints) {
      const out = new Map<string, number>(), sol = SOL_MINT.toBase58();
      for (let i = 0; i < mints.length; i += 49) {
        const part = mints.slice(i, i + 49), r = await (o.fetch ?? fetch)(`${base}?ids=${[sol, ...part].join()}`, { headers: o.key ? { "x-api-key": o.key } : {}, signal: AbortSignal.timeout(10_000) });
        if (r.status === 429) throw new SwapError("limited", "prices: 429", Number(r.headers.get("retry-after")) || 5);
        if (!r.ok) throw new Error("prices: HTTP " + r.status);
        const j = (await r.json()) as Record<string, { usdPrice?: number; decimals?: number } | null>, one = j[sol]?.usdPrice;
        if (!one) throw new Error("prices: no SOL");
        for (const m of part) {
          const x = j[m];
          if (x?.usdPrice && x.usdPrice > 0 && Number.isInteger(x.decimals)) out.set(m, (x.usdPrice / one) * 10 ** (9 - x.decimals!));
        }
      }
      return out;
    },
    async build(a) {
      for (const [i, maxAccounts] of ACCOUNTS.entries()) {
        try {
          const swap = await jupiterSwap({ amountIn: a.amount, minOut: a.minOut }, a.filler, a.keep, { ...o, maxAccounts, mint: a.mint });
          const units = Math.min(1_400_000, swap.units + PROGRAM_UNITS), micro = Math.min(microLamports, Math.floor((Number(a.keep - 5000n) * 1e6) / units));
          // Rent of intermediate token accounts goes ahead of the coins, so it does not reduce the proceeds.
          return a.sign([a.account, ...swap.before, a.take, ...swap.instructions, a.settle({ keep: a.keep })], units, micro);
        } catch (e) {
          if (!(e instanceof SwapError && e.kind === "too-big") || i === ACCOUNTS.length - 1) throw e;
        }
      }
      throw new Error("unreachable");
    },
  };
}
