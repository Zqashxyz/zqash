// Dark orders in the account: placing, sales, cancel, another device, a crash at every point.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, AccountError, AccountKey, MemoryStore, SOL, SealedStore, coins, decode, encode, exportKeyFile, importKeyFile, limits, openLimit, sealLimit } from "../src/index.ts";
import { Crash, Crasher, ORDER, Wallet, World, options, settle } from "./sim.ts";

const ONE = 1_000_000_000n, COIN = 1_000_000n, DAY = 86_400, code = (c: string) => (e: unknown) => e instanceof AccountError && e.code === c;
/** 5 SOL and 100 hidden coins worth 1 SOL. */
async function start() {
  const w = new World(), main = new Wallet(), key = AccountKey.generate(), store = new MemoryStore();
  w.add(w.sol, main.address, 100n * ONE);
  const a = await Account.open(options(w, key, store), true);
  await a.deposit(SOL, 6n * ONE, main.address);
  await settle(w, a, main);
  await a.issue(SOL, ONE);
  await settle(w, a, null);
  const mint = w.mint(a.wallets[0]!.address, 100n * COIN);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  w.coinRate = 10;
  return { w, main, key, store, a, mint };
}
const HALVES = [{ amount: 50n * COIN, minOut: ONE }, { amount: 50n * COIN, minOut: (5n * ONE) / 2n }];
const device = (w: World, key: AccountKey) => Account.open(options(w, importKeyFile(exportKeyFile(key)), new MemoryStore()), true);

test("half at 2x, the rest at 5x: the tab is closed, everything sells itself", async () => {
  const { w, a, key } = await start(), sol = a.balance(SOL).total;
  const id = await limits.place(a, 256, HALVES, 7 * DAY, ONE);
  await settle(w, a, null);
  assert.equal(a.operations.find((o) => o.id === id)!.kind, "fee", "the first half carries the whole operation on the screens");
  assert.deepEqual([a.operations.find((o) => o.id === id)!.state, coins.list(a), a.balance(SOL).total], ["done", [], sol - ORDER]);
  const [o] = limits.list(a);
  assert.deepEqual([o!.state, o!.asset, o!.worth, o!.parts.map((p) => p.minOut)], ["open", 256, ONE, HALVES.map((p) => p.minOut)]);
  // Nobody opens the account. The price grows, the targets are not public before that.
  const seen = JSON.stringify(w.log.at(-1), (_, x) => (typeof x === "bigint" ? String(x) : x));
  for (const p of HALVES) assert.ok(!seen.includes(`"${p.minOut}"`));
  w.advance(DAY);
  assert.equal(w.limits.size, 1);
  w.coinRate = 21;
  w.advance(DAY);
  w.coinRate = 55;
  w.advance(DAY);
  const got = 50n * COIN * 21n + 50n * COIN * 55n;
  for (const x of [a, await device(w, key)]) {
    await x.tick();
    assert.equal(x.balance(SOL).total, sol - ORDER + got);
    const [done] = limits.list(x);
    assert.deepEqual([done!.state, done!.parts.map((p) => p.got), done!.worth], ["sold", [50n * COIN * 21n, 50n * COIN * 55n], ONE]);
    assert.deepEqual(x.history.slice(0, 3).map((h) => [h.type, h.got]), [["sold", 50n * COIN * 55n], ["sold", 50n * COIN * 21n], ["placed", undefined]]);
  }
  // The proceeds are ordinary notes: they can be spent.
  await a.issue(SOL, 7n * ONE);
  await settle(w, a, null);
  assert.equal(w.sol.get(a.wallets[1]!.address), 7n * ONE);
  assert.equal(w.vault[256], 0n);
});
test("cancel from another device after the first sale, then a new order for what came back", async () => {
  const { w, a, key } = await start();
  await limits.place(a, 256, HALVES, DAY, ONE);
  await settle(w, a, null);
  w.coinRate = 20;
  w.advance(20);
  const b = await device(w, key);
  await b.tick();
  const [o] = limits.list(b);
  assert.deepEqual([o!.state, o!.parts[0]!.got, o!.parts[1]!.got], ["open", ONE, undefined]);
  await limits.cancel(b, o!.nf1);
  assert.equal(limits.list(b)[0]!.cancelling, true);
  await settle(w, b, null);
  assert.deepEqual([limits.list(b)[0]!.state, limits.list(b)[0]!.back, coins.list(b)[0]!.available], ["cancelled", 50n * COIN, 50n * COIN]);
  await assert.rejects(limits.cancel(b, o!.nf1), code("not-cancellable"));
  await a.tick();
  assert.deepEqual(limits.list(a), limits.list(b));
  await limits.place(b, 256, [{ amount: 50n * COIN, minOut: ONE }], DAY, 0n);
  await settle(w, b, null);
  w.advance(20);
  await b.tick();
  assert.equal(limits.list(b)[0]!.state, "sold");
});
test("nobody reached the price: the coins come back by themselves", async () => {
  const { w, a } = await start(), sol = a.balance(SOL).total;
  await limits.place(a, 256, HALVES, 3600, ONE);
  await settle(w, a, null);
  w.advance(3700);
  await a.tick();
  assert.deepEqual([limits.list(a)[0]!.state, coins.list(a)[0]!.total, a.balance(SOL).total], ["expired", 100n * COIN, sol - ORDER]);
  assert.equal(a.history[0]!.type, "unsold");
});
test("the filler lost the targets: the account gives them again; the relayer is silent: a cancel goes again", async () => {
  const { w, a } = await start();
  await limits.place(a, 256, [{ amount: 100n * COIN, minOut: 2n * ONE }], DAY, ONE);
  await settle(w, a, null);
  w.targets.clear();
  w.coinRate = 30;
  w.advance(200);
  assert.equal(w.limits.size, 1, "nobody can sell it without the target");
  await a.tick();
  w.advance(20);
  await a.tick();
  assert.equal(limits.list(a)[0]!.state, "sold");

  const x = await start(), cancel = x.w.limitPort.cancel;
  await limits.place(x.a, 256, HALVES, DAY, ONE);
  await settle(x.w, x.a, null);
  x.w.limitPort.cancel = async () => { throw new Error("HTTP 503"); };
  await limits.cancel(x.a, limits.list(x.a)[0]!.nf1);
  x.w.advance(20);
  assert.equal(await x.a.tick(), true, "there is something to finish");
  x.w.limitPort.cancel = cancel;
  const again = await Account.open(options(x.w, x.key, x.store));
  await settle(x.w, again, null);
  assert.equal(limits.list(again)[0]!.state, "cancelled");
});
test("what cannot be placed", async () => {
  const { w, a, main } = await start(), part = (amount: bigint, minOut = ONE) => [{ amount, minOut }];
  for (const [p, life] of [[[], DAY], [part(COIN, 9_999_999n), DAY], [part(0n), DAY], [part(COIN), 7 * DAY + 1], [part(COIN), 60], [Array(5).fill(part(COIN)[0]), DAY]] as const) await assert.rejects(limits.place(a, 256, [...p], life, 0n), code("order-terms"));
  await assert.rejects(limits.place(a, 256, part(101n * COIN), DAY, 0n), code("insufficient"));
  await assert.rejects(limits.place(a, 257, part(COIN), DAY, 0n), code("insufficient"));
  const id = await limits.place(a, 256, part(COIN), DAY, 0n);
  await assert.rejects(limits.place(a, 256, part(COIN), DAY, 0n), code("insufficient"), "the one before has not chosen its coins");
  await a.cancel(id);
  assert.ok(a.operations.slice(-2).every((o) => o.state === "cancelled"));
  // The relayer refuses before the fee: nothing is spent, the coin stays.
  const submit = w.relay.submit, sol = a.balance(SOL).total;
  await limits.place(a, 256, part(COIN), DAY, 0n);
  w.relay.submit = async (j) => { await submit(j); Object.assign([...w.jobs.values()].at(-1)!, { status: { state: "rejected", reason: "orders are full" } }); };
  for (let i = 0; i < 4; i++) await a.tick();
  assert.deepEqual(a.operations.slice(-2).map((o) => [o.kind, o.state]), [["fee", "cancelled"], ["limit", "cancelled"]]);
  assert.deepEqual([a.balance(SOL).available, coins.list(a)[0]!.available], [sol, 100n * COIN]);
  w.relay.submit = submit;
  await a.withdraw(SOL, await a.maxSpend(SOL), main.address);
  await settle(w, a, null);
  await assert.rejects(limits.place(a, 256, part(COIN), DAY, 0n), code("no-gas"));
});
test("an older tab has read on without orders: everything is read once more", async () => {
  const { w, a, key, store } = await start();
  await limits.place(a, 256, HALVES, DAY, ONE);
  await settle(w, a, null);
  const before = limits.list(a), scope = { cluster: w.cfg.cluster, pool: w.cfg.pool.toBytes() }, sealed = new SealedStore(store, key.storageKey(scope), key.storageName(scope)), state = decode<any>((await sealed.get("state"))!);
  delete state.ledger.limits;
  delete state.ledger.limitCursor;
  await sealed.put({ state: encode(state) });
  const b = await Account.open(options(w, key, store));
  await b.tick();
  assert.deepEqual(limits.list(b), before);
});
test("the sealed part of an order opens only with its own key", () => {
  const k = new Uint8Array(32).fill(1), s = { number: 2n ** 64n - 1n, minOuts: [1n, 2n ** 63n, 3n], worth: 7n }, c = sealLimit(k, s);
  assert.equal(c.length, 96);
  assert.deepEqual(openLimit(k, c), s);
  assert.equal(openLimit(new Uint8Array(32), c), null);
  c[50]! ^= 1;
  assert.equal(openLimit(k, c), null);
});

for (const name of ["place", "cancel"]) {
  test(`crash at every point: ${name}`, async (t) => {
    let points = 0;
    for (let at = 0; ; at++) {
      let any = false;
      for (const after of [false, true]) {
        const { w, key, store, a } = await start(), sol = a.balance(SOL).total, ops = a.operations.length, c = new Crasher();
        const place = (x: Account) => limits.place(x, 256, HALVES, DAY, ONE), drop = async (x: Account) => { const o = limits.list(x)[0]!; if (o.state === "open") await limits.cancel(x, o.nf1); };
        if (name === "cancel") (await place(a), await settle(w, a, null));
        c.at = at;
        c.after = after;
        let crashed = false;
        try {
          const x = await Account.open(options(w, key, store, c));
          await (name === "place" ? place(x) : drop(x));
          await settle(w, x, null, 100);
        } catch (e) {
          if (!(e instanceof Crash)) throw e;
          crashed = true;
        }
        if (!crashed) continue;
        any = true;
        points++;
        w.advance(at % 3 ? 0 : 90);
        const where = `point ${at} ${c.names[at]} ${after ? "after" : "before"}`, x = await Account.open(options(w, key, store));
        if (name === "place" && x.operations.length === ops) await place(x);
        if (name === "cancel") (await x.tick(), await drop(x));
        await settle(w, x, null, 150);
        assert.deepEqual([limits.list(x).length, limits.list(x)[0]!.state], [1, name === "place" ? "open" : "cancelled"], where);
        assert.equal(x.balance(SOL).total, sol - ORDER, where + ": the fee is paid once");
        assert.equal(w.vault[256], 100n * COIN, where);
        if (name === "place") {
          w.coinRate = 50;
          w.advance(20);
          await x.tick();
          assert.equal(x.balance(SOL).total, sol - ORDER + 5n * ONE, where + ": sold");
        } else assert.equal(coins.list(x)[0]!.available, 100n * COIN, where);
      }
      if (!any) break;
    }
    t.diagnostic(`${name}: ${points} crashes`);
    assert.ok(points > (name === "place" ? 40 : 8));
  });
}
