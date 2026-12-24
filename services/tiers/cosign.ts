// Signature of the reduced fee. The fee_signer key can do one thing: let a deposit pay less than the regular fee. It holds no money.
// The service sees the wallet, the amount and the commitment: exactly what becomes public a second later. It stores none of it.
// The signature lives as long as the blockhash in the transaction, about a minute. It cannot be extended: we do not sign nonce transactions.
import { ed25519 } from "@noble/curves/ed25519.js";
import { ComputeBudgetProgram, Transaction, type Keypair } from "@solana/web3.js";
import { view, type PoolConfig } from "../../packages/account/src/index.ts";

export class Refused extends Error {}
const need = (ok: unknown, why: string) => {
  if (!ok) throw new Refused(why);
};
export interface DepositRequest {
  tx: Transaction;
  wallet: string;
  asset: number;
  amount: bigint;
  fee: bigint;
}
/** One deposit into our pool, the limit and the price of gas, nothing else. */
export function readDeposit(raw: Uint8Array, c: PoolConfig, signer: string): DepositRequest {
  let tx: Transaction;
  try {
    tx = Transaction.from(raw);
  } catch {
    throw new Refused("not a transaction");
  }
  const m = tx.compileMessage(), wallet = m.accountKeys[0]!.toBase58();
  need(m.header.numRequiredSignatures === 2 && m.header.numReadonlySignedAccounts === 1 && m.accountKeys[1]!.toBase58() === signer, "signers");
  const ours = tx.instructions.filter((i) => !i.programId.equals(ComputeBudgetProgram.programId));
  need(ours.length === 1 && tx.instructions.length <= 5, "instructions");
  const i = ours[0]!, d = new Uint8Array(i.data), keys = i.keys.map((k) => k.pubkey.toBase58());
  need(i.programId.equals(c.programId) && d[0] === 7 && d.length === 122, "not a deposit");
  need(keys[0] === c.pool.toBase58() && keys[1] === c.tree.toBase58() && keys[2] === wallet && keys[4] === signer, "wrong pool");
  need(tx.instructions.flatMap((x) => x.keys).filter((k) => k.pubkey.toBase58() === signer).length === 1, "signers");
  const v = view(d);
  return { tx, wallet, asset: d[1]!, amount: v.getBigUint64(2, true), fee: v.getBigUint64(10, true) };
}
/** The fee is not below what the tier requires. Rounded down, as in the program. */
export const leastFee = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;
export function cosign(r: DepositRequest, key: Keypair, bps: number): Uint8Array {
  need(r.fee >= leastFee(r.amount, bps), "fee is lower than your tier allows");
  return ed25519.sign(new Uint8Array(r.tx.serializeMessage()), key.secretKey.subarray(0, 32));
}
