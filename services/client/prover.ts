import { digestBytes, publicValues, type Prover } from "../../packages/account/src/index.ts";

interface Wasm {
  prove(a: object): Uint8Array;
}
/** Account port over crates/wasm/js/prover.mjs. In the browser call it inside a Web Worker. */
export const wasmProver = (w: Wasm, params: number): Prover => ({
  params,
  prove: async (x, s) =>
    w.prove({
      params,
      publics: publicValues(s),
      asset: x.asset,
      inputs: x.inputs.map((i) => ({ sk: digestBytes(i.sk), rho: digestBytes(i.rho), amount: i.amount, index: i.index, path: i.path.map(digestBytes) })),
      outputs: x.outputs.map((o) => ({ partial: digestBytes(o.partial), amount: o.amount })),
    }),
});
