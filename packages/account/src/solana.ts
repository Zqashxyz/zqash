import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  AccountLayout, ExtensionType, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createBurnInstruction, createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction, getAssociatedTokenAddressSync, getExtensionData,
} from "@solana/spl-token";
import { concat, digestBytes, u64le, view, type Digest } from "./bytes.ts";
import { SOL } from "./note.ts";

export interface PoolConfig {
  programId: PublicKey;
  pool: PublicKey;
  tree: PublicKey;
  cluster: Uint8Array;
  /** asset mints starting from number 2: mints[0] is asset 2 */
  mints: PublicKey[];
}
export const vaultAddress = (c: PoolConfig, asset: number) => PublicKey.findProgramAddressSync([Buffer.from("vault"), c.pool.toBytes(), Uint8Array.of(asset)], c.programId)[0];
export function mintOf(c: PoolConfig, asset: number): PublicKey {
  const m = c.mints[asset - 2];
  if (!m) throw new Error("unknown asset " + asset);
  return m;
}

/** Deposit (No. 7), SPEC.md section 8. feeSigner is needed only when the fee is below the regular one. */
export function depositIx(c: PoolConfig, a: { from: PublicKey; asset: number; amount: bigint; fee: bigint; partial: Digest; ct: Uint8Array; feeSigner?: PublicKey }) {
  const k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const token = a.asset === SOL ? [k(SystemProgram.programId)] : [k(TOKEN_PROGRAM_ID), k(getAssociatedTokenAddressSync(mintOf(c, a.asset), a.from), true)];
  return new TransactionInstruction({
    programId: c.programId,
    keys: [k(c.pool, true), k(c.tree, true), k(a.from, true, true), k(vaultAddress(c, a.asset), true), a.feeSigner ? k(a.feeSigner, false, true) : k(SystemProgram.programId), ...token],
    data: Buffer.from(concat(Uint8Array.of(7, a.asset), u64le(a.amount), u64le(a.fee), digestBytes(a.partial), a.ct)),
  });
}

export const DEPOSIT_UNITS = 450_000;
export const SIGNATURE_FEE = 5000n;
export const networkFee = (units: number, microLamports: number, signatures = 1) => SIGNATURE_FEE * BigInt(signatures) + BigInt(Math.ceil((units * microLamports) / 1e6));
export const budgetIxs = (units: number, microLamports: number) => [
  ComputeBudgetProgram.setComputeUnitLimit({ units }),
  ...(microLamports ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports })] : []),
];
export const transaction = (payer: PublicKey, bh: { blockhash: string; lastValidBlockHeight: number }, ixs: TransactionInstruction[]) => new Transaction({ feePayer: payer, ...bh }).add(...ixs);

/** Splits the whole sum into deposit and fee so that not a lamport is left. */
export function splitDeposit(total: bigint, feeBps: number): { amount: bigint; fee: bigint } {
  let amount = (total * 10_000n) / BigInt(10_000 + feeBps);
  const least = (x: bigint) => (x * BigInt(feeBps) + 9_999n) / 10_000n;
  while (amount > 0n && amount + least(amount) > total) amount--;
  return { amount, fee: total - amount };
}

export interface TokenAccount {
  address: PublicKey;
  program: PublicKey;
  lamports: bigint;
  data: Uint8Array;
}
export interface SweepPlan {
  close: { address: PublicKey; lamports: bigint; ixs: TransactionInstruction[] }[];
  /** Tokens are left: we do not sell them. Their rent also stays on the wallet. */
  keep: { address: PublicKey; mint: PublicKey; amount: bigint; lamports: bigint; reason: "has-tokens" | "locked" }[];
}
/** What comes back together with SOL: rent of empty token accounts and all wSOL.
 *  burn: mints whose dust the user explicitly agreed to burn for the rent. We never burn anything ourselves. */
export function planSweep(owner: PublicKey, accounts: TokenAccount[], burn: PublicKey[] = []): SweepPlan {
  const plan: SweepPlan = { close: [], keep: [] };
  for (const a of accounts) {
    if (a.data.length < AccountLayout.span) continue;
    const d = AccountLayout.decode(a.data);
    if (!d.owner.equals(owner)) continue;
    const native = d.mint.equals(NATIVE_MINT);
    const amount = native ? 0n : d.amount;
    const foreignClose = d.closeAuthorityOption === 1 && !d.closeAuthority.equals(owner);
    const mayBurn = amount > 0n && d.state === 1 && burn.some((m) => m.equals(d.mint));
    if (foreignClose || (amount > 0n && !mayBurn)) {
      plan.keep.push({ address: a.address, mint: d.mint, amount, lamports: a.lamports, reason: foreignClose ? "locked" : "has-tokens" });
      continue;
    }
    const ixs: TransactionInstruction[] = [];
    if (mayBurn) ixs.push(createBurnInstruction(a.address, d.mint, owner, amount, [], a.program));
    if (a.program.equals(TOKEN_2022_PROGRAM_ID) && a.data.length > 166) {
      // A withheld token fee does not let the account close, anyone can send it back to the mint.
      const x = getExtensionData(ExtensionType.TransferFeeAmount, Buffer.from(a.data.slice(166)));
      if (x && view(x).getBigUint64(0, true) > 0n) ixs.push(createHarvestWithheldTokensToMintInstruction(d.mint, [a.address], a.program));
    }
    ixs.push(createCloseAccountInstruction(a.address, owner, owner, [], a.program));
    plan.close.push({ address: a.address, lamports: a.lamports, ixs });
  }
  return plan;
}
/** We close this many accounts at a time: fits into one transaction with a margin. */
export const CLOSE_BATCH = 8;
