// SOL of the treasury into ZEC through Jupiter.
// We do not trust the answer of Jupiter: two instructions at the end make the whole transaction fail if less ZEC came or more SOL left than we agreed to.
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createSyncNativeInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { SOL_MINT, SwapError, jupiter, trustedIx, type JupiterOptions } from "../../packages/swap/src/index.ts";

export interface BuyArgs {
  owner: PublicKey;
  lamports: bigint;
  /** at least this much ZEC, checked on chain */
  min: bigint;
  /** units of ZEC on the treasury now */
  before: bigint;
  /** lamports that must be left on the treasury afterwards, checked on chain */
  keep: bigint;
  blockhash: string;
  microLamports: number;
}
export interface Buyer {
  /** units of ZEC for this many lamports right now */
  quote(lamports: bigint): Promise<bigint>;
  /** unsigned */
  build(a: BuyArgs): Promise<VersionedTransaction>;
}
/** A wallet that sends tokens or SOL to itself changes nothing, but the network checks that it has that much. */
export const atLeastTokens = (account: PublicKey, owner: PublicKey, amount: bigint) => createTransferInstruction(account, account, owner, amount);
export const atLeastSol = (owner: PublicKey, lamports: bigint) => SystemProgram.transfer({ fromPubkey: owner, toPubkey: owner, lamports });

/** Everything around the swap itself: wrap exactly the agreed sum, swap, close the wrapper, check the result. */
export function buyTx(a: BuyArgs, zec: PublicKey, swap: TransactionInstruction[], tables: AddressLookupTableAccount[], units: number): VersionedTransaction {
  const wsol = getAssociatedTokenAddressSync(SOL_MINT, a.owner), mine = getAssociatedTokenAddressSync(zec, a.owner);
  const message = new TransactionMessage({
    payerKey: a.owner, recentBlockhash: a.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(1_400_000, units + 80_000) }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.microLamports }),
      createAssociatedTokenAccountIdempotentInstruction(a.owner, mine, a.owner, zec), createAssociatedTokenAccountIdempotentInstruction(a.owner, wsol, a.owner, SOL_MINT),
      SystemProgram.transfer({ fromPubkey: a.owner, toPubkey: wsol, lamports: a.lamports }), createSyncNativeInstruction(wsol),
      ...swap,
      createCloseAccountInstruction(wsol, a.owner, a.owner), atLeastTokens(mine, a.owner, a.before + a.min), atLeastSol(a.owner, a.keep),
    ],
  }).compileToV0Message(tables);
  let size = Infinity;
  try {
    size = message.serialize().length + 65;
  } catch {}
  if (size > 1232) throw new SwapError("too-big", "the route does not fit into a transaction");
  return new VersionedTransaction(message);
}
/** The route did not fit: we ask for a shorter one. */
const ACCOUNTS = [36, 26, 18];
export function jupiterBuyer(zec: PublicKey, tables: (keys: string[]) => Promise<AddressLookupTableAccount[]>, o: JupiterOptions = {}): Buyer {
  const ask = async (lamports: bigint, slippageBps: number, maxAccounts?: number) => {
    const q = new URLSearchParams({ inputMint: SOL_MINT.toBase58(), outputMint: zec.toBase58(), amount: String(lamports), slippageBps: String(slippageBps), ...(maxAccounts && { maxAccounts: String(maxAccounts) }), ...(o.dexes && { dexes: o.dexes }) });
    const j = await jupiter<{ outAmount: string; inAmount: string; slippageBps: number; otherAmountThreshold: string }>("/quote?" + q, o);
    if (!/^\d+$/.test(j.outAmount) || j.inAmount !== String(lamports)) throw new SwapError("unavailable", "Jupiter: a strange quote");
    return j;
  };
  return {
    quote: async (lamports) => BigInt((await ask(lamports, 0)).outAmount),
    async build(a) {
      for (const [i, max] of ACCOUNTS.entries()) {
        try {
          const q = await ask(a.lamports, 50, max), out = BigInt(q.outAmount);
          if (out < a.min) throw new SwapError("price", "the rate is below the agreed minimum");
          q.slippageBps = Number(((out - a.min) * 10_000n) / out);
          q.otherAmountThreshold = String(a.min);
          const j = await jupiter<{ computeUnitLimit?: number; setupInstructions: Parameters<typeof trustedIx>[0][]; swapInstruction: Parameters<typeof trustedIx>[0]; addressLookupTableAddresses: string[] }>("/swap-instructions", o, { quoteResponse: q, userPublicKey: a.owner.toBase58(), wrapAndUnwrapSol: false });
          // Our two token accounts are already opened above, only the ones between the steps of a route are left. Nothing but opening accounts is let through.
          const have = [SOL_MINT, zec].map((m) => getAssociatedTokenAddressSync(m, a.owner)), setup = j.setupInstructions.map((x) => trustedIx(x, a.owner)).filter((x) => x.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && !x.keys.some((k) => have.some((h) => h.equals(k.pubkey))));
          return buyTx(a, zec, [...setup, trustedIx(j.swapInstruction, a.owner)], await tables(j.addressLookupTableAddresses), j.computeUnitLimit || 1_000_000);
        } catch (e) {
          if (!(e instanceof SwapError && e.kind === "too-big") || i === ACCOUNTS.length - 1) throw e;
        }
      }
      throw new Error("unreachable");
    },
  };
}
