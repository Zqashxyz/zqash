// How many wallets of other people hide a coin: whoever has taken everything out does not count.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { Account, AccountKey, MemoryStore, SOL, SealedStore, coins, decode, encode, limits } from "../src/index.ts";
import { Wallet, World, options, settle } from "./sim.ts";

const ONE = 1_000_000_000n, COIN = 1_000_000n, DAY = 86_400;
/** An account with SOL and one fresh wallet. */
async function person(w: World) {
  const main = new Wallet(), key = AccountKey.generate(), store = new MemoryStore(), a = await Account.open(options(w, key, store), true);
  w.add(w.sol, main.address, 10n * ONE);
  await a.deposit(SOL, 4n * ONE, main.address);
  await settle(w, a, main);
  await a.issue(SOL, ONE / 10n);
  await settle(w, a, null);
  return { a, key, store };
}
async function hide(w: World, a: Account, mint: string, amount: bigint) {
  w.tokenAccount(a.wallets[0]!.address, new PublicKey(mint), amount, 2_039_280n, true);
  await a.sendBack(0, [], [mint]);
  await settle(w, a, null);
}
async function takeAll(w: World, a: Account) {
  await coins.takeOut(a, 256, coins.list(a)[0]!.total);
  await settle(w, a, null);
}
/** The account counts the vault exactly as it is, and says how many others are there. */
async function sees(w: World, a: Account, others: number, why: string) {
  await a.tick();
  assert.equal(coins.known(a)[256]!.held, w.vault[256], why + ": the vault");
  assert.equal(coins.strangers(a, 256), others, why);
  for (const c of coins.list(a)) assert.equal(c.others, others, why + ": in the list");
}
async function two() {
  const w = new World(), me = await person(w), other = await person(w), mint = w.mint(new Wallet().address, COIN);
  return { w, me, other, mint };
}

test("others came, took a part, took everything, came back", async () => {
  const { w, me: { a }, other: { a: b }, mint } = await two();
  assert.equal(coins.strangers(a, 256), 0, "a coin nobody has hidden");
  await hide(w, a, mint, 7n * COIN);
  await sees(w, a, 0, "only mine");
  await sees(w, b, 1, "the other one has none of it yet, and somebody hides it");
  await hide(w, b, mint, 5n * COIN);
  await sees(w, a, 1, "the other one came");
  await coins.takeOut(b, 256, 5n * COIN - 1n);
  await settle(w, b, null);
  await sees(w, a, 1, "one unit is left");
  await takeAll(w, b);
  await sees(w, a, 0, "everything of others is out");
  assert.equal(coins.known(a)[256]!.others.length, 1, "the wallet itself is remembered");
  await takeAll(w, a);
  for (const x of [a, b]) await sees(w, x, 0, "the vault is empty: nobody hides it");
  assert.equal(w.vault[256], 0n);
  await hide(w, b, mint, 3n * COIN);
  await sees(w, a, 1, "the other one came back");
  await sees(w, b, 0, "and is alone now");
});
test("coins in my own open order are mine, those in an order of another person are not", async () => {
  const { w, me: { a }, other: { a: b }, mint } = await two(), halves = (n: bigint) => [{ amount: n, minOut: ONE }, { amount: n, minOut: 5n * ONE }];
  w.coinRate = 10;
  await hide(w, a, mint, 101n * COIN);
  await hide(w, b, mint, 80n * COIN);
  await takeAll(w, b);
  await limits.place(a, 256, halves(50n * COIN), DAY, ONE);
  await settle(w, a, null);
  await sees(w, a, 0, "my order");
  await sees(w, b, 1, "for the other one it is a stranger");
  w.coinRate = 21;
  w.advance(30);
  await a.tick();
  assert.deepEqual(limits.list(a)[0]!.parts.map((p) => p.got !== undefined), [true, false]);
  await sees(w, a, 0, "a part is sold");
  await limits.cancel(a, limits.list(a)[0]!.nf1);
  await settle(w, a, null);
  await sees(w, a, 0, "cancelled");

  await hide(w, b, mint, 80n * COIN);
  await limits.place(b, 256, halves(40n * COIN), DAY, ONE);
  await settle(w, b, null);
  await sees(w, a, 1, "the order of the other one");
  await sees(w, b, 1, "and mine for them");
  w.coinRate = 200;
  w.advance(30);
  await sees(w, a, 0, "it is sold to the end");
});
test("the vault is not known: the wallets are counted as before, the next reading brings it", async () => {
  const { w, me: { a, key, store }, other: { a: b }, mint } = await two();
  await hide(w, a, mint, 7n * COIN);
  await hide(w, b, mint, 5n * COIN);
  await takeAll(w, b);
  await a.tick();
  // What an account saved by the version before this one looks like.
  const scope = { cluster: w.cfg.cluster, pool: w.cfg.pool.toBytes() }, sealed = new SealedStore(store, key.storageKey(scope), key.storageName(scope)), state = decode<any>((await sealed.get("state"))!), before = coins.list(a);
  delete state.ledger.heldCursor;
  delete state.ledger.selling;
  delete state.ledger.coins[256].held;
  await sealed.put({ state: encode(state) });
  const o = options(w, key, store), events = o.ports.feed.events, old = await Account.open({ ...o, ports: { ...o.ports, feed: { events: async () => { throw new Error("HTTP 503"); } } } });
  await assert.rejects(old.tick());
  assert.deepEqual([coins.strangers(old, 256), coins.list(old)[0]!.others, coins.list(old)[0]!.total], [1, 1, 7n * COIN], "no promise that nobody is there, and nothing breaks");
  const asked: number[] = [], x = await Account.open({ ...o, ports: { ...o.ports, feed: { events: (n) => (asked.push(n), events(n)) } } });
  await x.tick();
  await x.tick();
  assert.deepEqual([asked[0], asked[1]! > 0], [0, true], "read once more, one time");
  assert.deepEqual(coins.list(x), before);
  await sees(w, x, 0, "after the reading");
});
