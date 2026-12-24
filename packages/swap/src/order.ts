import { PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

const s = new TextEncoder();
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

/** The pool program sets the instruction numbers. */
export interface OrderProgram {
  programId: PublicKey;
  takeTag: number;
  settleTag: number;
  refundTag: number;
}

export function orderAddresses(programId: PublicKey, nullifier: Uint8Array) {
  const [order, orderBump] = PublicKey.findProgramAddressSync([s.encode("order"), nullifier], programId);
  const [orderToken, tokenBump] = PublicKey.findProgramAddressSync([s.encode("order_token"), order.toBytes()], programId);
  return { order, orderBump, orderToken, tokenBump };
}

export function takeIx(p: OrderProgram, a: { nullifier: Uint8Array; filler: PublicKey; fillerToken: PublicKey; rentPayer: PublicKey }) {
  const o = orderAddresses(p.programId, a.nullifier);
  return new TransactionInstruction({
    programId: p.programId,
    keys: [w(o.order), w(a.filler, true), w(o.orderToken), w(a.fillerToken), w(a.rentPayer), r(SYSVAR_INSTRUCTIONS_PUBKEY), r(TOKEN_PROGRAM_ID)],
    data: Buffer.from([p.takeTag, o.orderBump]),
  });
}

/** exact: exactly this much from the money of the filler. keep: all swap proceeds except this amount. */
export type Pay = { exact: bigint } | { keep: bigint };

export function settleIx(p: OrderProgram, a: { nullifier: Uint8Array; filler: PublicKey; recipient: PublicKey; rentPayer: PublicKey; solVault: PublicKey; pay: Pay; extra?: AccountMeta[] }) {
  const o = orderAddresses(p.programId, a.nullifier);
  const [mode, v] = "exact" in a.pay ? [0, a.pay.exact] : [1, a.pay.keep];
  return new TransactionInstruction({
    programId: p.programId,
    keys: [w(o.order), w(a.filler, true), w(a.recipient), w(a.rentPayer), w(a.solVault), r(SystemProgram.programId), ...(a.extra ?? [])],
    data: Buffer.concat([Buffer.from([p.settleTag, mode!]), u64(v!)]),
  });
}

export function refundIx(p: OrderProgram, a: { nullifier: Uint8Array; vault: PublicKey; rentPayer: PublicKey; extra?: AccountMeta[] }) {
  const o = orderAddresses(p.programId, a.nullifier);
  return new TransactionInstruction({
    programId: p.programId,
    keys: [w(o.order), w(o.orderToken), w(a.vault), w(a.rentPayer), r(TOKEN_PROGRAM_ID), ...(a.extra ?? [])],
    data: Buffer.from([p.refundTag, o.orderBump]),
  });
}

/** Order state from its account. null: no order (filled or refunded, pool events tell which). */
export function decodeOrder(d: Uint8Array) {
  if (d.length !== 224 || new TextDecoder().decode(d.subarray(0, 8)) !== "ZQORDER1") return null;
  const v = new DataView(d.buffer, d.byteOffset, d.length);
  return {
    outKind: d[9]!,
    amountIn: v.getBigUint64(16, true),
    minOut: v.getBigUint64(24, true),
    deadline: v.getBigInt64(32, true),
    recipient: d.slice(40, 72),
    refundPartial: d.slice(72, 104),
    rentPayer: new PublicKey(d.slice(104, 136)),
    vault: new PublicKey(d.slice(136, 168)),
    nullifier: d.slice(168, 200),
  };
}
