// What services tell the admin panel: heartbeat and errors. The folder is shared, there is nothing about users inside.
// Without ZQASH_STATUS_DIR everything here is empty.
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Beat {
  service: string;
  at: number;
  startedAt: number;
  /** how many steps in a row have failed */
  failures: number;
  error?: string;
}
export interface Report {
  service: string;
  at: number;
  message: string;
  error: string;
}
const startedAt = Math.floor(Date.now() / 1000), beaten = new Map<string, number>();
const dir = () => process.env.ZQASH_STATUS_DIR;
/** Addresses, signatures, nullifiers and keys are removed from the error text: the admin panel must not know whose operation it is. */
export const scrub = (s: string) => s.replace(/https?:\/\/\S+/g, "(url)").replace(/[A-Za-z0-9+/=_-]{25,}/g, "…").slice(0, 300);

export function report(service: string, message: string, error: string) {
  const d = dir();
  if (!d) return;
  try {
    mkdirSync(d, { recursive: true });
    const path = join(d, `errors-${service}.jsonl`), now = Math.floor(Date.now() / 1000);
    // Relayer: time rounded to the hour so that an error does not reveal the time of a request.
    const r: Report = { service, at: service === "relayer" ? now - (now % 3600) : now, message, error: scrub(error) };
    appendFileSync(path, JSON.stringify(r) + "\n");
    if (statSync(path).size > 1 << 20) renameSync(path, path + ".old");
  } catch {
    // Error accounting must not bring a service down.
  }
}
export function beat(service: string, failures = 0, error?: string) {
  const d = dir(), now = Date.now();
  if (!d || (now - (beaten.get(service) ?? 0) < 10_000 && !failures)) return;
  beaten.set(service, now);
  try {
    mkdirSync(d, { recursive: true });
    const b: Beat = { service, at: Math.floor(now / 1000), startedAt, failures, ...(error && { error: scrub(error) }) };
    const path = join(d, `beat-${service}.json`);
    writeFileSync(path + ".tmp", JSON.stringify(b));
    renameSync(path + ".tmp", path);
  } catch {}
}
