// Real transactions from a local node (scripts/e2e.ts): deposits, spends, an order filled and refunded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { decode, encode, type SeenEvent } from "../../packages/account/src/index.ts";
import { PoolState, readTx, type RpcTx } from "../src/events.ts";

const { program, pool, txs } = JSON.parse(readFileSync(new URL("./data/txs.json", import.meta.url), "utf8")) as { program: string; pool: string; txs: RpcTx[] };
const text = (x: unknown) => new TextDecoder().decode(encode(x));
const read = (list: RpcTx[]) => {
  const state = new PoolState(program);
  return list.flatMap((t) => readTx(t, program, pool, state));
};
const cut = (t: RpcTx): RpcTx => ({ ...t, meta: { ...t.meta, logMessages: ["Program log: spam", "Log truncated"] } });

test("the set has all four events", () => {
  const e = read(txs).map((x) => x.event), kinds = new Set(e.map((x) => x.type));
  assert.deepEqual([...kinds].sort(), ["deposit", "refunded", "settled", "transact"]);
  assert.ok(e.some((x) => x.type === "transact" && x.asset === 2 && x.action === 1), "token withdrawal to an address");
});
test("the log is truncated by a foreign program: the events are the same, byte for byte", () => {
  assert.equal(text(read(txs.map(cut))), text(read(txs)));
});
test("a gap, a reordering and a substitution do not pass", () => {
  assert.throws(() => read(txs.slice(1)), /gap/);
  assert.throws(() => read([txs[1]!, txs[0]!, ...txs.slice(2)]), /gap/);
  assert.throws(() => read([txs[0]!, txs[0]!]), /gap/);
  const bad = structuredClone(txs[0]!), i = bad.meta.logMessages!.findIndex((l) => l.startsWith("Program data: ")), b = Buffer.from(bad.meta.logMessages![i]!.slice(14), "base64");
  b[4 + 32 + 16 + 32 + 1]! ^= 1; // amount
  bad.meta.logMessages![i] = "Program data: " + b.toString("base64");
  assert.doesNotThrow(() => read([txs[0]!]));
  const cm = 4 + 32 + 16 + 32 + 17 + 32;
  b[cm]! ^= 1; // commitment
  bad.meta.logMessages![i] = "Program data: " + b.toString("base64");
  assert.throws(() => read([bad]), /root/);
});
test("a foreign program prints a fake event: we do not trust it", () => {
  const t = structuredClone(txs[0]!), line = t.meta.logMessages!.find((l) => l.startsWith("Program data: "))!, evil = "Evi1111111111111111111111111111111111111111";
  t.meta.logMessages = [`Program ${evil} invoke [1]`, line, `Program ${evil} success`];
  assert.equal(read([t]).length, 0);
  // And when it calls us through CPI, we trust only the lines inside our own call.
  t.meta.logMessages = [`Program ${evil} invoke [1]`, line, `Program ${program} invoke [2]`, line, `Program ${program} success`, line, `Program ${evil} success`];
  assert.equal(read([t]).length, 1);
  assert.equal(read([{ ...txs[0]!, meta: { ...txs[0]!.meta, err: { InstructionError: [0, "x"] } } }]).length, 0);
});
test("coins and dark orders on a mainnet fork (scripts/bags-fork.ts --orders): every kind of event, and the same without the log", () => {
  const f = decode<{ program: string; pool: string; before: SeenEvent[]; txs: RpcTx[] }>(gunzipSync(readFileSync(new URL("./data/orders-txs.gz", import.meta.url))));
  const run = (list: RpcTx[]) => {
    const state = new PoolState(f.program);
    for (const e of f.before) state.apply(e.event);
    return { e: list.flatMap((t) => readTx(t, f.program, f.pool, state)), open: state.limits.size };
  };
  const whole = run(f.txs), kinds = new Set(whole.e.map((x) => x.event.type + ("cancelled" in x.event ? x.event.cancelled : "action" in x.event ? x.event.action : "")));
  for (const k of ["deposit", "transact1", "transact3", "sold", "closedtrue", "closedfalse"]) assert.ok(kinds.has(k), k);
  assert.equal(whole.open, 0, "every order has ended");
  assert.deepEqual(run(f.txs.map(cut)), whole);
});
