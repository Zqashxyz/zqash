// The page sees the account only through this file.
import { learn } from "./lib/money.ts";
import { pendingNow } from "./lib/pending.ts";
import type { Command, Commands, FromWorker, Problem, View } from "./protocol.ts";

export class AppError extends Error {
  readonly problem: Problem;
  constructor(p: Problem) {
    super(p);
    this.problem = p;
  }
}
interface Signer {
  tx(tx: Uint8Array, from: string): Promise<Uint8Array>;
  message(m: Uint8Array, from: string): Promise<Uint8Array>;
}
const worker = new Worker(new URL("./worker/account.worker.ts", import.meta.url), { type: "module", name: "account" });
const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
const listeners = new Set<() => void>();
let n = 0, view: View | null = null, signer: Signer | null = null;

worker.onmessage = async (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  if ("view" in m) {
    view = m.view;
    if (__BAGS__ && view?.labels) learn(view.labels);
    listeners.forEach((f) => f());
  } else if ("sign" in m) {
    try {
      worker.postMessage({ signed: m.sign, tx: await signer!.tx(m.tx, m.from) });
    } catch {
      worker.postMessage({ signed: m.sign, error: "declined" });
    }
  } else if ("signMessage" in m) {
    try {
      worker.postMessage({ signed: m.signMessage, tx: await signer!.message(m.message, m.from) });
    } catch {
      worker.postMessage({ signed: m.signMessage, error: "declined" });
    }
  } else {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if ("ok" in m) w?.ok(m.ok);
    else w?.no(new AppError(m.error));
  }
};
worker.onerror = () => waiting.forEach((w) => w.no(new AppError("failed")));
document.addEventListener("visibilitychange", () => worker.postMessage({ visible: !document.hidden }));

const call = (cmd: Command, args: unknown[]) => new Promise((ok, no) => (waiting.set(++n, { ok, no }), worker.postMessage({ id: n, cmd, args })));
export type Client = { [K in Command]: (...a: Parameters<Commands[K]>) => Promise<ReturnType<Commands[K]>> };
export const client = new Proxy({} as Client, { get: (_, cmd: Command) => (...a: unknown[]) => call(cmd, a) });
/** The Now button. The click is written down before anything else and erased once the account has it. */
const clicks = pendingNow(() => localStorage);
export async function sendNow(id: string) {
  clicks.add(id);
  await client.hurry(id);
  clicks.done(id);
}
/** After opening: finish the clicks a closed tab left behind. */
export const finishNow = () => clicks.list().forEach((id) => void sendNow(id).catch(() => {}));
export const forgetNow = () => clicks.clear();
export const setSigner = (s: Signer | null) => void (signer = s);
export const getView = () => view;
export const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
