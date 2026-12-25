import { config } from "../config.ts";

export interface Asset {
  symbol: string;
  decimals: number;
  minDeposit: bigint;
  minIssue: bigint;
  ladder: string[];
}
const others: Record<number, Asset> = {};
/** Assets that are not in the config: their names come with the account. */
export function learn(list: Record<number, { symbol: string; decimals: number }>) {
  for (const [id, x] of Object.entries(list)) others[Number(id)] = { symbol: x.symbol, decimals: x.decimals, minDeposit: 1n, minIssue: 1n, ladder: [] };
}
export const asset = (id: number): Asset => (config.assets as Record<number, Asset>)[id] ?? others[id] ?? { symbol: "", decimals: 0, minDeposit: 1n, minIssue: 1n, ladder: [] };

/** An amount without extra zeros. Extra digits are dropped, not rounded up: we must not show more than there is.
 *  Do not pass fewer digits to save space: next to the full sum it looks as if money is gone. Small amounts of ZEC matter, so it has all its digits.
 *  From a thousand of any other coin two digits are enough, on every screen alike. */
export function format(amount: bigint, id: number | { decimals: number }, digits?: number): string {
  const d = (typeof id === "number" ? asset(id) : id).decimals, s = amount.toString().padStart(d + 1, "0");
  const whole = s.slice(0, s.length - d).replace(/\B(?=(\d{3})+$)/g, ","), part = s.slice(s.length - d).slice(0, digits ?? (id === 1 ? 5 : id === 2 ? 8 : s.length - d > 3 ? 2 : 5)).replace(/0+$/, "");
  return part ? `${whole}.${part}` : whole;
}
export const money = (amount: bigint, id: number, digits?: number) => `${format(amount, id, digits)} ${asset(id).symbol}`;

/** null: this is not an amount. */
export function parse(text: string, id: number): bigint | null {
  const m = text.trim().replace(",", ".").match(/^(\d{0,12})(?:\.(\d*))?$/), d = asset(id).decimals;
  if (!m || (!m[1] && !m[2]) || (m[2]?.length ?? 0) > d) return null;
  return BigInt(m[1] || "0") * 10n ** BigInt(d) + BigInt((m[2] ?? "").padEnd(d, "0"));
}

/** Amounts that are common and do not repeat the deposit of the user: an issue cannot be matched to a deposit by them.
 *  We do not suggest the largest one right away: change in the account is useful too. */
export function suggest(spendable: bigint, id: number, deposits: bigint[]): { pick: bigint | null; chips: bigint[] } {
  const a = asset(id), all = a.ladder.map((x) => parse(x, id)!).filter((x) => x >= a.minIssue && x <= spendable);
  const good = all.filter((x) => !deposits.includes(x)), list = good.length ? good : all;
  const pick = list.filter((x) => x * 10n <= spendable * 7n).at(-1) ?? list[0] ?? null;
  const at = pick === null ? 0 : list.indexOf(pick);
  return { pick, chips: list.slice(Math.max(0, at - 2), at + 2) };
}
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** A random delay in seconds, from the system source of randomness. */
export function randomDelay({ min, max } = config.delay): number {
  return min + (crypto.getRandomValues(new Uint32Array(1))[0]! % (max - min + 1));
}
