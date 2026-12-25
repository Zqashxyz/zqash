import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { concat, randomBytes, u64le, utf8, view, type Digest } from "./bytes.ts";
import { compress } from "./poseidon2.ts";
import type { AccountKey, Scope } from "./keys.ts";
import { BAGS } from "./wide.ts";

/** Asset numbers of the pool (SPEC.md, section 2). */
export const SOL = 1;
export const ZEC = 2;

export const NoteKind = { change: 0, deposit: 1, refund: 2, proceeds: 3, transfer: 4, drop: 5 } as const;
export const CT_LEN = 72;
const AAD = utf8("zqash/note/v1");

export function val(asset: number, amount: bigint): Digest {
  if (amount < 0n || amount >> 64n) throw new Error("amount outside u64");
  const part = (i: number) => Number((amount >> BigInt(16 * i)) & 0xffffn);
  return [asset, part(0), part(1), part(2), part(3), 0x5a510003, 0, 0];
}
export const ownerOf = (sk: Digest) => compress(sk, [0x5a510002, 0, 0, 0, 0, 0, 0, 0]);
export const partialOf = (sk: Digest, rho: Digest) => compress(ownerOf(sk), rho);
export const commitment = (partial: Digest, asset: number, amount: bigint) => compress(partial, val(asset, amount));
export const nullifier = (sk: Digest, index: number) => compress(sk, [0x5a510001, index, 0, 0, 0, 0, 0, 0]);

/** The note number is random, not a counter: two devices with one key will not take the same one. */
export const randomNoteNumber = () => view(randomBytes(8)).getBigUint64(0, true);

export interface NotePlain {
  asset: number;
  kind: number;
  /** fresh wallet number plus 1, 0: not about a wallet */
  tag: number;
  amount: bigint;
  number: bigint;
  /** 8 bytes at the discretion of the account: the change of an issue holds the ticket here (tickets.ts) */
  data?: Uint8Array;
}
export function encryptNote(key: Uint8Array, n: NotePlain): Uint8Array {
  const p = new Uint8Array(32), v = view(p);
  p.set([1, n.asset, n.kind, 0]);
  v.setUint32(4, n.tag, true);
  p.set(u64le(n.amount), 8);
  p.set(u64le(n.number), 16);
  if (n.data) p.set(n.data.subarray(0, 8), 24);
  // A coin number does not fit into the byte: 0 there, and the number in the free place.
  if (BAGS && n.asset > 255) (p[1] = 0), v.setUint32(24, n.asset, true);
  const nonce = randomBytes(24);
  return concat(nonce, xchacha20poly1305(key, nonce, AAD).encrypt(p));
}
/** null: a foreign note or a newer format. */
export function decryptNote(key: Uint8Array, ct: Uint8Array): NotePlain | null {
  if (ct.length !== CT_LEN) return null;
  let p: Uint8Array;
  try {
    p = xchacha20poly1305(key, ct.subarray(0, 24), AAD).decrypt(ct.subarray(24));
  } catch {
    return null;
  }
  if (p[0] !== 1) return null;
  const v = view(p), data = p.slice(24);
  const wide = BAGS && !p[1] ? v.getUint32(24, true) : 0;
  if (wide) data.fill(0);
  return { asset: wide || p[1]!, kind: p[2]!, tag: v.getUint32(4, true), amount: v.getBigUint64(8, true), number: v.getBigUint64(16, true), ...(data.some(Boolean) && { data }) };
}

/** Everything needed about the note with this number. */
export function deriveNote(key: AccountKey, s: Scope, number: bigint) {
  const { sk, rho } = key.noteSecrets(s, number);
  return { sk, rho, partial: partialOf(sk, rho) };
}
