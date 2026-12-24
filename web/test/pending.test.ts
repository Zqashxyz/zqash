import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingNow } from "../src/lib/pending.ts";

test("a Now click survives a closed tab until the account has it", () => {
  const data = new Map<string, string>();
  const box = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  const tab = pendingNow(() => box);
  tab.add("a");
  tab.add("a");
  tab.add("b");
  const next = pendingNow(() => box);
  assert.deepEqual(next.list(), ["a", "b"]);
  next.done("a");
  assert.deepEqual(tab.list(), ["b"]);
  next.clear();
  assert.equal(data.size, 0, "nothing is left behind");
});
test("damaged or blocked page storage does not break the button", () => {
  const damaged = pendingNow(() => ({ getItem: () => "{oops", setItem() {}, removeItem() {} }));
  assert.deepEqual(damaged.list(), []);
  const blocked = pendingNow(() => { throw new Error("SecurityError"); });
  blocked.add("a");
  blocked.done("a");
  assert.deepEqual(blocked.list(), []);
});
