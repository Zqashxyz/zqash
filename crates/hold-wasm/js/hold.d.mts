export interface HoldNoteInput {
  sk: Uint8Array;
  rho: Uint8Array;
  amount: bigint;
  index: number;
  path: Uint8Array[];
  spent: Uint8Array[];
}
export function loadHold(source: Uint8Array | ArrayBuffer | WebAssembly.Module): Promise<{
  prove(job: { publics: number[]; notes: HoldNoteInput[] }): Uint8Array;
  verify(x: { publics: number[]; proof: Uint8Array }): boolean;
  memoryBytes(): number;
}>;
