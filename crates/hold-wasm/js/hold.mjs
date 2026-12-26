// Wrapper over zqash_hold.wasm. In the browser run it in a Web Worker and close the worker after the proof: the memory with secrets goes away with it.
const PUBLICS = 71, NOTES = 4, DEPTH = 24, SPENT_DEPTH = 31, MAX_PROOF = 1 << 20;
const ERRORS = { [-1]: "bad input", [-3]: "witness does not match the statement" };

/** source: bytes or WebAssembly.Module */
export async function loadHold(source) {
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  let x = new WebAssembly.Instance(module).exports;
  const mem = (at, n) => new Uint8Array(x.memory.buffer, at, n);
  function put(publics) {
    if (publics.length !== PUBLICS) throw new Error("hold: bad input");
    const v = new DataView(x.memory.buffer, x.input(), 4 * PUBLICS);
    publics.forEach((n, i) => v.setUint32(i * 4, n, true));
  }
  /** notes: 4 x { sk, rho, amount: bigint, index: number, path: 24 x 32 bytes, spent: 31 x 32 bytes } */
  function prove({ publics, notes }) {
    if (notes.length !== NOTES) throw new Error("hold: bad input");
    put(publics);
    const b = mem(x.input() + 4 * PUBLICS, x.input_len() - 4 * PUBLICS), v = new DataView(b.buffer, b.byteOffset, b.length);
    crypto.getRandomValues(b.subarray(0, 32));
    let at = 32;
    const dig = (d) => {
      if (d.length !== 32) throw new Error("hold: bad digest");
      b.set(d, at);
      at += 32;
    };
    for (const n of notes) {
      if (n.path.length !== DEPTH || n.spent.length !== SPENT_DEPTH) throw new Error("hold: bad path");
      dig(n.sk);
      dig(n.rho);
      v.setBigUint64(at, n.amount, true);
      v.setUint32(at + 8, n.index, true);
      v.setUint32(at + 12, 0, true);
      at += 16;
      n.path.forEach(dig);
      n.spent.forEach(dig);
    }
    const n = x.run_prover();
    if (n < 0) throw new Error("hold: " + ERRORS[n]);
    return mem(x.output(), n).slice();
  }
  /** Any bytes at all: a proof that makes the code stop is just a wrong one, and the next call gets a clean copy. */
  function verify({ publics, proof }) {
    if (publics.length !== PUBLICS || !proof.length || proof.length > MAX_PROOF) return false;
    try {
      put(publics);
      mem(x.reserve(proof.length), proof.length).set(proof);
      return x.verify() === 0;
    } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      x = new WebAssembly.Instance(module).exports;
      return false;
    }
  }
  return { prove, verify, memoryBytes: () => x.memory.buffer.byteLength };
}
