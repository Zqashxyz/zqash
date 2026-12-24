// Wrapper over zqash_prover.wasm. Run it in a Web Worker: a proof takes the whole thread.
// Close the worker after the proof: the memory with secrets goes away with it.
const PUBLICS = 61;
const DEPTH = 24;
const ERRORS = { [-1]: "bad input", [-2]: "unknown parameter set", [-3]: "witness does not match the statement" };

/** source: Response, bytes or WebAssembly.Module */
export async function loadProver(source) {
  const { instance } = source instanceof Response ? await WebAssembly.instantiateStreaming(source) : await WebAssembly.instantiate(source).then((x) => (x.instance ? x : { instance: x }));
  const x = instance.exports;
  const mem = (at, n) => new Uint8Array(x.memory.buffer, at, n);

  /**
   * publics: 61 numbers (SPEC.md, section 4). Digest: Uint8Array(32).
   * inputs: 2 x { sk, rho, amount: bigint, index: number, path: 24 x Digest }
   * outputs: 2 x { partial, amount: bigint }
   * Returns the proof bytes for the buffer. A wrong witness gives an error, not an invalid proof.
   */
  function prove({ params = 2, publics, asset, inputs, outputs }) {
    if (publics.length !== PUBLICS || inputs.length !== 2 || outputs.length !== 2) throw new Error("prover: bad input");
    const b = new Uint8Array(x.input_len());
    const v = new DataView(b.buffer);
    crypto.getRandomValues(b.subarray(0, 32));
    let at = 32;
    const u32 = (n) => (v.setUint32(at, n, true), (at += 4));
    const u64 = (n) => (v.setBigUint64(at, n, true), (at += 8));
    const dig = (d) => {
      if (d.length !== 32) throw new Error("prover: bad digest");
      b.set(d, at);
      at += 32;
    };
    u32(params);
    publics.forEach(u32);
    u32(asset);
    for (const i of inputs) {
      if (i.path.length !== DEPTH) throw new Error("prover: bad path");
      dig(i.sk);
      dig(i.rho);
      u64(i.amount);
      u32(i.index);
      u32(0);
      i.path.forEach(dig);
    }
    for (const o of outputs) {
      dig(o.partial);
      u64(o.amount);
    }
    mem(x.input(), b.length).set(b);
    b.fill(0);
    const n = x.run_prover();
    if (n < 0) throw new Error("prover: " + ERRORS[n]);
    return mem(x.output(), n * 4).slice();
  }

  /** Verification by the same code as in the program. Returns 0 or an error code (SPEC.md, section 10). */
  function verify({ params = 2, publics, proof }) {
    if (publics.length !== PUBLICS || proof.length % 4 !== 0 || proof.length > 1 << 18) return 1;
    mem(x.reserve(proof.length / 4), proof.length).set(proof);
    const v = new DataView(x.memory.buffer, x.input(), 4 + 4 * PUBLICS);
    [params, ...publics].forEach((n, i) => v.setUint32(i * 4, n, true));
    return x.verify();
  }

  /** C(left, right) from SPEC.md, section 1. */
  function hashPair(left, right) {
    const b = mem(x.input(), 64);
    b.set(left, 0);
    b.set(right, 32);
    if (x.hash_pair() !== 0) throw new Error("prover: non-canonical digest");
    return mem(x.input(), 32).slice();
  }
  return { prove, verify, hashPair, memoryBytes: () => x.memory.buffer.byteLength };
}
