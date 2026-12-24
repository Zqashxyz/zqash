import { PublicKey } from "@solana/web3.js";

export const ZEC_MINT = new PublicKey("A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS");
export const ZEC_DECIMALS = 8;
export const SOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");

export const OUT_ADDRESS = 0;
export const OUT_NOTE = 1;
export const MAX_LIFETIME = 3600;

/** Swap terms bound by the proof. */
export interface Terms {
  outKind: typeof OUT_ADDRESS | typeof OUT_NOTE;
  amountIn: bigint;
  minOut: bigint;
  /** unix, seconds */
  deadline: bigint;
  /** wallet address or partial commitment of a SOL note */
  recipient: Uint8Array;
  refundPartial: Uint8Array;
}

/** 89 bytes, same order as Terms::read in order/src/lib.rs. */
export function encodeTerms(t: Terms): Uint8Array {
  if (t.recipient.length !== 32 || t.refundPartial.length !== 32) throw new Error("terms: 32 bytes required");
  const b = new Uint8Array(89);
  const v = new DataView(b.buffer);
  b[0] = t.outKind;
  v.setBigUint64(1, t.amountIn, true);
  v.setBigUint64(9, t.minOut, true);
  v.setBigInt64(17, t.deadline, true);
  b.set(t.recipient, 25);
  b.set(t.refundPartial, 57);
  return b;
}
