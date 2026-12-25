// Dark orders: a hidden coin is sold at the target of its owner (SPEC.md, section 14). Terms, secrets and instructions.
import { PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { bagAddress, bagVault, coinProgram } from "./bags.ts";
import { concat, digestBytes, equal, randomBytes, readDigest, u64le, utf8, view, type Digest } from "./bytes.ts";
import type { LimitTerms } from "./events.ts";
import { cancelSecret, type AccountKey, type Scope } from "./keys.ts";
import { SOL, deriveNote } from "./note.ts";
import type { RawAccount } from "./ports.ts";
import { vaultAddress, type PoolConfig } from "./solana.ts";
import type { Statement } from "./statement.ts";
import { FIRST_WIDE, ORDERS, type CoinInfo } from "./wide.ts";

export const MAX_PARTS = 4;
export const SEALED_LEN = 96;
export const MAX_ORDER_LIFE = 7 * 86_400;
/** One part: so many coins for at least so much SOL. */
export interface LimitPart {
  amount: bigint;
  minOut: bigint;
}
/** What only the owner has. On chain it lies encrypted, so the key file alone brings the order back on any device. */
export interface LimitSecret {
  /** the return note; the proceeds notes are the next numbers */
  number: bigint;
  minOuts: bigint[];
  /** what the whole order was worth when it was placed, lamports. 0: nobody knew */
  worth: bigint;
}
/** What the filler has to know to sell a part. */
export interface Target {
  minOut: bigint;
  partial: Uint8Array;
}
const AAD = ORDERS ? utf8("zqash/limit/v1") : new Uint8Array(), U64 = (1n << 64n) - 1n;
export const proceedsNumber = (number: bigint, part: number) => (number + 1n + BigInt(part)) & U64;

export function sealLimit(cipher: Uint8Array, s: LimitSecret): Uint8Array {
  const p = new Uint8Array(56), nonce = randomBytes(24);
  p.set([1, s.minOuts.length]);
  p.set(u64le(s.number), 8);
  s.minOuts.forEach((x, i) => p.set(u64le(x), 16 + i * 8));
  p.set(u64le(s.worth), 48);
  return concat(nonce, xchacha20poly1305(cipher, nonce, AAD).encrypt(p));
}
/** null: somebody else's. */
export function openLimit(cipher: Uint8Array, sealed: Uint8Array): LimitSecret | null {
  let p: Uint8Array;
  try {
    p = xchacha20poly1305(cipher, sealed.subarray(0, 24), AAD).decrypt(sealed.subarray(24));
  } catch {
    return null;
  }
  const v = view(p);
  if (p[0] !== 1 || !p[1] || p[1] > MAX_PARTS) return null;
  return { number: v.getBigUint64(8, true), minOuts: Array.from({ length: p[1] }, (_, i) => v.getBigUint64(16 + i * 8, true)), worth: v.getBigUint64(48, true) };
}
/** The partial is secret and random until the sale, so nobody can guess the price from the hash. */
export const targetHash = (t: Target) => sha256(concat(utf8(ORDERS ? "zqash/target/v1" : ""), u64le(t.minOut), t.partial));
export const cancelHash = (secret: Uint8Array) => sha256(concat(utf8(ORDERS ? "zqash/cancel/v1" : ""), secret));

export const limitTargets = (key: AccountKey, s: Scope, x: LimitSecret): Target[] => x.minOuts.map((minOut, i) => ({ minOut, partial: digestBytes(deriveNote(key, s, proceedsNumber(x.number, i)).partial) }));
export function makeLimit(key: AccountKey, s: Scope, parts: LimitPart[], x: LimitSecret, deadline: bigint): LimitTerms {
  return {
    deadline, refundPartial: digestBytes(deriveNote(key, s, x.number).partial), cancel: cancelHash(cancelSecret(key, s, x.number)),
    parts: limitTargets(key, s, x).map((t, i) => ({ amount: parts[i]!.amount, target: targetHash(t) })), sealed: sealLimit(key.noteCipherKey(s), x),
  };
}
/** 329 bytes, the same order as in program/src/orders.rs. */
export const encodeLimit = (t: LimitTerms): Uint8Array =>
  concat(Uint8Array.of(t.parts.length), u64le(BigInt.asUintN(64, t.deadline)), t.refundPartial, t.cancel, ...Array.from({ length: MAX_PARTS }, (_, i) => (t.parts[i] ? concat(u64le(t.parts[i].amount), t.parts[i].target) : new Uint8Array(40))), t.sealed);

/** The filler was given true targets: they match what the owner bound by the proof, and the program will take the note. */
export function targetsMatch(t: Pick<LimitTerms, "parts">, targets: Target[]): boolean {
  try {
    targets.forEach((x) => readDigest(x.partial));
  } catch {
    return false;
  }
  return targets.length === t.parts.length && t.parts.every((p, i) => equal(p.target, targetHash(targets[i]!)));
}

export const limitAddress = (c: PoolConfig, nf1: Uint8Array) => PublicKey.findProgramAddressSync([utf8("bag_order"), nf1], c.programId);
export interface LimitAccount {
  rentPayer: PublicKey;
  cancel: Uint8Array;
  deadline: bigint;
  left: bigint;
  number: number;
  /** amount 0: sold */
  parts: { amount: bigint; target: Uint8Array }[];
}
/** null: the order does not exist, or it has ended. */
export function readLimit(a: RawAccount | null | undefined, c: PoolConfig): LimitAccount | null {
  if (!a || a.owner !== c.programId.toBase58() || a.data.length !== 392 || !equal(a.data.slice(8, 40), c.pool.toBytes())) return null;
  const d = a.data, v = view(d);
  return {
    rentPayer: new PublicKey(d.slice(104, 136)), cancel: d.slice(168, 200), deadline: v.getBigInt64(200, true), left: v.getBigUint64(208, true), number: v.getUint32(224, true),
    parts: Array.from({ length: d[230]! }, (_, i) => ({ amount: v.getBigUint64(232 + i * 40, true), target: d.slice(240 + i * 40, 272 + i * 40) })),
  };
}
export const ordersOpen = (pool: Uint8Array) => (pool[248]! & 2) !== 0 && pool[237] === 0;
/** How much more SOL the pool can take: a sale above it waits. */
export const poolRoom = (pool: Uint8Array) => {
  const v = view(pool), left = v.getBigUint64(296, true) - v.getBigUint64(288, true);
  return left > 0n ? left : 0n;
};

const k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const ix = (c: PoolConfig, keys: ReturnType<typeof k>[], data: Uint8Array) => new TransactionInstruction({ programId: c.programId, keys, data: Buffer.from(data) });
/** No. 19. */
export function openLimitIx(c: PoolConfig, a: { relayer: PublicKey; buffer: PublicKey; mint: PublicKey; nullifiers: [[PublicKey, number], [PublicKey, number]]; s: Statement }) {
  const { s, nullifiers: [n1, n2] } = a, number = new Uint8Array(4), [order, bump] = limitAddress(c, digestBytes(s.nf1));
  if (!s.limit || s.asset < FIRST_WIDE) throw new Error("not an order");
  view(number).setUint32(0, s.asset, true);
  return ix(c, [k(c.pool, true), k(c.tree, true), k(a.buffer, true), k(a.relayer, true, true), k(n1[0], true), k(n2[0], true), k(SystemProgram.programId), k(bagAddress(c, a.mint), true), k(order, true)],
    concat(Uint8Array.of(19, s.params), number, Uint8Array.of(n1[1], n2[1], bump), u64le(s.amount), u64le(s.rootSeq), ...[s.nf1, s.nf2, s.cm1, s.cm2].map(digestBytes), s.ct1, s.ct2, encodeLimit(s.limit)));
}
interface Sale {
  nf1: Uint8Array;
  coin: CoinInfo;
  filler: PublicKey;
  rentPayer: PublicKey;
}
/** No. 20: the coins of one part, only together with No. 21 in the same transaction. */
export function takePartIx(c: PoolConfig, a: Sale & { fillerToken: PublicKey; part: number }) {
  const mint = new PublicKey(a.coin.mint), bag = bagAddress(c, mint);
  return ix(c, [k(limitAddress(c, a.nf1)[0], true), k(a.filler, true, true), k(bag, true), k(bagVault(c, bag), true), k(a.fillerToken, true), k(mint), k(c.pool), k(SYSVAR_INSTRUCTIONS_PUBKEY), k(coinProgram(a.coin.t22))], Uint8Array.of(20, a.part));
}
/** No. 21: all proceeds since No. 20 except `keep`, or exactly so much. */
export function settlePartIx(c: PoolConfig, a: Omit<Sale, "coin"> & { target: Target; pay: { exact: bigint } | { keep: bigint } }) {
  const [mode, v] = "exact" in a.pay ? [0, a.pay.exact] : [1, a.pay.keep];
  return ix(c, [k(limitAddress(c, a.nf1)[0], true), k(a.filler, true, true), k(a.rentPayer, true), k(vaultAddress(c, SOL), true), k(SystemProgram.programId), k(c.pool, true), k(c.tree, true)], concat(Uint8Array.of(21), u64le(a.target.minOut), a.target.partial, Uint8Array.of(mode!), u64le(v!)));
}
/** No. 22: with the secret of the owner at any time, without it only after the deadline. */
export const closeLimitIx = (c: PoolConfig, a: { nf1: Uint8Array; mint: PublicKey; rentPayer: PublicKey; secret?: Uint8Array }) =>
  ix(c, [k(limitAddress(c, a.nf1)[0], true), k(bagAddress(c, a.mint), true), k(a.rentPayer, true), k(c.pool, true), k(c.tree, true)], concat(Uint8Array.of(22), a.secret ?? new Uint8Array()));
export type { Digest };
