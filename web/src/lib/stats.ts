// What the account screens show, computed in the browser from the personal history. Nothing here is asked from a server.
import type { HistoryView, OpView, View, WalletView } from "../protocol.ts";

const SOL = 1;
export const isFinal = (o: OpView) => ["done", "refunded", "cancelled"].includes(o.step);
/** In progress, or a ready wallet the user has not looked at yet. */
export const liveOps = (v: View) => v.ops.filter((o) => o.kind !== "merge" && (!isFinal(o) || (o.kind === "issue" && o.step === "done" && !o.seen)));
export const isEmpty = (v: View) => !v.balance[1]!.total && !v.balance[2]!.total && !v.history.length;
/** Nothing is known yet: the pool data has not arrived since opening. */
export const isLoading = (v: View) => !v.synced && isEmpty(v);
export const activeWallets = (v: View) => v.wallets.filter((w) => w.state === "active");
export const worth = (w: WalletView) => w.balance ?? w.issued;
export const returning = (v: View, w: WalletView) => v.ops.find((o) => o.kind === "return" && o.walletIndex === w.index && !isFinal(o));
export const waiting = (v: View, w: WalletView) => v.ops.find((o) => o.kind === "issue" && o.walletIndex === w.index && !isFinal(o));

const returns = (h: HistoryView[]) => h.filter((x) => x.type === "return" && x.asset === SOL);
const sum = (l: bigint[]) => l.reduce((a, b) => a + b, 0n);
export function outTrading(v: View): { count: number; total: bigint } {
  const l = activeWallets(v);
  return { count: l.length, total: sum(l.map(worth)) };
}
export function cameBack(v: View): { count: number; total: bigint } {
  const l = returns(v.history);
  return { count: l.length, total: sum(l.map((x) => x.amount)) };
}
/** The last return of a wallet: how much and when. */
export const lastReturn = (v: View, w: WalletView) => returns(v.history).filter((x) => x.walletIndex === w.index).sort((a, b) => b.time - a.time)[0];

/** Sent back by day, Sunday first, in the time zone of the user. `ago`: 0 this week, 1 the last one. */
export function week(v: View, ago = 0, now = new Date()): bigint[] {
  // Dates are built from the calendar, not by adding 24 hours: twice a year a day has 23 or 25.
  const edge = Array.from({ length: 8 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() - ago * 7 + i).getTime() / 1000);
  const l = returns(v.history);
  return Array.from({ length: 7 }, (_, i) => sum(l.filter((x) => x.time >= edge[i]! && x.time < edge[i + 1]!).map((x) => x.amount)));
}
