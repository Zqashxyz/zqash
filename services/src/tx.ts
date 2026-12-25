import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { FIRST_WIDE, SOL, coinProgram, concat, digestBytes, mintOf, openLimitIx, takeIx, transactData, vaultAddress, type Digest, type PoolConfig, type Statement } from "../../packages/account/src/index.ts";
import { orderAddresses } from "../../packages/swap/src/order.ts";
import type { RpcChain } from "../client/index.ts";
import { sleep } from "./log.ts";

export interface Signed {
  raw: Uint8Array;
  signature: string;
  last: number;
}
type Blockhash = { blockhash: string; lastValidBlockHeight: number };
/** Proof bytes in one write: tx v1 up to 4096 bytes. */
export const CHUNK = 3800;
export const BUFFER_HEAD = 64;

const m = (pubkey: PublicKey, isWritable = true, isSigner = false): AccountMeta => ({ pubkey, isWritable, isSigner });
const ix = (c: PoolConfig, keys: AccountMeta[], data: Uint8Array) => new TransactionInstruction({ programId: c.programId, keys, data: Buffer.from(data) });

export function legacyTx(bh: Blockhash, signers: Keypair[], ixs: TransactionInstruction[], units?: number, microLamports = 0): Signed {
  const t = new Transaction({ feePayer: signers[0]!.publicKey, ...bh });
  if (units) t.add(ComputeBudgetProgram.setComputeUnitLimit({ units }));
  if (units && microLamports) t.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports }));
  t.add(...ixs).sign(...signers);
  return { raw: new Uint8Array(t.serialize()), signature: base58.encode(t.signature!), last: bh.lastValidBlockHeight };
}
const le = (n: number, bytes: number) => Uint8Array.from({ length: bytes }, (_, i) => Math.floor(n / 2 ** (8 * i)) & 255);
/** Transaction v1 (SIMD-0385): the only way to write 3.8 KB at a time. web3.js can only read it, so we encode it ourselves. */
export function v1Tx(bh: Blockhash, signer: Keypair, ixs: TransactionInstruction[], units: number, microLamports = 0, loaded = 2 * 1024 * 1024): Signed {
  const l = new TransactionMessage({ payerKey: signer.publicKey, recentBlockhash: bh.blockhash, instructions: ixs }).compileToLegacyMessage(), run = l.compiledInstructions;
  const fee = microLamports ? Math.ceil((units * microLamports) / 1e6) : 0;
  // Mask bits: 0 and 1 priority fee (u64), 2 CU limit, 3 loaded data limit.
  const message = concat(
    Uint8Array.of(0x81, l.header.numRequiredSignatures, l.header.numReadonlySignedAccounts, l.header.numReadonlyUnsignedAccounts),
    le(0b1100 | (fee ? 0b11 : 0), 4), base58.decode(bh.blockhash), Uint8Array.of(run.length, l.accountKeys.length), ...l.accountKeys.map((k) => k.toBytes()),
    ...(fee ? [le(fee, 8)] : []), le(units, 4), le(loaded, 4),
    ...run.map((i) => concat(Uint8Array.of(i.programIdIndex, i.accountKeyIndexes.length), le(i.data.length, 2))),
    ...run.map((i) => concat(Uint8Array.from(i.accountKeyIndexes), i.data)),
  );
  const signature = ed25519.sign(message, signer.secretKey.subarray(0, 32)), raw = concat(message, signature);
  if (l.header.numRequiredSignatures !== 1 || raw.length > 4096) throw new Error("tx v1: one signer and up to 4096 bytes");
  if (l.accountKeys.length > 64) throw new Error("tx v1: up to 64 accounts");
  return { raw, signature: base58.encode(signature), last: bh.lastValidBlockHeight };
}
/** Sends the same signed transaction until it is confirmed or expires. It does not execute a second time. */
export async function deliver(chain: RpcChain, t: Signed, o: { skipPreflight?: boolean } = {}): Promise<"ok" | "failed" | "expired"> {
  for (;;) {
    const expired = (await chain.blockHeight()) > t.last;
    if (!expired) await chain.send(t.raw, o);
    const s = await chain.status(t.signature);
    if (s !== "unknown") return s;
    if (expired) return "expired";
    await sleep(1000);
  }
}

export const nullifierAddress = (c: PoolConfig, nf: Digest) => PublicKey.findProgramAddressSync([Buffer.from("nf"), c.pool.toBytes(), digestBytes(nf)], c.programId);
export const createBufferIxs = (c: PoolConfig, payer: PublicKey, buffer: PublicKey, space: number, lamports: number) => [
  SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: buffer, lamports, space, programId: c.programId }),
  ix(c, [m(buffer), m(payer, false, true)], Uint8Array.of(8)),
];
export function writeBufferIx(c: PoolConfig, authority: PublicKey, buffer: PublicKey, at: number, bytes: Uint8Array) {
  const o = new Uint8Array(4);
  new DataView(o.buffer).setUint32(0, at, true);
  return ix(c, [m(buffer), m(authority, false, true)], concat(Uint8Array.of(9), o, bytes));
}
export const closeBufferIx = (c: PoolConfig, authority: PublicKey, buffer: PublicKey) => ix(c, [m(buffer), m(authority, true, true)], Uint8Array.of(10));

/** Transact (No. 14). owner: create the recipient token account in the same transaction if it does not exist. */
export function transactIxs(c: PoolConfig, relayer: PublicKey, buffer: PublicKey, s: Statement, owner?: PublicKey): TransactionInstruction[] {
  const [n1, b1] = nullifierAddress(c, s.nf1), [n2, b2] = nullifierAddress(c, s.nf2), o = orderAddresses(c.programId, digestBytes(s.nf1));
  const keys = [m(c.pool), m(c.tree), m(buffer), m(relayer, true, true), m(n1), m(n2), m(SystemProgram.programId, false)];
  if (s.amount + s.fee > 0n) {
    keys.push(m(vaultAddress(c, s.asset)));
    if (s.asset !== SOL) keys.push(m(getAssociatedTokenAddressSync(mintOf(c, s.asset), relayer)), m(TOKEN_PROGRAM_ID, false));
  }
  if (s.action === 1) keys.push(m(new PublicKey(s.recipient)));
  if (s.action === 2) keys.push(m(o.order), m(o.orderToken), m(mintOf(c, s.asset), false));
  const run = ix(c, keys, transactData(s, { nf1: b1, nf2: b2, order: o.orderBump, token: o.tokenBump }));
  return owner ? [createAssociatedTokenAccountIdempotentInstruction(relayer, new PublicKey(s.recipient), owner, mintOf(c, s.asset)), run] : [run];
}
/** Taking a coin out (No. 18). The token account of the new wallet is created here, the relayer pays its rent. */
export function takeIxs(c: PoolConfig, relayer: PublicKey, buffer: PublicKey, s: Statement, owner: PublicKey, mint: PublicKey, t22: boolean): TransactionInstruction[] {
  if (s.asset < FIRST_WIDE) throw new Error("not a coin");
  return [createAssociatedTokenAccountIdempotentInstruction(relayer, new PublicKey(s.recipient), owner, mint, coinProgram(t22)), takeIx(c, { relayer, buffer, mint, t22, nullifiers: [nullifierAddress(c, s.nf1), nullifierAddress(c, s.nf2)], s })];
}
/** Opening a dark order (No. 19). */
export const limitIxs = (c: PoolConfig, relayer: PublicKey, buffer: PublicKey, s: Statement, mint: PublicKey): TransactionInstruction[] => [openLimitIx(c, { relayer, buffer, mint, nullifiers: [nullifierAddress(c, s.nf1), nullifierAddress(c, s.nf2)], s })];
export const TRANSACT_UNITS = 1_400_000;
