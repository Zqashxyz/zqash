// Settings from the admin panel: one file, only the panel writes it, the other services read.
import { readFileSync, statSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";

export interface Plan {
  name: string;
  /** from how many dollars in the token; 0 for the lowest tier */
  minUsd: number;
  /** active wallets at a time */
  wallets: number;
  /** deposit fee, hundredths of a percent. Never above the regular pool fee. */
  feeBps: number;
}
export type FlagState = "off" | "admin" | "on";
export interface Settings {
  rev: number;
  /** empty ca: beta, the token is not mentioned anywhere. test*: the rate where there is no Jupiter; has no effect on mainnet. */
  token: { ca: string; symbol: string; testPriceUsd: number; testSolUsd: number };
  plans: Plan[];
  /** Bought exactly at the threshold and the rate moved a little: the tier is still granted. */
  slackPct: number;
  beta: { wallets: number; feeBps: number };
  /** Relayer fee, the same for everyone. */
  relay: { feeSol: number; feeZec: number; maxDelayMin: number };
  flags: Record<string, FlagState>;
  /** Our test operations: not counted as users. */
  team: { wallets: string[]; signatures: string[]; /** all pool operations up to and including this number: checks before launch */ until: number };
  alerts: { relayerSol: number; fillerSol: number };
}
/** Hidden updates. New one: add its name here, turn it on in the admin panel. */
export const FLAGS: readonly string[] = ["drops", "bags", "orders", "supply", "perps"];

export const DEFAULTS: Settings = {
  rev: 0,
  token: { ca: "", symbol: "ZQASH", testPriceUsd: 0, testSolUsd: 100 },
  plans: [
    { name: "Free", minUsd: 0, wallets: 1, feeBps: 20 },
    { name: "Holder", minUsd: 200, wallets: 5, feeBps: 10 },
    { name: "Pro", minUsd: 2000, wallets: 25, feeBps: 5 },
  ],
  slackPct: 5,
  beta: { wallets: 1, feeBps: 20 },
  relay: { feeSol: 0.001, feeZec: 0.00025, maxDelayMin: 1440 },
  flags: {},
  team: { wallets: [], signatures: [], until: 0 },
  alerts: { relayerSol: 0.2, fillerSol: 0.2 },
};
export class SettingsError extends Error {}
const need = (ok: unknown, why: string) => {
  if (!ok) throw new SettingsError(why);
};
const num = (x: unknown, min: number, max: number, name: string) => {
  need(typeof x === "number" && Number.isFinite(x) && x >= min && x <= max, `${name}: from ${min} to ${max}`);
  return x as number;
};
const int = (x: unknown, min: number, max: number, name: string) => {
  need(Number.isInteger(x), `${name}: whole number`);
  return num(x, min, max, name);
};
export const isAddress = (x: unknown): x is string => {
  try {
    return typeof x === "string" && new PublicKey(x).toBase58() === x;
  } catch {
    return false;
  }
};
const text = (x: unknown, max: number, name: string) => {
  need(typeof x === "string" && x.trim() && x.length <= max, `${name}: 1 to ${max} characters`);
  return (x as string).trim();
};
/** Rebuilds the settings from checked fields: the file never has anything extra. */
export function checkSettings(x: any, flags: readonly string[] = FLAGS): Settings {
  need(x && typeof x === "object", "settings");
  const s: Settings = { ...DEFAULTS, ...x };
  need(s.token.ca === "" || isAddress(s.token.ca), "CA: not a Solana address");
  need(Array.isArray(s.plans) && s.plans.length >= 1 && s.plans.length <= 10, "tiers: 1 to 10");
  const plans = s.plans.map((p, i) => ({ name: text(p.name, 20, "tier name"), minUsd: num(p.minUsd, 0, 1e9, "tier USD"), wallets: int(p.wallets, 1, 200, "wallets"), feeBps: int(p.feeBps, 0, 100, "fee, bps") }));
  need(plans[0]!.minUsd === 0, "the lowest tier starts at $0");
  for (let i = 1; i < plans.length; i++) {
    const [a, b] = [plans[i - 1]!, plans[i]!];
    need(b.minUsd > a.minUsd, "tiers: USD must grow");
    need(b.wallets >= a.wallets && b.feeBps <= a.feeBps, "a higher tier cannot be worse than a lower one");
  }
  need(new Set(plans.map((p) => p.name)).size === plans.length, "tier names must differ");
  const list = (v: unknown, ok: (s: string) => boolean, name: string) => {
    need(Array.isArray(v) && v.length <= 1000 && v.every((k) => typeof k === "string" && ok(k)), name);
    return [...new Set(v as string[])];
  };
  return {
    rev: int(s.rev, 0, 2 ** 40, "rev"),
    token: { ca: s.token.ca, symbol: text(s.token.symbol, 12, "symbol"), testPriceUsd: num(s.token.testPriceUsd, 0, 1e9, "test price"), testSolUsd: num(s.token.testSolUsd, 0.01, 1e6, "test SOL price") },
    plans,
    slackPct: num(s.slackPct, 0, 20, "slack, %"),
    beta: { wallets: int(s.beta.wallets, 1, 200, "beta wallets"), feeBps: int(s.beta.feeBps, 0, 100, "beta fee, bps") },
    relay: { feeSol: num(s.relay.feeSol, 0, 0.05, "relay fee, SOL"), feeZec: num(s.relay.feeZec, 0, 0.1, "relay fee, ZEC"), maxDelayMin: int(s.relay.maxDelayMin, 1, 1440, "max delay, minutes") },
    flags: Object.fromEntries(flags.map((f) => [f, (["off", "admin", "on"] as const).find((v) => v === s.flags?.[f]) ?? "off"])),
    team: { wallets: list(s.team.wallets, isAddress, "team wallets"), signatures: list(s.team.signatures, (k) => /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(k), "team signatures"), until: int(s.team.until ?? 0, 0, 2 ** 40, "team until") },
    alerts: { relayerSol: num(s.alerts.relayerSol, 0, 1e4, "relayer alert"), fillerSol: num(s.alerts.fillerSol, 0, 1e4, "filler alert") },
  };
}
/** Reader. No file yet: default values. The file is broken: we keep the last valid ones, and without them we do not work. */
export function settingsReader(path: string, flags: readonly string[] = FLAGS): () => Settings {
  let last: Settings | null = null, seen = "";
  return () => {
    let mark: string;
    try {
      const st = statSync(path);
      mark = `${st.mtimeMs}/${st.ino}/${st.size}`;
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
      return last ?? DEFAULTS;
    }
    if (mark === seen && last) return last;
    try {
      last = checkSettings(JSON.parse(readFileSync(path, "utf8")), flags);
      seen = mark;
    } catch (e) {
      if (!last) throw e;
    }
    return last;
  };
}
const units = (x: number, decimals: number) => BigInt(Math.round(x * 10 ** decimals));
export const relayFees = (s: Settings): Record<number, bigint> => ({ 1: units(s.relay.feeSol, 9), 2: units(s.relay.feeZec, 8) });
