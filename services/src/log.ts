import { beat, report } from "../admin/status.ts";

/** Service log. NOT written here: client address, headers, nullifiers, amounts and recipients from requests, the fact of a request.
 *  A public transaction signature is fine: it is already on chain. */
export function log(service: string, message: string, extra: Record<string, string | number | boolean> = {}) {
  console.log(JSON.stringify({ service, message, ...extra }));
  if (extra.error !== undefined) report(service, message, String(extra.error));
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const unix = () => Math.floor(Date.now() / 1000);

/** A power cut at the chosen place. For tests only: ZQASH_FAULT is not set in production. */
export function fault(point: string) {
  if (process.env.ZQASH_FAULT === point) process.kill(process.pid, "SIGKILL");
}
/** Runs a step forever. A failed step does not bring the service down: a pause and again. */
export async function forever(service: string, everyMs: number, step: () => Promise<void>) {
  for (let failures = 0; ; ) {
    try {
      await step();
      failures = 0;
      beat(service);
    } catch (e) {
      failures++;
      // One or two failures in a row happen at any restart: we log them and do not alert the admin.
      if (failures === 3) log(service, "step failed", { error: errorText(e) });
      else console.log(JSON.stringify({ service, message: "step failed", reason: errorText(e) }));
      beat(service, failures, errorText(e));
    }
    await sleep(everyMs * 2 ** Math.min(failures, 5));
  }
}
