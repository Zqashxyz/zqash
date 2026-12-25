import assert from "node:assert/strict";
import { test } from "node:test";
import { cameBack, isEmpty, isLoading, lastReturn, liveOps, outTrading, week } from "../src/lib/stats.ts";
import type { HistoryView, OpView, View, WalletView } from "../src/protocol.ts";

process.env.TZ = "America/New_York";
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;
const back = (amount: bigint, time: number, walletIndex = 0): HistoryView => ({ type: "return", asset: 1, amount, time, walletIndex, signature: "s" + time });
const view = (o: Partial<View> = {}): View => ({ backedUp: true, synced: true, online: true, balance: { 1: { total: 0n, available: 0n }, 2: { total: 0n, available: 0n } }, relayFee: {}, wallets: [], ops: [], history: [], ...o });
const wallet = (index: number, state: WalletView["state"], issued: bigint, balance?: bigint): WalletView => ({ index, address: "a" + index, state, issued, time: 1, ...(balance !== undefined && { balance }) });

test("nothing yet: empty, not zeros made up from other data", () => {
  const v = view();
  assert.deepEqual([outTrading(v), cameBack(v), isEmpty(v), isLoading(v)], [{ count: 0, total: 0n }, { count: 0, total: 0n }, true, false]);
  assert.deepEqual(week(v), Array(7).fill(0n));
  assert.equal(isLoading(view({ synced: false })), true);
  assert.equal(isLoading(view({ synced: false, history: [back(1n, 1)] })), false, "saved history is shown before the network answers");
});
test("out trading: active wallets only, the issued amount until the node tells the balance", () => {
  const v = view({ wallets: [wallet(0, "active", 10n, 7n), wallet(1, "active", 5n), wallet(2, "coming", 100n), wallet(3, "returned", 50n, 0n)] });
  assert.deepEqual(outTrading(v), { count: 2, total: 12n });
});
test("came back: returns for all time, not refunds and deposits", () => {
  const v = view({ history: [back(3n, 1), back(4n, 2), { ...back(100n, 3), type: "refund", asset: 2 }, { ...back(100n, 4), type: "deposit" }] });
  assert.deepEqual(cameBack(v), { count: 2, total: 7n });
});
test("week: calendar days of the user, Sunday first", () => {
  const now = new Date(2026, 11, 24, 23, 0);
  const v = view({ history: [back(1n, at(2026, 12, 20, 0, 0)), back(2n, at(2026, 12, 19, 23, 59)), back(4n, at(2026, 12, 24, 22)), back(8n, at(2026, 12, 24, 1)), back(16n, at(2026, 12, 13, 0, 0)), back(32n, at(2026, 12, 12, 23, 59))] });
  assert.deepEqual(week(v, 0, now), [1n, 0n, 0n, 0n, 12n, 0n, 0n]);
  assert.deepEqual(week(v, 1, now), [16n, 0n, 0n, 0n, 0n, 0n, 2n]);
});
test("week: the days the clock changes are not lost", () => {
  // In New York 1 November 2026 has 25 hours.
  const now = new Date(2026, 10, 4, 12), v = view({ history: [back(1n, at(2026, 11, 1, 23, 30)), back(2n, at(2026, 11, 2, 0, 10)), back(4n, at(2026, 11, 7, 23, 50))] });
  assert.deepEqual(week(v, 0, now), [1n, 2n, 0n, 0n, 0n, 0n, 4n]);
});
test("last return of a wallet and operations in progress", () => {
  const v = view({ history: [back(3n, 10, 1), back(4n, 20, 1), back(9n, 30, 2)] });
  assert.equal(lastReturn(v, wallet(1, "returned", 0n))?.amount, 4n);
  const op = (o: Partial<OpView>): OpView => ({ id: "x", kind: "issue", step: "done", asset: 1, amount: 1n, notBefore: 0, canCancel: false, createdAt: 0, seen: false, ...o });
  assert.equal(liveOps(view({ ops: [op({}), op({ seen: true }), op({ kind: "deposit" }), op({ kind: "merge", step: "proof" }), op({ step: "asking", seen: true })] })).length, 2);
});
