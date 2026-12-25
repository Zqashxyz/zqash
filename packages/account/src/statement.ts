import { sha256 } from "@noble/hashes/sha2.js";
import { concat, digestBytes, u64le, utf8, view, type Digest } from "./bytes.ts";
import type { LimitTerms, OrderTerms } from "./events.ts";
import { encodeLimit } from "./limits.ts";
import { BAGS, FIRST_WIDE, ORDERS } from "./wide.ts";

export const Action = { transfer: 0, exit: 1, order: 2, limit: 3 } as const;

export interface WitnessInput {
  sk: Digest;
  rho: Digest;
  amount: bigint;
  index: number;
  path: Digest[];
}
export interface WitnessOutput {
  partial: Digest;
  amount: bigint;
}
/** Everything for the proof, SPEC.md section 4. Lives only in the browser. */
export interface Witness {
  asset: number;
  inputs: [WitnessInput, WitnessInput];
  outputs: [WitnessOutput, WitnessOutput];
}
/** The public part: exactly this goes to the relayer. */
export interface Statement {
  program: Uint8Array;
  pool: Uint8Array;
  cluster: Uint8Array;
  params: number;
  action: number;
  asset: number;
  amount: bigint;
  fee: bigint;
  recipient: Uint8Array;
  relayer: Uint8Array;
  rootSeq: bigint;
  root: Digest;
  nf1: Digest;
  nf2: Digest;
  cm1: Digest;
  cm2: Digest;
  ct1: Uint8Array;
  ct2: Uint8Array;
  order?: { terms: OrderTerms; refundCt: Uint8Array; outCt: Uint8Array };
  /** action 3 */
  limit?: LimitTerms;
}

export function encodeOrderTerms(t: OrderTerms): Uint8Array {
  return concat(Uint8Array.of(t.outKind), u64le(t.amountIn), u64le(t.minOut), u64le(BigInt.asUintN(64, t.deadline)), t.recipient, t.refundPartial);
}
export function contextHash(s: Statement): Uint8Array {
  const ext = s.order ? [encodeOrderTerms(s.order.terms), s.order.refundCt, s.order.outCt] : ORDERS && s.limit ? [encodeLimit(s.limit)] : [];
  // A number wider than a byte has its own tag: the two forms cannot be read as one another.
  const wide = BAGS && s.asset >= FIRST_WIDE, asset = wide ? Uint8Array.of(s.asset, s.asset >> 8, s.asset >> 16, s.asset >> 24) : Uint8Array.of(s.asset);
  return sha256(concat(utf8(wide ? "zqash/transact/v2" : "zqash/transact/v1"), s.program, s.pool, s.cluster, Uint8Array.of(s.params, s.action), asset, u64le(s.amount), u64le(s.fee), s.recipient, s.relayer, s.ct1, s.ct2, ...ext));
}
const words = (b: Uint8Array) => Array.from({ length: b.length / 2 }, (_, i) => view(b).getUint16(i * 2, true));
/** 61 public values in the order of SPEC.md. */
export function publicValues(s: Statement): number[] {
  const total = s.amount + s.fee;
  return [...s.nf1, ...s.nf2, ...s.root, ...s.cm1, ...s.cm2, total === 0n ? 0 : s.asset, ...words(u64le(total)), ...words(contextHash(s))];
}
/** Transact instruction data (No. 14), SPEC.md section 8. */
export function transactData(s: Statement, bumps: { nf1: number; nf2: number; order?: number; token?: number }): Uint8Array {
  const head = [Uint8Array.of(14, s.params, s.action, s.asset, bumps.nf1, bumps.nf2), u64le(s.amount), u64le(s.fee), u64le(s.rootSeq), ...[s.nf1, s.nf2, s.cm1, s.cm2].map(digestBytes), s.ct1, s.ct2];
  if (!s.order) return concat(...head);
  return concat(...head, Uint8Array.of(bumps.order!, bumps.token!), encodeOrderTerms(s.order.terms), s.order.refundCt, s.order.outCt);
}
