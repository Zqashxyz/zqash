// The queue with one rent deposit: first come, first served, and everybody sees an honest place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import type { RpcChain } from "../client/index.ts";
import type { Job } from "../src/check.ts";
import { unix } from "../src/log.ts";
import { RelayDb } from "../src/relay-db.ts";
import { Relayer } from "../src/relayer.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)), id = (c: string) => c.repeat(64);
test("one at a time: place and wait, a delayed request joins the end when its time comes", async () => {
  const db = new RelayDb(":memory:"), hold = Promise.withResolvers<never>();
  hold.promise.catch(() => {});
  // The network does not answer: the running request stays running.
  const chain = { accounts: () => hold.promise, rent: async () => 1, balance: async () => 0n, rpc: { call: async () => [] } } as unknown as RpcChain;
  const pool = { programId: key(1).publicKey, pool: key(2).publicKey, tree: key(3).publicKey, cluster: new Uint8Array(32), mints: [] };
  const relayer = new Relayer({ chain, db, key: key(4), parallel: 1, rules: { pool, relayer: key(4).publicKey, params: 3, fees: {}, maxDelay: 3600, verify: () => 0 } });
  const digest = [1, 2, 3, 4, 5, 6, 7, 8], job = { statement: { nf1: digest, nf2: digest, action: 0, recipient: new Uint8Array(32), rootSeq: 0n }, proof: new Uint8Array(4) } as unknown as Job;
  // "f" arrives ahead of "a": the order of keys must not matter.
  db.put(id("f"), id("1"), job, 0);
  await relayer.step();
  db.put(id("e"), id("2"), job, 0);
  await relayer.step();
  db.put(id("a"), id("3"), job, 0);
  db.put(id("b"), id("4"), job, unix() + 2);
  await relayer.step();
  const place = (c: string) => { const s = relayer.status(id(c)); return "queue" in s ? s.queue : undefined; };
  assert.deepEqual([place("f"), place("e")?.ahead, place("a")?.ahead, place("b")], [undefined, 1, 2, undefined]);
  assert.ok(place("a")!.wait > place("e")!.wait);
  await new Promise((r) => setTimeout(r, 2100));
  db.put(id("0"), id("5"), job, 0);
  await relayer.step();
  assert.equal(place("a")?.ahead, 2, "nobody jumps the queue");
  assert.deepEqual([place("0")?.ahead, place("b")?.ahead].sort(), [3, 4]);
  db.finish(id("e"), "rejected", "x", unix());
  await relayer.step();
  assert.equal(place("a")?.ahead, 1);
});
