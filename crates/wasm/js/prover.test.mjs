// The prover wrapper by SPEC.md, without Rust code: notes, tree and context are built here from scratch.
//   node --test crates/wasm/js/prover.test.mjs
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadProver } from "./prover.mjs";

const p = await loadProver(readFileSync(new URL("./zqash_prover.wasm", import.meta.url)));
const words = (...w) => { const b = new Uint8Array(32), v = new DataView(b.buffer); w.forEach((x, i) => v.setUint32(i * 4, x, true)); return b; };
const toWords = (d) => { const v = new DataView(d.buffer, d.byteOffset, 32); return Array.from({ length: 8 }, (_, i) => v.getUint32(i * 4, true)); };
const secret = () => words(...Array.from({ length: 8 }, () => randomBytes(4).readUInt32LE() % 2130706433));
const limbs = (a) => [0n, 16n, 32n, 48n].map((s) => Number((a >> s) & 0xffffn));
const C = p.hashPair;
const partialOf = (sk, rho) => C(C(sk, words(0x5a510002)), rho);
const cmOf = (partial, asset, amount) => C(partial, words(asset, ...limbs(amount), 0x5a510003));
const nfOf = (sk, index) => C(sk, words(0x5a510001, index));

/** A tree with one note in leaf `index`, the rest is empty. */
function single(cm, index) {
  let zero = words(), node = cm;
  const path = [];
  for (let l = 0; l < 24; l++) {
    path.push(zero);
    node = (index >> l) & 1 ? C(zero, node) : C(node, zero);
    zero = C(zero, zero);
  }
  return { path, root: node };
}
function statement() {
  const note = { sk: secret(), rho: secret(), amount: 5_000_000_123n, index: 6 };
  const { path, root } = single(cmOf(partialOf(note.sk, note.rho), 1, note.amount), note.index);
  const dummy = { sk: secret(), rho: secret(), amount: 0n, index: 0, path: path.map(() => words()) };
  const total = 2_000_000_000n;
  const outputs = [{ partial: secret(), amount: note.amount - total }, { partial: secret(), amount: 0n }];
  const context = createHash("sha256").update(randomBytes(40)).digest();
  const publics = [
    ...toWords(nfOf(note.sk, note.index)), ...toWords(nfOf(dummy.sk, 0)), ...toWords(root),
    ...outputs.flatMap((o) => toWords(cmOf(o.partial, 1, o.amount))),
    1, ...limbs(total), ...Array.from({ length: 16 }, (_, i) => context.readUInt16LE(i * 2)),
  ];
  return { publics, asset: 1, inputs: [{ ...note, path }, dummy], outputs };
}

for (const params of [1, 2, 3]) {
  test(`set ${params}: prove and verify`, () => {
    const s = statement();
    const proof = p.prove({ params, ...s });
    assert.equal(p.verify({ params, publics: s.publics, proof }), 0);
    const bad = proof.slice();
    bad[bad.length >> 1] ^= 1;
    assert.notEqual(p.verify({ params, publics: s.publics, proof: bad }), 0);
    const publics = [...s.publics];
    publics[41] ^= 1;
    assert.notEqual(p.verify({ params, publics, proof }), 0);
    for (const other of [1, 2, 3]) if (other !== params) assert.notEqual(p.verify({ params: other, publics: s.publics, proof }), 0);
    console.log(`set ${params}: ${proof.length} bytes, memory ${p.memoryBytes() >> 20} MB`);
  });
}
test("a wrong witness gives an error, not a proof", () => {
  const s = statement();
  s.outputs[0].amount += 1n;
  assert.throws(() => p.prove(s), /witness/);
  const t = statement();
  t.inputs[0].path[3] = secret();
  assert.throws(() => p.prove(t), /witness/);
  assert.throws(() => p.prove({ ...statement(), params: 77 }), /parameter/);
});
