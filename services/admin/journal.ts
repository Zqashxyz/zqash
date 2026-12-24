// Action journal: append only. What, when, before and after. No passwords or login addresses here.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Entry {
  at: number;
  action: string;
  before?: unknown;
  after?: unknown;
}
export class Journal {
  readonly #path: string;
  constructor(path: string) {
    this.#path = path;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  add(action: string, before?: unknown, after?: unknown) {
    const e: Entry = { at: Math.floor(Date.now() / 1000), action, ...(before !== undefined && { before }), ...(after !== undefined && { after }) };
    appendFileSync(this.#path, JSON.stringify(e) + "\n", { mode: 0o600 });
  }
  last(n = 200): Entry[] {
    if (!existsSync(this.#path)) return [];
    return readFileSync(this.#path, "utf8").trimEnd().split("\n").slice(-n).flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    }).reverse();
  }
}
/** Only what has changed. */
export function changes(a: any, b: any): { before: any; after: any } | null {
  const before: any = {}, after: any = {};
  for (const k of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) (before[k] = a?.[k] ?? null), (after[k] = b?.[k] ?? null);
  return Object.keys(after).length ? { before, after } : null;
}
