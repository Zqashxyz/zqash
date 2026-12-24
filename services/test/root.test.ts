// A delayed request and the root journal: 512 operations. The proof is not checked, the network is fake.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { ZERO, digestBytes, hex, u64le, type PoolConfig, type Statement } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { RelayDb } from "../src/relay-db.ts";
import { Relayer, agingRoots } from "../src/relayer.ts";
import { unix } from "../src/log.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey, me = Keypair.fromSeed(new Uint8Array(32).fill(6));
const pool: PoolConfig = { programId: key(1), pool: key(2), tree: key(3), cluster: new Uint8Array(32).fill(4), mints: [key(5)] };
const print = console.log, clock = Date.now;
console.log = () => {};
after(() => ((console.log = print), (Date.now = clock)));

function world(parallel = 100) {
  const db = new RelayDb(":memory:"), w = { seq: 1000n, down: false };
  const chain = {
    accounts: async (keys: PublicKey[]) => {
      if (w.down) throw new Error("the node is silent");
      const d = new Uint8Array(832 + 512 * 32);
      d.set(u64le(w.seq), 48);
      return keys.map((k) => (k.equals(pool.tree) ? { owner: pool.programId.toBase58(), lamports: 1n, data: d } : null));
    },
    rent: async () => 1000,
    // Taken to work and stopped at an empty wallet: we need nothing beyond the start here.
    balance: async () => 0n, rpc: { call: async () => [] },
  } as unknown as RpcChain;
  const relayer = new Relayer({ chain, db, key: me, parallel, rules: { pool, relayer: me.publicKey, params: 2, fees: { 1: 5n }, maxDelay: 86_400, verify: () => 0 } });
  const begun: string[] = [], get = db.get.bind(db);
  // #work reads the request from the database in its opening line.
  const add = async (n: number, rootSeq: bigint, delay = 80_000) => {
    const nf = (x: number) => [x, n, 0, 0, 0, 0, 0, 0];
    const statement: Statement = { program: pool.programId.toBytes(), pool: pool.pool.toBytes(), cluster: pool.cluster, params: 2, action: 1, asset: 1, amount: 10_000n, fee: 5n, recipient: key(9).toBytes(), relayer: me.publicKey.toBytes(), rootSeq, root: ZERO, nf1: nf(1), nf2: nf(2), cm1: nf(3), cm2: nf(4), ct1: new Uint8Array(72), ct2: new Uint8Array(72) };
    await relayer.submit({ statement, proof: new Uint8Array(8), notBefore: unix() + delay });
    return hex(digestBytes(statement.nf1));
  };
  const step = async (seconds = 21) => {
    const t = Date.now() + seconds * 1000;
    Date.now = () => t;
    begun.length = 0;
    db.get = (k) => (begun.push(k), get(k));
    await relayer.step();
    db.get = get;
    await relayer.idle();
    // The initial read of every request is its root, the second one is already work.
    return begun;
  };
  return { w, db, add, step };
}

test("a delayed request waits while the root is young and goes early when it ages", async () => {
  const x = world(), nf1 = await x.add(1, 1000n);
  await x.step();
  assert.deepEqual(await x.step(), [], "the root is fresh: waiting");
  x.w.seq = 1000n + 415n;
  assert.deepEqual(await x.step(), [], "97 operations left: still waiting");
  x.w.seq = 1000n + 416n;
  assert.deepEqual(await x.step(), [nf1], "96 left: sending, although the due time is a day away");
  assert.equal(x.db.get(nf1)!.state, "queued", "the request is not lost");
});
test("the request was replaced by a proof against a fresh root: waiting again", async () => {
  const x = world(), nf1 = await x.add(1, 1000n);
  await x.step();
  x.w.seq = 1410n;
  // A new proof of the same note.
  x.db.put(nf1, "00", { ...x.db.get(nf1)!.job!, statement: { ...x.db.get(nf1)!.job!.statement, rootSeq: 1n } }, unix() + 80_000);
  await x.add(1, 1400n);
  x.w.seq = 1450n;
  await x.step();
  assert.deepEqual(await x.step(), []);
});
test("the node is silent: requests whose time has come go on", async () => {
  const x = world(), nf1 = await x.add(1, 1000n, 100);
  await x.step();
  x.w.down = true;
  assert.deepEqual(await x.step(120), [nf1]);
});
test("a long queue with one root goes out completely: every send ages the others", () => {
  for (const queue of [1, 50, 140, 180]) {
    let last = 1000n, waiting = Array.from({ length: queue }, (_, i) => ({ nf1: String(i).padStart(3, "0"), rootSeq: 1000n }));
    for (let guard = 0; waiting.length && guard < 5000; guard++) {
      const go = agingRoots(waiting, last);
      // At most one request goes out per step, and as many operations come from others.
      if (go.length) {
        assert.ok(last - waiting.find((j) => j.nf1 === go[0])!.rootSeq < 508n, `queue ${queue}: the root was pushed out`);
        waiting = waiting.filter((j) => j.nf1 !== go[0]);
        last++;
      }
      last++;
    }
    assert.equal(waiting.length, 0);
  }
});
test("the oldest roots go ahead", () => {
  assert.deepEqual(agingRoots([{ nf1: "b", rootSeq: 40n }, { nf1: "a", rootSeq: 10n }, { nf1: "c", rootSeq: 400n }], 500n), ["a", "b"]);
});
