// One proof of holding, then the worker is closed: the memory with secrets goes away with it.
import { loadHold } from "../../../crates/hold-wasm/js/hold.mjs";
import { holdJob } from "../../../packages/account/src/index.ts";

onmessage = async (e: MessageEvent<{ module: WebAssembly.Module; ask: Parameters<typeof holdJob>[0] }>) => {
  try {
    const { job, tags } = holdJob(e.data.ask), proof = (await loadHold(e.data.module)).prove(job);
    postMessage({ proof, tags }, { transfer: [proof.buffer as ArrayBuffer] });
  } catch (x) {
    postMessage({ error: x instanceof Error ? x.message : "prover" });
  }
};
