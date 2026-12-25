declare module "*/prover.mjs" {
  export function loadProver(source: Response | BufferSource | WebAssembly.Module): Promise<{ prove(job: object): Uint8Array; memoryBytes(): number }>;
}
declare const __DROPS__: boolean;
