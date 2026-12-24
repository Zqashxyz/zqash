import { ZERO, digestBytes, readDigest, type Digest } from "./bytes.ts";
import { compress } from "./poseidon2.ts";

export const DEPTH = 24;
const ZEROS: Digest[] = [ZERO];
for (let i = 0; i < DEPTH; i++) ZEROS.push(compress(ZEROS[i]!, ZEROS[i]!));

/** The pool tree in the browser. Paths are computed here: we do not tell the server which note is ours. */
export class Tree {
  #levels: Digest[][] = Array.from({ length: DEPTH + 1 }, () => []);
  get size() {
    return this.#levels[0]!.length;
  }
  append(leaf: Digest) {
    let i = this.size, h = leaf;
    if (i >= 2 ** DEPTH) throw new Error("the tree is full");
    for (let l = 0; l <= DEPTH; l++) {
      this.#levels[l]![i] = h;
      if (l === DEPTH) break;
      const row = this.#levels[l]!;
      h = i & 1 ? compress(row[i - 1]!, h) : compress(h, ZEROS[l]!);
      i >>= 1;
    }
  }
  get root(): Digest {
    return this.#levels[DEPTH]![0] ?? ZEROS[DEPTH]!;
  }
  leaf = (i: number) => this.#levels[0]![i];
  path(index: number): Digest[] {
    if (index >= this.size) throw new Error("no such leaf");
    return Array.from({ length: DEPTH }, (_, l) => this.#levels[l]![(index >> l) ^ 1] ?? ZEROS[l]!);
  }
  toBytes(): Uint8Array {
    const b = new Uint8Array(this.size * 32);
    this.#levels[0]!.forEach((d, i) => b.set(digestBytes(d), i * 32));
    return b;
  }
  /** count: how many leaves match the saved state, the extra ones are dropped. */
  static fromBytes(b: Uint8Array, count = b.length / 32): Tree {
    if (b.length < count * 32) throw new Error("tree: leaves are missing");
    const t = new Tree();
    for (let i = 0; i < count; i++) t.append(readDigest(b.subarray(i * 32, i * 32 + 32)));
    return t;
  }
}
