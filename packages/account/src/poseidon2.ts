import { P, type Digest } from "./bytes.ts";
import { DIAG, RC_EXT, RC_INT } from "./poseidon2-constants.ts";

/** a * b mod P without BigInt: both are below 2^31. */
const mul = (a: number, b: number) => (((a * (b >>> 16)) % P) * 65536 + a * (b & 0xffff)) % P;
const cube = (x: number) => mul(mul(x, x), x);

function external(s: number[]) {
  for (let c = 0; c < 16; c += 4) {
    const [a, b, d, e] = [s[c]!, s[c + 1]!, s[c + 2]!, s[c + 3]!];
    const t0 = a + b, t1 = d + e, t2 = t0 + t1, t3 = t2 + b, t4 = t2 + e;
    s[c + 3] = t4 + 2 * a;
    s[c + 1] = t3 + 2 * d;
    s[c] = t3 + t0;
    s[c + 2] = t4 + t1;
  }
  for (let k = 0; k < 4; k++) {
    const t = s[k]! + s[k + 4]! + s[k + 8]! + s[k + 12]!;
    for (let j = k; j < 16; j += 4) s[j] = (s[j]! + t) % P;
  }
}
function full(s: number[], rc: number[]) {
  for (let i = 0; i < 16; i++) s[i] = cube((s[i]! + rc[i]!) % P);
  external(s);
}
function permute(s: number[]) {
  external(s);
  for (let r = 0; r < 4; r++) full(s, RC_EXT[r]!);
  for (const rc of RC_INT) {
    const x = cube((s[0]! + rc) % P);
    let sum = x;
    for (let i = 1; i < 16; i++) sum += s[i]!;
    s[0] = (sum + mul(x, DIAG[0]!)) % P;
    for (let i = 1; i < 16; i++) s[i] = (sum + mul(s[i]!, DIAG[i]!)) % P;
  }
  for (let r = 4; r < 8; r++) full(s, RC_EXT[r]!);
}

/** C(L, R) from SPEC.md, section 1. */
export function compress(l: Digest, r: Digest): Digest {
  const s = [...l, ...r];
  if (s.length !== 16) throw new Error("compress: 8 + 8 elements required");
  permute(s);
  return l.map((x, i) => (s[i]! + x) % P);
}
