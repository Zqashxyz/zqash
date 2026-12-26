declare module "*/prover.mjs" {
  export function loadProver(source: Response | BufferSource | WebAssembly.Module): Promise<{ prove(job: object): Uint8Array; memoryBytes(): number }>;
}
declare const __DROPS__: boolean;
declare const __BAGS__: boolean;
declare const __ORDERS__: boolean;
declare const __PERPS__: boolean;
declare const __SUPPLY__: boolean;
