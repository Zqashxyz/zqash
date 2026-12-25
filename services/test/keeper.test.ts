// Keeper of dark orders: it never sells below a target, a cancel does not wait for the market, many small orders do not stop the rest. The network is fake.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { cancelHash, digestBytes, hex, limitAddress, targetHash, type SeenEvent, type Target } from "../../packages/account/src/index.ts";
import { SwapError } from "../../packages/swap/src/index.ts";
import { poolConfig, type PoolFile, type RpcChain } from "../client/index.ts";
import { Keeper } from "../src/keeper.ts";
import { unix } from "../src/log.ts";
import { jupiterMarket, testMarket, type CoinMarket } from "../src/market.ts";
import { OrdersDb } from "../src/orders-db.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)), me = key(6), program = key(1).publicKey;
const file: PoolFile = { cluster: "localnet", genesis: base58.encode(new Uint8Array(32).fill(4)), program: program.toBase58(), pool: key(2).publicKey.toBase58(), tree: key(3).publicKey.toBase58(), mints: [key(5).publicKey.toBase58()], depositFeeBps: 0, params: 2 }, pool = poolConfig(file);
const print = console.log, clock = Date.now, lines: string[] = [];
console.log = (...x) => void lines.push(x.join(" "));
after(() => ((console.log = print), (Date.now = clock)));

const SECRET = new Uint8Array(32).fill(7), partial = (i: number) => digestBytes([i + 1, 2, 3, 4, 5, 6, 7, 8] as never);
interface Opt { targets?: bigint[]; life?: number; mint?: number }
function world(market: CoinMarket, o: { quotes?: number } = {}) {
  Date.now = clock;
  const events: SeenEvent[] = [], accounts = new Map<string, Uint8Array>(), sent: { ix: number; data: Uint8Array; order: string }[] = [], db = new OrdersDb(":memory:");
  const w = { room: 10n ** 12n, status: "ok", sol: 10n ** 10n, published: [] as string[], feedDown: false };
  const chain = {
    accounts: async (k: unknown[]) => k.map((x) => {
      const p = new Uint8Array(1000);
      new DataView(p.buffer).setBigUint64(296, w.room, true);
      const d = String(x) === file.pool ? p : accounts.get(String(x));
      return d ? { owner: file.program, lamports: 1n, data: d } : null;
    }),
    balance: async () => w.sol, blockhash: async () => ({ blockhash: base58.encode(new Uint8Array(32).fill(5)), lastValidBlockHeight: 100 }), blockHeight: async () => 1, status: async () => w.status,
    send: async (raw: Uint8Array) => {
      const m = VersionedTransaction.deserialize(raw).message, ours = m.compiledInstructions.filter((i) => m.staticAccountKeys[i.programIdIndex]!.equals(program));
      for (const i of ours) sent.push({ ix: i.data[0]!, data: i.data, order: m.staticAccountKeys[i.accountKeyIndexes[0]!]!.toBase58() });
    },
    rpc: { call: async () => file.genesis },
  } as unknown as RpcChain;
  const keeper = new Keeper({ chain, key: me, pool: file, feed: { events: async (n) => { if (w.feedDown) throw new Error("no data"); return events.slice(n); } }, db, market, publish: (x) => (w.published = x), keep: 100_000n, priceMs: 0, ...o });
  return {
    w, db, sent, keeper, events,
    add({ targets = [1_000_000_000n], life = 86_400, mint = 9 }: Opt = {}) {
      const nf1 = crypto.getRandomValues(new Uint8Array(32)), t: Target[] = targets.map((minOut, i) => ({ minOut, partial: partial(i) })), address = limitAddress(pool, nf1)[0].toBase58(), id = hex(nf1), deadline = BigInt(unix() + life);
      const d = new Uint8Array(392), v = new DataView(d.buffer);
      d.set(pool.pool.toBytes(), 8);
      d.set(key(8).publicKey.toBytes(), 104);
      d.set(cancelHash(SECRET), 168);
      v.setBigInt64(200, deadline, true);
      d[230] = t.length;
      t.forEach((x, i) => (v.setBigUint64(232 + i * 40, 1_000_000n, true), d.set(targetHash(x), 240 + i * 40)));
      accounts.set(address, d);
      events.push({ signature: id, time: 0, event: { type: "transact", action: 3, asset: 256, amount: BigInt(t.length) * 1_000_000n, nf1, coin: { mint: key(mint).publicKey.toBytes(), t22: true, decimals: 6 }, limit: { deadline, refundPartial: partial(9), cancel: cancelHash(SECRET), parts: t.map((x) => ({ amount: 1_000_000n, target: targetHash(x) })), sealed: new Uint8Array(96) } } } as unknown as SeenEvent);
      db.put(id, t, Number(deadline));
      return { id, t, address, nf1, gone: () => accounts.delete(address), sold: (part: number) => v.setBigUint64(232 + part * 40, 0n, true) };
    },
    async go(forward = 0) {
      const t = Date.now() + forward * 1000;
      Date.now = () => t;
      await keeper.step().catch(() => {});
      await keeper.idle();
    },
    parts: () => sent.filter((x) => x.ix === 20).map((x) => x.data[1]),
  };
}

test("sells at the target and not a lamport below it, the cheapest part first", async () => {
  let rate = 900;
  const x = world(testMarket(() => rate)), o = x.add({ targets: [3_000_000_000n, 1_000_000_000n] });
  await x.go();
  assert.equal(x.sent.length, 0);
  // The gas fee is on top: the target itself is not enough.
  rate = 1000;
  await x.go(20);
  assert.equal(x.sent.length, 0);
  rate = 1001;
  await x.go(20);
  assert.deepEqual(x.sent.slice(0, 2).map((s) => s.ix), [20, 21]);
  assert.deepEqual([...new Set(x.parts())], [1]);
  const pay = new DataView(x.sent[1]!.data.slice().buffer);
  assert.deepEqual([pay.getBigUint64(1, true), pay.getBigUint64(42, true)], [1_000_000_000n, 1_001_000_000n - 100_000n]);
  o.sold(1);
  x.sent.length = 0;
  await x.go(20);
  assert.equal(x.sent.length, 0);
  rate = 3100;
  await x.go(20);
  assert.deepEqual([...new Set(x.parts())], [0]);
});
test("a cancel goes at once, without a market and without targets; without the secret only after the deadline", async () => {
  const down: CoinMarket = { needs: 0n, prices: async () => { throw new Error("down"); }, build: async () => { throw new SwapError("limited", "429", 600); } };
  const x = world(down), a = x.add(), b = x.add({ life: 600 });
  await x.go();
  assert.equal(x.sent.length, 0);
  x.db.cancel(a.id, SECRET, unix() + 1000);
  await x.go(5);
  const closing = () => [...new Set(x.sent.filter((s) => s.ix === 22).map((s) => s.order + s.data.length))];
  assert.deepEqual(closing(), [a.address + 33]);
  assert.deepEqual(new Uint8Array(x.sent[0]!.data.slice(1)), SECRET);
  a.gone();
  await x.go(700);
  assert.deepEqual(closing(), [a.address + 33, b.address + 1]);
  // The pool data is down: what is known is still returned.
  const y = world(down), c = y.add({ life: 600 });
  await y.go();
  y.w.feedDown = true;
  y.db.drop(c.id);
  await y.go(700);
  assert.deepEqual([...new Set(y.sent.map((s) => s.ix))], [22]);
});
test("cancelled while we asked for the route: no sale", async () => {
  const m = testMarket(() => 2000);
  const x = world({ ...m, build: async (a) => (x.db.cancel(o.id, SECRET, unix() + 1000), m.build(a)) }), o = x.add();
  await x.go();
  assert.equal(x.sent.length, 0);
  await x.go(5);
  assert.deepEqual([...new Set(x.sent.map((s) => s.ix))], [22]);
});
test("wrong targets, a full pool, an order that has ended, no SOL: nothing is sent", async () => {
  const x = world(testMarket(() => 2000)), a = x.add();
  x.db.put(a.id, [{ minOut: 1n, partial: partial(0) }], unix() + 1000);
  await x.go();
  assert.deepEqual([x.sent.length, x.db.get(a.id)], [0, null]);
  const y = world(testMarket(() => 2000));
  y.add();
  y.w.room = 999_999_999n;
  await y.go();
  assert.equal(y.sent.length, 0);
  assert.ok(lines.some((l) => l.includes("no room in the pool")));
  y.w.room = 5_000_000_000n;
  await y.go(31);
  assert.ok(y.sent.length > 0, "there is room again");
  const z = world(testMarket(() => 2000));
  z.add().gone();
  await z.go();
  const p = world(testMarket(() => 2000));
  p.add();
  p.w.sol = 1000n;
  await p.go();
  assert.equal(z.sent.length + p.sent.length, 0);
});
test("the sale did not go through: it is tried again, and less and less often", async () => {
  const x = world(testMarket(() => 2000));
  x.add();
  x.w.status = "failed";
  for (let i = 0; i < 60; i++) await x.go(10);
  const n = x.parts().length;
  assert.ok(n >= 4 && n <= 24, String(n));
  x.w.status = "ok";
  await x.go(700);
  assert.ok(x.parts().length > n);
});
test("300 small orders far from their price: one question about the price, no quotes, the ripe one is sold at once", async () => {
  let prices = 0, builds = 0;
  const m = testMarket(() => 1100), x = world({ ...m, prices: (l) => (prices++, m.prices(l)), build: (a) => (builds++, m.build(a)) });
  for (let i = 0; i < 300; i++) x.add({ targets: [5_000_000_000n] });
  const ripe = x.add();
  await x.go();
  assert.deepEqual([prices, builds], [1, 1]);
  assert.equal(x.sent[0]!.order, ripe.address);
  assert.equal(x.w.published.length, 301);
});
test("many orders near the price that never fill: the limit of quotes holds, nobody is pushed out", async () => {
  const asked: string[] = [], m = testMarket(() => 990);
  const x = world({ ...m, build: async (a) => { asked.push(String(a.minOut)); throw new SwapError("price", "no"); } }, { quotes: 20 });
  for (let i = 0; i < 40; i++) x.add({ targets: [1_000_000_000n + BigInt(i)] });
  for (let i = 0; i < 40; i++) await x.go(5);
  assert.ok(asked.length <= 20 * 5, String(asked.length));
  assert.equal(new Set(asked).size, 40, "everyone had a turn");
});
test("a route of the pump.fun curve fits: 36 accounts and no address tables; a longer one is asked for again", async () => {
  const asked: string[] = [], M = key(9).publicKey, m = (k = Keypair.generate().publicKey, isSigner = false) => ({ pubkey: k.toBase58(), isSigner, isWritable: true });
  const fake = (async (u: string) => {
    const max = new URL(u).searchParams.get("maxAccounts");
    if (max) return asked.push(max), Response.json({ outAmount: "1100000000", slippageBps: 50 });
    if (u.includes("/price")) return Response.json({ So11111111111111111111111111111111111111112: { usdPrice: 100, decimals: 9 }, [M.toBase58()]: { usdPrice: 110, decimals: 6 } });
    return Response.json({ computeUnitLimit: 300_000, setupInstructions: [], swapInstruction: { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [m(me.publicKey, true), ...Array.from({ length: asked.length < 2 ? 55 : 36 }, () => m())], data: "AAAA" }, cleanupInstruction: null, addressLookupTableAddresses: [] });
  }) as unknown as typeof fetch;
  const x = world(jupiterMarket({ microLamports: 20_000, fetch: fake }));
  x.add();
  await x.go();
  assert.deepEqual(asked, ["48", "40"]);
  assert.deepEqual(x.sent.slice(0, 2).map((s) => s.ix), [20, 21]);
});
test("jupiter: prices in lamports for the smallest unit, 429 is a pause", async () => {
  const M = key(9).publicKey.toBase58(), SOL = "So11111111111111111111111111111111111111112";
  const make = (r: () => Response) => jupiterMarket({ microLamports: 0, fetch: (async () => r()) as unknown as typeof fetch });
  const p = await make(() => Response.json({ [SOL]: { usdPrice: 100, decimals: 9 }, [M]: { usdPrice: 0.0001, decimals: 6 } })).prices([M, "x"]);
  assert.deepEqual([p.size, Math.abs(p.get(M)! - 0.001) < 1e-12], [1, true]);
  await assert.rejects(make(() => new Response("", { status: 429, headers: { "retry-after": "9" } })).prices([M]), (e: SwapError) => e.kind === "limited" && e.wait === 9);
});
