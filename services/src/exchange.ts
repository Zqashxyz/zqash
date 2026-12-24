// How the filler swaps ZEC to SOL. Chosen by ZQASH_SWAP: test (test rate, own SOL) or jupiter.
import { AddressLookupTableAccount, PublicKey, type AccountMeta, type VersionedTransaction } from "@solana/web3.js";
import { LADDER_ZEC, SwapError, ZEC_MINT, buildFillTx, inventorySwap, jupiterSwap, loadLadder, type FillOrder, type JupiterOptions, type OrderProgram, type Rung } from "../../packages/swap/src/index.ts";
import type { PoolFile, RpcChain } from "../client/index.ts";

export interface FillArgs {
  program: OrderProgram;
  order: FillOrder;
  filler: PublicKey;
  mint: PublicKey;
  solVault: PublicKey;
  blockhash: string;
  extra: AccountMeta[];
}
export interface Exchange {
  name: "test" | "jupiter";
  /** Rates for standard amounts, a file for everyone. The gas fee is already subtracted. */
  rates(): Promise<Rung[]>;
  /** An unsigned fill transaction. SwapError: not possible now, the order is intact. */
  build(a: FillArgs): Promise<VersionedTransaction>;
  /** How much SOL the filler must have. */
  needs(o: FillOrder): bigint;
}
/** Settle with a note recomputes the tree. */
const SETTLE_UNITS = 320_000;

export const testExchange = (rate: number): Exchange => ({
  name: "test",
  rates: async () => LADDER_ZEC.map((amountIn) => ({ amountIn, amountOut: amountIn * BigInt(rate) })),
  needs: (o) => o.amountIn * BigInt(rate) + 50_000_000n,
  build: async (a) => {
    const exact = a.order.amountIn * BigInt(rate);
    if (exact < a.order.minOut) throw new SwapError("price", "rate is below the order minimum");
    return buildFillTx(a.program, { ...a, swap: { ...inventorySwap(), units: SETTLE_UNITS }, pay: { exact }, tables: [] });
  },
});

export interface JupiterExchangeOptions extends JupiterOptions {
  chain: RpcChain;
  /** Gas fee, lamports: the filler keeps it from the proceeds. */
  keep: bigint;
  microLamports: number;
  pauseMs?: number;
}
/** The route did not fit: we ask for a shorter one. */
const ACCOUNTS = [40, 28, 18];
export function jupiterExchange({ chain, keep, microLamports, ...o }: JupiterExchangeOptions): Exchange {
  if (keep < 10_000n) throw new Error("the gas fee is below the network fee");
  return {
    name: "jupiter",
    rates: async () => (await loadLadder(o)).map((r) => ({ ...r, amountOut: r.amountOut > keep ? r.amountOut - keep : 0n })),
    // Own money is needed only for the fee and token account rent.
    needs: () => 15_000_000n,
    build: async (a) => {
      for (const [i, maxAccounts] of ACCOUNTS.entries()) {
        try {
          const swap = await jupiterSwap(a.order, a.filler, keep, { ...o, maxAccounts });
          const list = await chain.accounts(swap.tables);
          const tables = swap.tables.map((k, n) => {
            if (!list[n]) throw new SwapError("unavailable", "no address table of the route");
            return new AddressLookupTableAccount({ key: new PublicKey(k), state: AddressLookupTableAccount.deserialize(list[n].data) });
          });
          const units = Math.min(1_320_000, swap.units + SETTLE_UNITS);
          // Priority costs no more than the gas fee: we do not fill at a loss.
          const micro = Math.min(microLamports, Math.floor((Number(keep - 5000n) * 1e6) / (units + 80_000)));
          return buildFillTx(a.program, { ...a, swap: { ...swap, units }, pay: { keep }, tables, priorityMicroLamports: micro });
        } catch (e) {
          if (!(e instanceof SwapError && e.kind === "too-big") || i === ACCOUNTS.length - 1) throw e;
        }
      }
      throw new Error("unreachable");
    },
  };
}

export function makeExchange(kind: string, pool: PoolFile, chain: RpcChain, o: Omit<JupiterExchangeOptions, "chain">): Exchange {
  if (kind === "test") {
    if (!pool.testRate || pool.cluster === "mainnet") throw new Error("test rate: testRate is required, mainnet is not allowed");
    return testExchange(pool.testRate);
  }
  if (kind !== "jupiter") throw new Error("ZQASH_SWAP: test or jupiter");
  // We compare the mint, not the ticker: Jupiter swaps exactly this token.
  if (pool.mints[0] !== ZEC_MINT.toBase58()) throw new Error("jupiter: the pool token is not ZEC " + ZEC_MINT.toBase58());
  return jupiterExchange({ chain, ...o });
}
