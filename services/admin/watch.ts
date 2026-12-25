// Watchdog: collects heartbeats, errors and the pool state, calls the admin in Telegram. Repeats important things every 6 hours and does not nag.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../src/config.ts";
import { errorText, log } from "../src/log.ts";
import type { PoolHealth } from "./pool-view.ts";
import { gasState, type RelayerGas } from "./relayer-gas.ts";
import type { Settings } from "./settings.ts";
import type { Beat, Report } from "./status.ts";

export interface Problem {
  id: string;
  level: "critical" | "warning";
  text: string;
  since: number;
}
export interface ErrorGroup {
  key: string;
  service: string;
  message: string;
  error: string;
  count: number;
  first: number;
  last: number;
  seen: boolean;
}
export interface Facts {
  now: number;
  settings: Settings;
  beats: Beat[];
  expected: string[];
  pool: PoolHealth | null;
  feedRoot: bigint | null;
  /** lamports */
  balances: { relayer?: RelayerGas; filler?: bigint };
  priceError?: string;
  /** what the drops service asks a person for */
  dropsAlert?: string;
}
const DEPOSIT_LEAVES = 3 << 22;
const sol = (v: bigint) => (Number(v) / 1e9).toFixed(3);
export const relayerLine = (s: Settings) => BigInt(Math.round(s.alerts.relayerSol * 1e9));
/** What is wrong right now. A pure function: covered by a test. */
export function problems(f: Facts): Omit<Problem, "since">[] {
  const out: Omit<Problem, "since">[] = [], add = (id: string, level: Problem["level"], text: string) => void out.push({ id, level, text });
  for (const name of f.expected) {
    const b = f.beats.find((x) => x.service === name);
    if (!b) add("silent/" + name, "critical", `${name}: no signal`);
    else if (f.now - b.at > 180) add("silent/" + name, "critical", `${name}: no signal for ${Math.round((f.now - b.at) / 60)} min`);
    else if (b.failures >= 3) add("failing/" + name, "warning", `${name}: failing, ${b.error ?? "see errors"}`);
  }
  if (!f.pool) add("rpc", "warning", "Cannot read the pool from the network");
  else {
    for (const [i, a] of f.pool.assets.entries()) {
      const name = a.asset === 1 ? "SOL" : a.asset === 2 ? "ZEC" : "asset " + a.asset;
      if (f.pool.vaults[i]! < a.total + a.fees) add("insolvent/" + a.asset, "critical", `${name} vault holds less than the pool owes`);
      if (a.cap > 0n && a.total * 10n >= a.cap * 9n) add("cap/" + a.asset, "warning", `${name} pool limit is ${Number((a.total * 100n) / a.cap)}% used`);
    }
    if (f.pool.leaves > DEPOSIT_LEAVES * 0.8) add("tree", "warning", `Tree is ${Math.round((f.pool.leaves / DEPOSIT_LEAVES) * 100)}% full`);
    if (f.feedRoot !== null && f.pool.rootSeq - f.feedRoot > 20n) add("feed", "warning", `Pool data is ${f.pool.rootSeq - f.feedRoot} operations behind`);
  }
  // The deposit of a running operation is the relayer's own money, it comes back in a minute.
  const g = f.balances.relayer, gas = g && gasState(g, relayerLine(f.settings));
  if (gas === "low") add("relayer-sol", "critical", `Relayer wallet is low: ${sol(g!.free)} SOL free, ${sol(g!.locked!)} SOL in deposits`);
  if (gas === "unknown") add("relayer-deposits", "warning", `Relayer wallet: ${sol(g!.free)} SOL free, the nodes do not say how much is in deposits`);
  if (f.balances.filler !== undefined && f.balances.filler < BigInt(Math.round(f.settings.alerts.fillerSol * 1e9))) add("filler-sol", "warning", `Order filler wallet is low: ${sol(f.balances.filler)} SOL`);
  if (f.priceError) add("price", "warning", `Token price is not available: ${f.priceError}`);
  if (f.dropsAlert) add("drops-gas", "critical", `Drops: ${f.dropsAlert}`);
  return out;
}
export type Notify = (text: string) => Promise<void>;
/** Sending only: we never call getUpdates, so another bot with the same token is not disturbed. */
export function telegram(token: string, chat: string, base = "https://api.telegram.org"): Notify {
  return async (text) => {
    const r = await fetch(`${base}/bot${token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
    // The address with the token does not get into the error text.
    if (!r?.ok) throw new Error(`Telegram: ${r ? "HTTP " + r.status : "no answer"}`);
  };
}
interface Memory {
  problems: Record<string, Problem & { told: number }>;
  errors: Record<string, ErrorGroup & { told: number }>;
  read: Record<string, number>;
}
const AGAIN = 6 * 3600;
export class Watch {
  readonly #dir: string;
  readonly #path: string;
  readonly #notify: Notify | null;
  #m: Memory = { problems: {}, errors: {}, read: {} };
  lastNotifyError: string | null = null;
  constructor(statusDir: string, memoryPath: string, notify: Notify | null) {
    this.#dir = statusDir;
    this.#path = memoryPath;
    this.#notify = notify;
    if (existsSync(memoryPath)) this.#m = { ...this.#m, ...JSON.parse(readFileSync(memoryPath, "utf8")) };
  }
  get telegramOn() {
    return !!this.#notify;
  }
  get problems(): Problem[] {
    return Object.values(this.#m.problems).map(({ told: _, ...p }) => p).sort((a, b) => a.level.localeCompare(b.level) || a.since - b.since);
  }
  get errors(): ErrorGroup[] {
    return Object.values(this.#m.errors).map(({ told: _, ...e }) => e).sort((a, b) => Number(a.seen) - Number(b.seen) || b.last - a.last);
  }
  #files = (prefix: string, end: string) => (existsSync(this.#dir) ? readdirSync(this.#dir).filter((f) => f.startsWith(prefix) && f.endsWith(end)) : []);
  beats(): Beat[] {
    return this.#files("beat-", ".json").flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(join(this.#dir, f), "utf8"))];
      } catch {
        return [];
      }
    });
  }
  #collect(now: number) {
    for (const f of this.#files("errors-", ".jsonl")) {
      const b = readFileSync(join(this.#dir, f));
      let from = this.#m.read[f] ?? 0;
      if (from > b.length) from = 0; // the file was started anew
      const end = b.lastIndexOf(10) + 1;
      for (const l of b.subarray(from, end).toString("utf8").split("\n")) {
        let r: Report;
        try {
          r = JSON.parse(l);
        } catch {
          continue;
        }
        const key = `${r.service}/${r.message}/${r.error.replace(/\d+/g, "#")}`, e = this.#m.errors[key];
        this.#m.errors[key] = { key, service: r.service, message: r.message, error: r.error, count: (e?.count ?? 0) + 1, first: e?.first ?? r.at, last: r.at, seen: false, told: e?.told ?? 0 };
      }
      this.#m.read[f] = Math.max(from, end);
    }
    for (const [k, e] of Object.entries(this.#m.errors)) if (now - e.last > 14 * 86_400) delete this.#m.errors[k];
  }
  async step(facts: Facts) {
    const { now } = facts, found = problems(facts), say: string[] = [], told: (() => void)[] = [];
    this.#collect(now);
    for (const p of found) {
      const have = this.#m.problems[p.id];
      const next = (this.#m.problems[p.id] = { ...p, since: have?.since ?? now, told: have?.told ?? 0 });
      if (now - next.told < (p.level === "critical" ? AGAIN : 4 * AGAIN)) continue;
      say.push(`${p.level === "critical" ? "🔴" : "🟡"} ${p.text}`);
      told.push(() => (next.told = now));
    }
    for (const [id, p] of Object.entries(this.#m.problems)) {
      if (found.some((x) => x.id === id)) continue;
      if (p.told) say.push(`🟢 Fixed: ${p.text}`);
      delete this.#m.problems[id];
    }
    for (const e of Object.values(this.#m.errors)) {
      if (e.seen || now - e.told < AGAIN) continue;
      say.push(`⚠️ ${e.service}: ${e.message}. ${e.error}${e.count > 1 ? ` (x${e.count})` : ""}`);
      told.push(() => (e.told = now));
    }
    if (say.length && this.#notify) {
      try {
        await this.#notify("Zqash\n" + say.slice(0, 15).join("\n") + (say.length > 15 ? `\nand ${say.length - 15} more` : ""));
        told.forEach((f) => f());
        this.lastNotifyError = null;
      } catch (e) {
        this.lastNotifyError = errorText(e);
        log("admin", "alert was not sent", { reason: this.lastNotifyError });
      }
    }
    this.#save();
  }
  acknowledge() {
    for (const e of Object.values(this.#m.errors)) e.seen = true;
    this.#save();
  }
  test = () => (this.#notify ? this.#notify("Zqash\nTest message. Notifications work.") : Promise.reject(new Error("Telegram is not set up")));
  #save = () => writeAtomic(this.#path, JSON.stringify(this.#m), 0o600);
}
