import { CT_LEN } from "./note.ts";
import { BAGS, ORDERS, type CoinInfo } from "./wide.ts";
import { readDigest, view, type Digest } from "./bytes.ts";

/** Program events, SPEC.md section 9. Addresses and nullifiers are raw 32 bytes. */
interface Base {
  pool: Uint8Array;
}
interface Leaves {
  index: number;
  rootSeq: bigint;
  root: Digest;
}
export interface DepositEvent extends Base, Leaves {
  type: "deposit";
  asset: number;
  amount: bigint;
  fee: bigint;
  depositor: Uint8Array;
  cm: Digest;
  ct: Uint8Array;
  /** Asset numbers from 256: the coin itself, added by the indexer. The fee of such a deposit is in SOL. */
  coin?: CoinInfo;
}
export interface OrderTerms {
  outKind: number;
  amountIn: bigint;
  minOut: bigint;
  deadline: bigint;
  recipient: Uint8Array;
  refundPartial: Uint8Array;
}
/** A dark order (limits.ts). The targets are hashes: a price is public only once it is reached. */
export interface LimitTerms {
  deadline: bigint;
  refundPartial: Uint8Array;
  cancel: Uint8Array;
  parts: { amount: bigint; target: Uint8Array }[];
  sealed: Uint8Array;
}
export interface TransactEvent extends Base, Leaves {
  type: "transact";
  action: number;
  asset: number;
  amount: bigint;
  fee: bigint;
  recipient: Uint8Array;
  nf1: Uint8Array;
  nf2: Uint8Array;
  cm1: Digest;
  cm2: Digest;
  ct1: Uint8Array;
  ct2: Uint8Array;
  order?: { terms: OrderTerms; refundCt: Uint8Array; outCt: Uint8Array };
  /** action 3 */
  limit?: LimitTerms;
  coin?: CoinInfo;
}
export interface SettledEvent extends Base {
  type: "settled";
  nf1: Uint8Array;
  outKind: number;
  amountOut: bigint;
  leaf?: Leaves & { cm: Digest };
}
export interface RefundedEvent extends Base, Leaves {
  type: "refunded";
  nf1: Uint8Array;
  asset: number;
  amount: bigint;
  cm: Digest;
}
/** One part of a dark order is sold. */
export interface SoldEvent extends Base, Leaves {
  type: "sold";
  nf1: Uint8Array;
  part: number;
  amountIn: bigint;
  amountOut: bigint;
  minOut: bigint;
  cm: Digest;
}
/** A dark order has ended, the unsold coins are a note of the owner again. */
export interface ClosedEvent extends Base, Leaves {
  type: "closed";
  nf1: Uint8Array;
  /** false: the deadline has passed */
  cancelled: boolean;
  asset: number;
  amount: bigint;
  cm: Digest;
  coin?: CoinInfo;
}
export type PoolEvent = DepositEvent | TransactEvent | SettledEvent | RefundedEvent | SoldEvent | ClosedEvent;
/** An event together with the transaction it happened in. */
export interface SeenEvent {
  event: PoolEvent;
  signature: string;
  /** unix, seconds */
  time: number;
}

/** null: not our event. A truncated or long event is an error, not a skip. */
export function decodeEvent(d: Uint8Array): PoolEvent | null {
  if (d.length < 4 || d[0] !== 0x5a || d[1] !== 0x51 || d[2] !== 0x31) return null;
  let at = 4;
  const v = view(d);
  const take = (n: number) => {
    if (at + n > d.length) throw new Error("event is truncated");
    return d.slice(at, (at += n));
  };
  const u8 = () => take(1)[0]!;
  const u32 = () => view(take(4)).getUint32(0, true);
  const u64 = () => view(take(8)).getBigUint64(0, true);
  const b32 = () => take(32);
  const dig = () => readDigest(b32());
  const leaves = (): Leaves => ({ index: Number(u64()), rootSeq: u64(), root: dig() });
  const terms = (): OrderTerms => ({ outKind: u8(), amountIn: u64(), minOut: u64(), deadline: BigInt.asIntN(64, u64()), recipient: b32(), refundPartial: b32() });
  let e: PoolEvent;
  switch (v.getUint8(3)) {
    case 1:
      e = { type: "deposit", pool: b32(), ...leaves(), asset: u8(), amount: u64(), fee: u64(), depositor: b32(), cm: dig(), ct: take(CT_LEN) };
      break;
    case 2: {
      e = { type: "transact", pool: b32(), ...leaves(), action: u8(), asset: u8(), amount: u64(), fee: u64(), recipient: b32(), nf1: b32(), nf2: b32(), cm1: dig(), cm2: dig(), ct1: take(CT_LEN), ct2: take(CT_LEN) };
      if (e.action === 2) e.order = { terms: terms(), refundCt: take(CT_LEN), outCt: take(CT_LEN) };
      break;
    }
    case 3: {
      e = { type: "settled", pool: b32(), nf1: b32(), outKind: u8(), amountOut: u64() };
      if (e.outKind === 1) e.leaf = { ...leaves(), cm: dig() };
      break;
    }
    case 4:
      e = { type: "refunded", pool: b32(), nf1: b32(), asset: u8(), amount: u64(), ...leaves(), cm: dig() };
      break;
    // A coin goes in and out as the same two events, only its number is wider.
    case 6:
      if (!BAGS) return null;
      e = { type: "deposit", pool: b32(), ...leaves(), asset: u32(), amount: u64(), fee: u64(), depositor: b32(), cm: dig(), ct: take(CT_LEN) };
      break;
    case 7:
      if (!BAGS) return null;
      e = { type: "transact", pool: b32(), ...leaves(), action: u8(), asset: u32(), amount: u64(), fee: u64(), recipient: b32(), nf1: b32(), nf2: b32(), cm1: dig(), cm2: dig(), ct1: take(CT_LEN), ct2: take(CT_LEN) };
      break;
    // An order opens as an exit without a recipient.
    case 8: {
      if (!ORDERS) return null;
      const head = { type: "transact" as const, pool: b32(), ...leaves(), action: 3, asset: u32(), amount: u64(), fee: 0n, recipient: new Uint8Array(32), nf1: b32(), nf2: b32(), cm1: dig(), cm2: dig(), ct1: take(CT_LEN), ct2: take(CT_LEN) }, count = u8();
      e = { ...head, limit: { deadline: BigInt.asIntN(64, u64()), refundPartial: b32(), cancel: b32(), parts: [0, 1, 2, 3].map(() => ({ amount: u64(), target: b32() })).slice(0, count), sealed: take(96) } };
      break;
    }
    case 9:
      if (!ORDERS) return null;
      e = { type: "sold", pool: b32(), nf1: b32(), part: u8(), amountIn: u64(), amountOut: u64(), minOut: u64(), ...leaves(), cm: dig() };
      break;
    case 10:
      if (!ORDERS) return null;
      e = { type: "closed", pool: b32(), nf1: b32(), cancelled: u8() === 1, asset: u32(), amount: u64(), ...leaves(), cm: dig() };
      break;
    default:
      return null;
  }
  if (at !== d.length) throw new Error("event is longer than expected");
  return e;
}
