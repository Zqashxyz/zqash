import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
// Node requires with { type: "json" }, the bundler does not.
registerHooks({ load: (url, c, next) => (url.endsWith(".json") ? next(url, { ...c, importAttributes: { type: "json" } }) : next(url, c)) });
(globalThis as any).__BAGS__ = (globalThis as any).__ORDERS__ = (globalThis as any).__SUPPLY__ = true;
const { format, parse, suggest, randomDelay } = await import("../src/lib/money.ts");
const { problemOf } = await import("../src/worker/problem.ts");
const S = (x: string) => parse(x, 1)!;

test("amounts: parsing and display", () => {
  assert.equal(S("0.1"), 100_000_000n);
  assert.equal(S(".5"), 500_000_000n);
  assert.equal(S("1,5"), 1_500_000_000n);
  for (const bad of ["", ".", "1e3", "-1", "1.2.3", "0.1234567891", "abc", "0x10"]) assert.equal(parse(bad, 1), null, bad);
  assert.equal(format(1_234_567_890_000n, 1), "1,234.56789");
  assert.equal(format(999_999_999n, 1), "0.99999");
  assert.equal(format(0n, 1), "0");
  assert.equal(format(10_000_000_000n, 1), "10");
  assert.equal(format(98_700_000n, 1), "0.0987");
  assert.equal(format(1_842_117n, 2), "0.01842117");
  const coin = { decimals: 6 };
  assert.equal(format(98_700n, coin), "0.0987");
  assert.equal(format(999_999_999n, coin), "999.99999");
  assert.equal(format(1_234_567_899_999n, coin), "1,234,567.89");
  assert.equal(format(1_234_567_899_999n, coin, 9), "1,234,567.899999");
});
test("a good amount: fits, does not repeat the deposit, not below the minimum", () => {
  const fee = S("0.001");
  for (const d of ["0.1", "0.2", "0.3", "0.5", "1", "2.5", "10", "100"]) {
    const { pick, chips } = suggest(S(d) - fee, 1, [S(d)]);
    assert.ok(pick && pick <= S(d) - fee && pick >= S("0.05") && pick !== S(d), d);
    assert.ok(chips.includes(pick) && chips.length <= 4 && chips.every((c) => c <= S(d) - fee));
  }
  assert.equal(suggest(S("0.049"), 1, []).pick, null);
  assert.equal(suggest(S("0.05"), 1, [S("0.05")]).pick, S("0.05"));
});
test("the delay is within bounds", () => {
  for (let i = 0; i < 500; i++) assert.ok(randomDelay() >= 120 && randomDelay() <= 600);
});
test("error reasons", () => {
  assert.equal(problemOf("sendTransaction: Transaction simulation failed: Error processing Instruction 1: custom program error: 0x6b"), "paused");
  assert.equal(problemOf("sendTransaction: Transaction simulation failed: Error processing Instruction 1: custom program error: 0x6c"), "limit");
  assert.equal(problemOf("sendTransaction: Transaction simulation failed: Attempt to debit an account but found no record of a prior credit."), "low-sol");
  assert.equal(problemOf("key file: wrong-password"), "wrong-password");
  assert.equal(problemOf("relay: HTTP 503"), "network");
  for (const t of ["stale root", "order deadline"]) assert.equal(problemOf(t), "new-proof");
  assert.equal(problemOf("anything"), "retrying");
});
test("reasons of a refused order", () => {
  assert.deepEqual(["orders are off", "orders are full", "order-terms", "orders-off"].map(problemOf), ["orders-off", "orders-full", "order-terms", "orders-off"]);
});
