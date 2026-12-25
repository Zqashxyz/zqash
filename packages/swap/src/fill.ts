import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, type AccountMeta } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { settleIx, takeIx, type OrderProgram, type Pay } from "./order.ts";
import { SwapError, jupiter, jupiterQuote, type JupiterOptions } from "./quote.ts";
import { SOL_MINT, ZEC_MINT } from "./terms.ts";

export const JUPITER_PROGRAM = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
interface JupIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}
interface JupSwap {
  computeUnitLimit?: number;
  setupInstructions: JupIx[];
  swapInstruction: JupIx;
  cleanupInstruction: JupIx | null;
  addressLookupTableAddresses: string[];
}
const TRUSTED = new Set([JUPITER_PROGRAM, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map(String));
/** We sign the Jupiter answer with our own key: only the swap and token accounts are let through. */
export const trustedIx = (i: JupIx, filler: PublicKey) => {
  if (!TRUSTED.has(i.programId) || i.accounts.some((a) => a.isSigner && a.pubkey !== filler.toBase58())) throw new SwapError("untrusted", "Jupiter sent a foreign instruction " + i.programId);
  return new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map((a) => ({ ...a, pubkey: new PublicKey(a.pubkey) })),
    data: Buffer.from(i.data, "base64"),
  });
};

export interface FillOrder {
  nullifier: Uint8Array;
  amountIn: bigint;
  minOut: bigint;
  recipient: PublicKey;
  rentPayer: PublicKey;
}
export interface Swap {
  /** Before ZEC is taken: rent of intermediate token accounts must not reduce the proceeds of the user. */
  before: TransactionInstruction[];
  instructions: TransactionInstruction[];
  tables: string[];
  units: number;
}

const SLIPPAGE = 50;
/** The Jupiter route. Its threshold is not below the order minimum + gas fee; settle in the program still has the last word. */
export async function jupiterSwap(o: Pick<FillOrder, "amountIn" | "minOut">, filler: PublicKey, keep: bigint, opt: JupiterOptions = {}): Promise<Swap> {
  const q = await jupiterQuote(o.amountIn, { maxAccounts: 40, ...opt, slippageBps: SLIPPAGE });
  const need = o.minOut + keep, out = BigInt(q.outAmount);
  if (out < need) throw new SwapError("price", "rate is below the order minimum");
  // Jupiter computes the threshold in the instruction from outAmount and slippageBps, it does not read the otherAmountThreshold field.
  q.slippageBps = Math.min(SLIPPAGE, Number(((out - need) * 10_000n) / out));
  q.otherAmountThreshold = String((out * BigInt(10_000 - q.slippageBps)) / 10_000n);
  const j = await jupiter<JupSwap>("/swap-instructions", opt, { quoteResponse: q, userPublicKey: filler.toBase58(), wrapAndUnwrapSol: true });
  const setup = j.setupInstructions.map((i) => trustedIx(i, filler));
  // wSOL is created and closed inside the swap, its rent comes back by itself.
  const lasting = (i: TransactionInstruction) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && !i.keys[3]!.pubkey.equals(SOL_MINT);
  return {
    before: setup.filter(lasting),
    instructions: [...setup.filter((i) => !lasting(i)), ...[j.swapInstruction, ...(j.cleanupInstruction ? [j.cleanupInstruction] : [])].map((i) => trustedIx(i, filler))],
    tables: j.addressLookupTableAddresses,
    units: j.computeUnitLimit || 1_400_000,
  };
}

/** Devnet and localnet: there is no Jupiter, the filler pays SOL from its own money. The order is the same. */
export const inventorySwap = (): Swap => ({ before: [], instructions: [], tables: [], units: 0 });

/** One atomic transaction: take ZEC, swap, pay the recipient. If any part fails, everything is rolled back. */
export function buildFillTx(p: OrderProgram, a: { order: FillOrder; filler: PublicKey; swap: Swap; pay: Pay; mint?: PublicKey; solVault: PublicKey; tables: AddressLookupTableAccount[]; blockhash: string; priorityMicroLamports?: number; extra?: AccountMeta[] }) {
  const mint = a.mint ?? ZEC_MINT;
  const fillerToken = getAssociatedTokenAddressSync(mint, a.filler);
  const base = { nullifier: a.order.nullifier, filler: a.filler, rentPayer: a.order.rentPayer };
  const message = new TransactionMessage({
    payerKey: a.filler,
    recentBlockhash: a.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(1_400_000, a.swap.units + 80_000) }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.priorityMicroLamports ?? 0 }),
      createAssociatedTokenAccountIdempotentInstruction(a.filler, fillerToken, a.filler, mint),
      ...a.swap.before,
      takeIx(p, { ...base, fillerToken }),
      ...a.swap.instructions,
      settleIx(p, { ...base, recipient: a.order.recipient, solVault: a.solVault, pay: a.pay, extra: a.extra }),
    ],
  }).compileToV0Message(a.tables);
  let size = Infinity;
  try {
    size = message.serialize().length + 65;
  } catch {}
  if (size > 1232) throw new SwapError("too-big", "the route does not fit into a transaction");
  return new VersionedTransaction(message);
}
