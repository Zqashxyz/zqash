// Coins in the hidden account: the whole path, crowds, refusals, a crash at every point, an account read by an older tab.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { Account, AccountError, AccountKey, MemoryStore, SOL, SealedStore, TAKE_GAS, coinAccount, coins, decode, decryptNote, encode, encryptNote, importKeyFile, exportKeyFile, plainCoin } from "../src/index.ts";
import { Crash, Crasher, TAKE, Wallet, World, options, settle } from "./sim.ts";

const ONE = 1_000_000_000n, COIN = 1_000_000n, code = (c: string) => (e: unknown) => e instanceof AccountError && e.code === c;
/** An account with 5 SOL and one fresh wallet with 1 SOL. */
async function start(issue = ONE) {
  const w = new World(), main = new Wallet(), key = AccountKey.generate(), store = new MemoryStore();
  w.add(w.sol, main.address, 100n * ONE);
  const a = await Account.open(options(w, key, store), true);
  await a.deposit(SOL, 5n * ONE, main.address);
  await settle(w, a, main);
  await a.issue(SOL, issue);
  await settle(w, a, null);
  return { w, main, key, store, a, fresh: a.wallets[0]!.address };
}
/** Somebody else hides the same coin. */
async function stranger(w: World, mint: string, amount = 5n * COIN) {
  const main = new Wallet(), a = await Account.open(options(w, AccountKey.generate(), new MemoryStore()), true);
  w.add(w.sol, main.address, 10n * ONE);
  await a.deposit(SOL, ONE, main.address);
  await settle(w, a, main);
  await a.issue(SOL, ONE / 10n);
  await settle(w, a, null);
  w.tokenAccount(a.wallets[0]!.address, new PublicKey(mint), amount, 2_039_280n, true);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  return a;
}

test("buy, hide, take out to another wallet, with everything on another device", async () => {
  const { w, a, key, fresh } = await start(), mint = w.mint(fresh, 700n * COIN);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  const [c] = coins.list(a);
  assert.deepEqual([c!.asset, c!.total, c!.max, c!.deposits, c!.mine, c!.others], [256, 700n * COIN, 700n * COIN, 1, 1, 0]);
  assert.equal(w.held(fresh, mint), 0n);
  assert.equal(w.sol.get(fresh), undefined, "SOL and the rent of the empty token account came back too");
  assert.deepEqual(a.history.slice(0, 2).map((h) => [h.type, h.asset, h.walletIndex]), [["return", SOL, 0], ["hide", 256, 0]]);

  await stranger(w, mint);
  await a.tick();
  assert.deepEqual([coins.list(a)[0]!.deposits, coins.list(a)[0]!.mine, coins.list(a)[0]!.others], [2, 1, 1]);
  const before = a.balance(SOL).total, id = await coins.takeOut(a, 256, 300n * COIN, 600);
  await a.tick();
  await a.tick();
  // Both requests are with the relayer and wait for the same time: the tab is closed now.
  assert.deepEqual(a.operations.slice(-2).map((o) => [o.kind, o.state]), [["issue", "sent"], ["take", "sent"]]);
  assert.equal(coins.list(a)[0]!.available, 0n);
  for (let i = 0; i < 40; i++) w.advance(20);
  const b = await Account.open(options(w, importKeyFile(exportKeyFile(key)), new MemoryStore()), true);
  await b.tick();
  await a.tick();
  assert.equal(a.operations.find((o) => o.id === id)!.state, "done");
  const to = b.wallets[1]!.address;
  assert.notEqual(to, fresh);
  assert.equal(w.held(to, mint), 300n * COIN);
  assert.equal(w.sol.get(to), TAKE_GAS);
  assert.equal(a.balance(SOL).total, before - TAKE_GAS - TAKE);
  assert.deepEqual(coins.list(b), coins.list(a));
  assert.deepEqual(b.history, a.history);
  assert.deepEqual(b.wallets, a.wallets);
  assert.equal(coins.list(b)[0]!.total, 400n * COIN);
  assert.deepEqual(b.history.slice(0, 2).map((h) => [h.type, h.address, h.walletIndex]), [["take", to, 1], ["issue", to, 1]]);
  // The rest through Now, sold there, the SOL returns the usual way.
  const rest = await coins.takeOut(b, 256, 400n * COIN, 3600);
  await b.tick();
  await b.hurry(rest);
  await settle(w, b, null);
  assert.equal(w.held(b.wallets[2]!.address, mint), 400n * COIN);
  assert.deepEqual(coins.list(b), []);
  assert.equal(w.vault[256], 5n * COIN, "only the coins of the stranger are left");
});
test("no SOL on the wallet: a little comes from the hidden balance first", async () => {
  const { w, a, fresh } = await start(), mint = w.mint(fresh, 9n * COIN);
  w.add(w.sol, fresh, -ONE);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  assert.equal(coins.list(a)[0]!.total, 9n * COIN);
  assert.deepEqual(a.operations.map((o) => [o.kind, o.state]).slice(2), [["hide", "done"], ["return", "done"], ["topup", "done"]]);
  assert.deepEqual(a.history.map((h) => h.type), ["return", "hide", "topup", "issue", "deposit"]);
  assert.equal(a.wallets.length, 1);

  // And none in the account either: said plainly, the coin stays on the wallet, nothing is lost.
  const x = await start(), m2 = x.w.mint(x.fresh, 9n * COIN);
  x.w.add(x.w.sol, x.fresh, -ONE);
  await x.a.withdraw(SOL, await x.a.maxSpend(SOL), x.main.address);
  await settle(x.w, x.a, null);
  await x.a.sendBack(0, [], [m2]);
  for (let i = 0; i < 5; i++) await x.a.tick();
  const hide = x.a.operations.find((o) => o.kind === "hide")!;
  assert.deepEqual([hide.state, hide.error, hide.failures], ["planned", "no-gas", 3]);
  assert.equal(x.w.held(x.fresh, m2), 9n * COIN);
  await x.a.cancel(hide.id);
});
test("coins that are not taken in", async () => {
  const { w, a, fresh } = await start();
  for (const o of [{ ext: [18, 19, 1] }, { ext: [14] }, { ext: [12] }, { ext: [26] }, { freeze: true }, { freeze: true, t22: false }]) {
    const mint = w.mint(fresh, COIN, o);
    assert.equal(plainCoin(w.mints.get(mint), new PublicKey(mint)), null);
    await a.sendBack(0, [], [mint]);
    for (let i = 0; i < 4; i++) await a.tick();
    const [hide, back] = a.operations.slice(-2);
    assert.deepEqual([hide!.state, hide!.error, back!.state], ["planned", "coin", "planned"]);
    await a.cancel(hide!.id);
    await a.cancel(back!.id);
    assert.equal(w.held(fresh, mint), COIN);
  }
  assert.ok(plainCoin(w.mints.get(w.mint(fresh, COIN, { t22: false })), new PublicKey(1)));
  // Switched off in the program: no way in, but the way out stays.
  const mint = w.mint(fresh, 5n * COIN);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  w.bagsOpen = false;
  await coins.takeOut(a, 256, 5n * COIN);
  await settle(w, a, null);
  assert.equal(w.held(a.wallets[1]!.address, mint), 5n * COIN);
});
test("limits of taking out", async () => {
  const { w, a, fresh, main } = await start(), mint = w.mint(fresh, 5n * COIN);
  await assert.rejects(coins.takeOut(a, 256, COIN), code("insufficient"));
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  for (const n of [3n, 4n]) {
    await a.issue(SOL, ONE / 10n);
    await settle(w, a, null);
    const x = a.wallets.at(-1)!;
    w.tokenAccount(x.address, new PublicKey(mint), n * COIN, 2_039_280n, true);
    await a.sendBack(x.index, [], [mint]);
    await settle(w, a, null);
  }
  const [c] = coins.list(a);
  assert.deepEqual([c!.total, c!.max, c!.mine], [12n * COIN, 9n * COIN, 3]);
  await assert.rejects(coins.takeOut(a, 256, 10n * COIN), code("insufficient"));
  await coins.takeOut(a, 256, 9n * COIN);
  await assert.rejects(coins.takeOut(a, 256, 9n * COIN), code("insufficient"), "the notes are taken");
  await settle(w, a, null);
  assert.equal(coins.list(a)[0]!.total, 3n * COIN);
  // Cancelled as one, before the relayer has anything.
  const id = await coins.takeOut(a, 256, COIN);
  await a.cancel(id);
  assert.ok(a.operations.slice(-2).every((o) => o.state === "cancelled"));
  await a.withdraw(SOL, await a.maxSpend(SOL), main.address);
  await settle(w, a, null);
  await assert.rejects(coins.takeOut(a, 256, COIN), code("no-gas"));
});
test("a coin does not leave without the issue that pays for it", async () => {
  const { w, a, fresh } = await start(), mint = w.mint(fresh, 5n * COIN);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  await coins.takeOut(a, 256, COIN);
  await a.tick();
  // The issue is lost by the relayer, only the coin request is left.
  const issue = a.operations.at(-2)! as any, nf = [...w.jobs].find(([, j]) => String(j.statement.nf1) === String(issue.statement.nf1))![0];
  w.jobs.delete(nf);
  w.advance(20);
  assert.equal(w.vault[256], 5n * COIN);
  await settle(w, a, null);
  assert.equal(w.held(a.wallets[1]!.address, mint), COIN, "the account sent it again");
});
test("an older tab has read on without coins: everything is read once more", async () => {
  const { w, a, key, store, fresh } = await start(), mint = w.mint(fresh, 5n * COIN);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
  const before = coins.list(a), b = await Account.open(options(w, key, store));
  // The older code keeps the ledger without the two fields.
  const scope = { cluster: w.cfg.cluster, pool: w.cfg.pool.toBytes() }, sealed = new SealedStore(store, key.storageKey(scope), key.storageName(scope));
  const state = decode<any>((await sealed.get("state"))!);
  delete state.ledger.coins;
  delete state.ledger.coinCursor;
  await sealed.put({ state: encode(state) });
  await b.tick();
  assert.deepEqual(coins.list(b), before);
  assert.deepEqual(b.balance(SOL), a.balance(SOL));
});
test("a wide number inside the encrypted note, narrow ones as before", () => {
  const key = new Uint8Array(32).fill(3), note = (asset: number) => decryptNote(key, encryptNote(key, { asset, kind: 0, tag: 7, amount: 5n, number: 9n }))!;
  for (const asset of [1, 2, 255, 256, 257, 512, 65_536, 2 ** 30]) assert.deepEqual(note(asset), { asset, kind: 0, tag: 7, amount: 5n, number: 9n });
  const data = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
  assert.deepEqual(decryptNote(key, encryptNote(key, { asset: 1, kind: 0, tag: 1, amount: 5n, number: 9n, data }))!.data, data);
});

// A crash before and after every call to the network, the relayer, the prover and the storage.
for (const name of ["hide", "hide without SOL", "take out"]) {
  test(`crash at every point: ${name}`, async (t) => {
    let points = 0;
    for (let at = 0; ; at++) {
      let any = false;
      for (const after of [false, true]) {
        const { w, key, store, a, fresh } = await start(), mint = w.mint(fresh, 9n * COIN), out = name === "take out";
        if (name === "hide without SOL") w.add(w.sol, fresh, -ONE);
        if (out) (await a.sendBack(0, [], [mint]), await settle(w, a, null));
        const total = w.totalSol(), ops = a.operations.length, act = (x: Account) => (out ? coins.takeOut(x, 256, 4n * COIN, 60) : x.sendBack(0, [], [mint])), c = new Crasher();
        c.at = at;
        c.after = after;
        let crashed = false;
        try {
          const x = await Account.open(options(w, key, store, c));
          await act(x);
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
        if (x.operations.length === ops) await act(x);
        await settle(w, x, null, 150);
        assert.equal(w.totalSol(), total, where + ": SOL");
        assert.equal(coins.list(x)[0]!.total, w.vault[256], where + ": coins in the pool");
        assert.equal(coins.list(x)[0]!.total, out ? 5n * COIN : 9n * COIN, where);
        if (out) {
          assert.equal(w.held(x.wallets[1]!.address, mint), 4n * COIN, where);
          assert.equal(w.sol.get(x.wallets[1]!.address), TAKE_GAS, where);
          assert.equal(x.wallets.length, 2, where);
          assert.equal(w.paidOut.get(coinAccount(w.coins[0]!, new PublicKey(x.wallets[1]!.address)).toBase58()), 1, where);
        } else assert.equal(w.log.filter((e) => e.event.type === "deposit" && e.event.asset === 256).length, 1, where);
      }
      if (!any) break;
    }
    t.diagnostic(`${name}: ${points} crashes`);
    assert.ok(points > 40);
  });
}
