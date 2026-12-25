// Who gets what. Pure arithmetic without the network: covered by tests, the same for the dry run and for the real drop.
import { createHash } from "node:crypto";
import { DEPOSIT_UNITS, networkFee } from "../../packages/account/src/index.ts";
import type { DropsControl } from "./control.ts";
import type { Snap } from "./book.ts";

export const units = (x: number, decimals: number) => BigInt(Math.round(x * 10 ** decimals));

export interface Weighed {
  wallet: string;
  /** sum over all snapshots, proportional to the average */
  weight: bigint;
  /** average value over the snapshots */
  usd: number;
}
/**
 * The average over ALL snapshots since the last drop. Not there or not signed up yet at some of them: zero for those.
 * So a purchase for a minute catches one random snapshot at most and gives a small part, and holding longer always gives more.
 */
export function weigh(snaps: Snap[], amounts: { snap: number; wallet: string; amount: bigint }[], decimals: number, minUsd: number, out: ReadonlySet<string>): Weighed[] {
  const usd = new Map(snaps.map((s) => [s.id, s.usd])), all = new Map<string, Weighed>();
  for (const a of amounts) {
    if (out.has(a.wallet)) continue;
    const w = all.get(a.wallet) ?? { wallet: a.wallet, weight: 0n, usd: 0 };
    w.weight += a.amount;
    w.usd += ((Number(a.amount) / 10 ** decimals) * usd.get(a.snap)!) / snaps.length;
    all.set(a.wallet, w);
  }
  return [...all.values()].filter((w) => w.weight > 0n && w.usd >= minUsd).sort((a, b) => (a.weight === b.weight ? (a.wallet < b.wallet ? -1 : 1) : a.weight > b.weight ? -1 : 1));
}
export const payoutGas = (micro: number) => networkFee(DEPOSIT_UNITS, micro);
/** The smallest payout, fee included. rate: lamports per smallest unit of ZEC. */
export function leastPayout(c: DropsControl, gas: bigint, rate: number, minDeposit: bigint): bigint {
  const byGas = rate > 0 ? BigInt(Math.ceil((Number(gas) * 100) / c.maxGasPct / rate)) : 0n, own = units(c.minPayoutZec, 8), pool = (minDeposit * 102n) / 100n + 1n;
  return [byGas, own, pool].reduce((a, b) => (a > b ? a : b));
}

export interface PlanLine {
  wallet: string;
  /** average holding, dollars */
  usd: number;
  /** % of the drop */
  share: number;
  /** from this drop */
  zec: bigint;
  /** together with what was saved up before */
  total: bigint;
  /** false: below the smallest payout, it is saved up */
  pays: boolean;
}
export interface Plan {
  id: string;
  at: number;
  /** goes to the swap, 0: no swap in this drop */
  lamports: bigint;
  /** ZEC that already lies on the treasury and is promised to nobody: shared out as it is */
  zec: bigint;
  /** what the swap gives by the quote, and the least we agree to */
  expected: bigint;
  min: bigint;
  /** network fees of the swap and of all payouts */
  gas: bigint;
  /** deposit fee of the pool, units of ZEC */
  poolFee: bigint;
  least: bigint;
  snaps: number[];
  weights: [wallet: string, weight: string][];
  lines: PlanLine[];
  payouts: number;
  /** goes out now, fee included */
  paysOut: bigint;
}
export function makePlan(x: { at: number; lamports: bigint; zec: bigint; expected: bigint; control: DropsControl; weighed: Weighed[]; owed: ReadonlyMap<string, bigint>; snaps: number[]; gas: bigint; swapGas: bigint; least: bigint; feeBps: number }): Plan {
  const sum = x.weighed.reduce((a, w) => a + w.weight, 0n), all = x.expected + x.zec;
  const lines = x.weighed.map((w): PlanLine => {
    const zec = (all * w.weight) / sum, total = zec + (x.owed.get(w.wallet) ?? 0n);
    return { wallet: w.wallet, usd: Math.floor(w.usd * 100) / 100, share: Number((w.weight * 1_000_000n) / sum) / 10_000, zec, total, pays: total >= x.least };
  });
  const go = lines.filter((l) => l.pays), paysOut = go.reduce((a, l) => a + l.total, 0n), weights = x.weighed.map((w): [string, string] => [w.wallet, String(w.weight)]);
  return {
    // The quote moves every second and is not a part of the id. The money, the people and their shares are: a changed plan needs a new look.
    id: createHash("sha256").update(JSON.stringify([String(x.lamports), String(x.zec), x.snaps, weights, String(x.least)])).digest("hex").slice(0, 12),
    at: x.at, lamports: x.lamports, zec: x.zec, expected: x.expected, min: (x.expected * BigInt(10_000 - x.control.slippageBps)) / 10_000n, gas: (x.lamports ? x.swapGas : 0n) + x.gas * BigInt(go.length), poolFee: paysOut - (paysOut * 10_000n) / BigInt(10_000 + x.feeBps), least: x.least,
    snaps: x.snaps, weights, lines, payouts: go.length, paysOut,
  };
}
