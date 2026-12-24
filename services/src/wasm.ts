import { readFileSync } from "node:fs";
import { loadProver } from "../../crates/wasm/js/prover.mjs";
import { env } from "./config.ts";

/** Prover and verifier: the same code as in the browser and in the program. */
export const loadWasm = () => loadProver(readFileSync(env("ZQASH_WASM", new URL("../../crates/wasm/js/zqash_prover.wasm", import.meta.url).pathname)));
