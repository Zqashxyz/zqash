// Settings of the drops. The admin panel writes the file, the service reads it before every step. No file or a broken one means stop.
import { existsSync, readFileSync } from "node:fs";
import { isAddress } from "../admin/settings.ts";

export interface DropsControl {
  /** The stop button. false: nothing new is signed or sent, what is already sent is only watched. */
  running: boolean;
  /** Later drops go without a click. Works only after one drop was sent by hand. */
  auto: boolean;
  /** id of the plan the admin has looked at and approved */
  approve: string;
  /** SOL swapped in 24 hours at most */
  dailySol: number;
  /** ZEC that came to the treasury as it is and is shared out in 24 hours, at most */
  dailyZec: number;
  /** SOL that always stays on the treasury for gas */
  gasSol: number;
  /** average holding, dollars */
  minHoldUsd: number;
  /** A smaller sum is saved up for the holder. Taking a note out costs the holder a relay fee, a tiny note is worth nothing to him. */
  minPayoutZec: number;
  /** gas is at most this part of a payout, % */
  maxGasPct: number;
  /** Every payout makes one more pool root, and the pool remembers 512: a crowd of payouts would push out the delayed requests of users. */
  payoutsPerDay: number;
  /** a drop takes at most this part of the free room under the ZEC limit of the pool, %: the rest is for users */
  poolPct: number;
  snapshotsPerDay: number;
  slippageBps: number;
  /** wallets that never take part: ours, market makers, the team */
  exclude: string[];
}
/** The wallet that created $ZQASH. It never takes part, whatever the list in the admin panel says. */
export const CREATOR = "CsN2vStuKjmQmnpwbihe2hpbKR5typmxzLNkYdvBKzJo";
export const DEFAULTS: DropsControl = { running: false, auto: false, approve: "", dailySol: 5, dailyZec: 0.5, gasSol: 0.02, minHoldUsd: 20, minPayoutZec: 0.0025, maxGasPct: 3, payoutsPerDay: 300, poolPct: 50, snapshotsPerDay: 6, slippageBps: 100, exclude: [CREATOR] };

const RANGE: Record<string, [number, number]> = { dailySol: [0, 1000], dailyZec: [0, 100], gasSol: [0.005, 10], minHoldUsd: [0, 1e6], minPayoutZec: [0.0001, 10], maxGasPct: [0.1, 50], payoutsPerDay: [1, 400], poolPct: [1, 95], snapshotsPerDay: [2, 48], slippageBps: [10, 500] };
/** null: fine. Otherwise what is wrong. */
export function controlProblem(c: any): string | null {
  if (typeof c?.running !== "boolean" || typeof c.auto !== "boolean" || typeof c.approve !== "string" || c.approve.length > 64) return "drops: bad switch";
  for (const [k, [min, max]] of Object.entries(RANGE)) if (typeof c[k] !== "number" || !Number.isFinite(c[k]) || c[k] < min || c[k] > max) return `${k}: from ${min} to ${max}`;
  if (!Number.isInteger(c.payoutsPerDay) || !Number.isInteger(c.snapshotsPerDay) || !Number.isInteger(c.slippageBps)) return "payouts, snapshots and slippage: whole numbers";
  if (!Array.isArray(c.exclude) || c.exclude.length > 1000 || !c.exclude.every(isAddress)) return "excluded wallets: Solana addresses only";
  return null;
}
export function readDropsControl(path: string): DropsControl {
  if (!existsSync(path)) return DEFAULTS;
  try {
    const x = JSON.parse(readFileSync(path, "utf8")), c = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, x[k] ?? DEFAULTS[k as keyof DropsControl]])) as unknown as DropsControl;
    if (!controlProblem(c)) return c;
  } catch {}
  return DEFAULTS;
}
