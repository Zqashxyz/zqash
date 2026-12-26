// Drops: money somebody else puts into the hidden account (SPEC.md, section 12).
// The address has two halves. `owner` lets a sender build a note only the account can spend. `cipher` seals the note so that the account finds it.
// `cipher` is separate from the key of all other notes: whoever holds the address reads its own drops and nothing else.
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58 } from "@scure/base";
import { P, concat, digestBytes, equal, readDigest, u64le, utf8, view, type Digest } from "./bytes.ts";
import type { AccountKey, Scope } from "./keys.ts";
import { NoteKind, encryptNote, ownerOf } from "./note.ts";
import { compress } from "./poseidon2.ts";

export interface DropAddress {
  owner: Digest;
  cipher: Uint8Array;
}
const PREFIX = "zqd1", TAG = utf8("zqash-drop-address/1");
/** The pool and the network are inside the checksum: an address of another pool does not pass, money sent there would be lost. */
const checksum = (s: Scope, body: Uint8Array) => sha256(concat(TAG, s.cluster, s.pool, body)).slice(0, 4);

export function dropAddress(key: AccountKey, s: Scope, n: 0 | 1 = 0): string {
  const d = key.dropKeys(s, n), body = concat(digestBytes(ownerOf(d.sk)), d.cipher);
  return PREFIX + base58.encode(concat(body, checksum(s, body)));
}
export function parseDropAddress(text: string, s: Scope): DropAddress {
  try {
    if (!text.startsWith(PREFIX) || text.length > 110) throw new Error();
    const b = base58.decode(text.slice(PREFIX.length)), body = b.slice(0, 64);
    if (b.length !== 68 || !equal(b.slice(64), checksum(s, body))) throw new Error();
    return { owner: readDigest(body.slice(0, 32)), cipher: body.slice(32) };
  } catch {
    throw new Error("drop address is not valid");
  }
}
/** Randomness of a drop. Known to the sender, and that is fine: spending and the spent mark need `sk`. */
export function dropRho(cipher: Uint8Array, number: bigint): Digest {
  const b = view(hkdf(sha256, cipher, utf8("zqash/drop/v1"), concat(utf8("rho"), u64le(number)), 64));
  return Array.from({ length: 8 }, (_, i) => Number(b.getBigUint64(i * 8, true) % BigInt(P)));
}
export const dropPartial = (a: DropAddress, number: bigint) => compress(a.owner, dropRho(a.cipher, number));
/** What a sender puts into a deposit. The same number always gives the same `partial`: a repeated payout is recognized in the pool. */
export const sealDrop = (a: DropAddress, asset: number, amount: bigint, number: bigint) => ({
  partial: dropPartial(a, number),
  ct: encryptNote(a.cipher, { asset, kind: NoteKind.drop, tag: 0, amount, number }),
});
