import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import type { SeenEvent } from "../../packages/account/src/index.ts";
import { DEFAULTS, choose, humanAmount, nextGap, readControl, type Control, type View } from "../src/background.ts";
import { computeStats } from "../src/stats.ts";

const on: Control = { ...DEFAULTS, enabled: true };
const rich: View = { available: 10n ** 9n, held: 10n ** 9n, main: 10n ** 10n, fee: 1_000_000n, feesToday: 0n, opsToday: 0, wallets: [{ index: 0, ageHours: 5 }] };
const many = (c: Control, v: View) => Array.from({ length: 3000 }, () => choose(c, v)).filter((x) => x !== null);

test("stop, the fee limit and the operation limit: no new operations", () => {
  assert.equal(many({ ...on, enabled: false }, rich).length, 0);
  assert.equal(many(on, { ...rich, feesToday: 50_000_000n }).length, 0);
  assert.equal(many({ ...on, maxFeesPerDaySol: 0.002 }, { ...rich, feesToday: 1_100_000n }).length, 0, "the next fee would go over the limit");
  assert.ok(many({ ...on, maxFeesPerDaySol: 0.002 }, { ...rich, feesToday: 1_000_000n }).length > 0);
  assert.equal(many({ ...on, minRelayerSol: 0.27 }, { ...rich, relayer: 269_999_999n }).length, 0, "the relayer is low: the gas is for users");
  assert.ok(many({ ...on, minRelayerSol: 0.27 }, { ...rich, relayer: 270_000_000n }).length > 0);
  assert.equal(many(on, { ...rich, opsToday: on.opsPerDay * 2 }).length, 0);
  assert.equal(DEFAULTS.enabled, false, "without settings the service stands still");
});
test("broken settings mean stop", () => {
  const p = join(mkdtempSync(join(tmpdir(), "zq-")), "c.json");
  assert.equal(readControl(p).enabled, false);
  for (const bad of ["{", '{"enabled":"yes"}', '{"enabled":true,"maxSol":-1}', '{"enabled":true,"minSol":9}', '{"enabled":true,"opsPerDay":null}', '{"enabled":true,"zecShare":1.5}']) {
    writeFileSync(p, bad);
    assert.equal(readControl(p).enabled, false, bad);
  }
  writeFileSync(p, '{"enabled":true,"opsPerDay":5}');
  assert.equal(readControl(p).opsPerDay, 5);
});
test("we hold no more than the limit, issue no more than there is, do not drain the main wallet", () => {
  const kinds = new Set(many(on, rich).map((x) => x.kind));
  assert.deepEqual([...kinds].sort(), ["deposit", "issue", "return", "withdraw"]);
  for (const x of many(on, rich)) if (x.kind === "deposit") assert.ok(rich.held + x.amount <= 1_500_000_000n);
  for (const x of many(on, { ...rich, available: 100_000_000n })) if (x.kind === "issue" || x.kind === "withdraw") assert.ok(x.amount + rich.fee <= 100_000_000n);
  assert.ok(!many(on, { ...rich, main: 60_000_000n }).some((x) => x.kind === "deposit" && x.amount > 39_300_000n));
  assert.ok(!many(on, { ...rich, wallets: [{ index: 0, ageHours: 0.5 }] }).some((x) => x.kind === "return"));
});
test("ZEC: deposit, issue, withdrawal and swap; the daily swap limit leaves deposit and withdrawal", () => {
  const kinds = (v: View) => [...new Set(many(on, v).map((x) => x.kind))].sort();
  assert.deepEqual(kinds({ ...rich, wallets: [], swaps: 1 }), ["convert", "deposit", "issue", "withdraw"]);
  assert.deepEqual(kinds({ ...rich, wallets: [], swaps: 0 }), ["deposit", "withdraw"]);
  assert.equal(DEFAULTS.zecShare, 0, "SOL only without the setting");
});
test("amounts and times differ", () => {
  const sums = Array.from({ length: 2000 }, () => humanAmount(0.05, 0.5)), gaps = Array.from({ length: 5000 }, () => nextGap(on));
  assert.ok(new Set(sums).size > 40);
  assert.ok(sums.every((x) => x >= 50_000_000n && x <= 500_000_000n && x % 1_000_000n === 0n));
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  assert.ok(mean > 3300 && mean < 3900, `average ${mean} s at 24 per day`);
  assert.ok(new Set(gaps).size > 2000);
});
test("our operations are not part of user statistics", () => {
  const ours = Keypair.generate().publicKey, user = Keypair.generate().publicKey;
  const dep = (signature: string, who: Uint8Array, amount: bigint) => ({ signature, time: 0, event: { type: "deposit", asset: 1, amount, depositor: who } }) as unknown as SeenEvent;
  const out = (signature: string, amount: bigint, action = 1) => ({ signature, time: 0, event: { type: "transact", action, asset: 1, amount } }) as unknown as SeenEvent;
  // "fresh": the deposit is not in the signature journal yet, but the wallet is ours.
  const s = computeStats([dep("a", ours.toBytes(), 5n), dep("fresh", ours.toBytes(), 7n), dep("b", user.toBytes(), 11n), out("c", 3n), out("d", 4n), out("e", 0n, 0)], { signatures: ["a", "c"], wallets: [ours.toBase58()] });
  assert.deepEqual(s.users, { deposits: 1, exits: 1, internal: 1, depositors: 1, volume: { 1: "15" } });
  assert.deepEqual(s.background, { deposits: 2, exits: 1, internal: 0, depositors: 1, volume: { 1: "15" } });
});
