// One proof, then the worker is closed: the memory with secrets goes away with it.
import { loadProver } from "../../../crates/wasm/js/prover.mjs";

onmessage = async (e: MessageEvent<{ module: WebAssembly.Module; job: object }>) => {
  try {
    const p = await loadProver(e.data.module);
    const proof = p.prove(e.data.job);
    postMessage({ proof }, { transfer: [proof.buffer as ArrayBuffer] });
  } catch (x) {
    postMessage({ error: x instanceof Error ? x.message : "prover" });
  }
};
