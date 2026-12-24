export const P = 2130706433;
/** 8 KoalaBear elements. */
export type Digest = readonly number[];
export const ZERO: Digest = [0, 0, 0, 0, 0, 0, 0, 0];

export const utf8 = (s: string) => new TextEncoder().encode(s);
export function concat(...a: Uint8Array[]): Uint8Array {
  const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of a) {
    o.set(x, at);
    at += x.length;
  }
  return o;
}
export function u64le(v: bigint): Uint8Array {
  if (v < 0n || v >> 64n) throw new Error("u64: out of range");
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}
export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.length);
export const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export function digestBytes(d: Digest): Uint8Array {
  const b = new Uint8Array(32);
  d.forEach((x, i) => view(b).setUint32(i * 4, x, true));
  return b;
}
/** Non-canonical bytes are rejected, as in the program. */
export function readDigest(b: Uint8Array): Digest {
  if (b.length !== 32) throw new Error("digest: 32 bytes required");
  return Array.from({ length: 8 }, (_, i) => {
    const x = view(b).getUint32(i * 4, true);
    if (x >= P) throw new Error("digest: non-canonical bytes");
    return x;
  });
}
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function unhex(s: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/.test(s)) throw new Error("hex: bad string");
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}
export function base64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
export const unbase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
