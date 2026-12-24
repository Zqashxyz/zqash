import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, type Transaction } from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import { Account, AccountError, AccountKey, MemoryStore, SOL, ZEC, exportKeyFile, importKeyFile, selectNotes, splitDeposit, type DepositOp, type OwnNote } from "../src/index.ts";
import { Crash, Crasher, FEE, RATE, Wallet, World, options, settle } from "./sim.ts";

const ONE = 1_000_000_000n;
async function start(sol = 10n * ONE, zec = 0n) {
  const w = new World(), main = new Wallet(), key = AccountKey.generate(), store = new MemoryStore();
  w.add(w.sol, main.address, 100n * ONE);
  w.add(w.zec, main.address, 100n * 100_000_000n);
  const a = await Account.open(options(w, key, store));
  await a.confirmBackup(exportKeyFile(key));
  if (sol) await a.deposit(SOL, sol, main.address);
  if (zec) await a.deposit(ZEC, zec, main.address);
  await settle(w, a, main);
  return { w, main, key, store, a };
}
const code = (c: string) => (e: unknown) => e instanceof AccountError && e.code === c;

test("no deposit without a saved key, a foreign file does not fit", async () => {
  const w = new World(), key = AccountKey.generate();
  const a = await Account.open(options(w, key, new MemoryStore()));
  await assert.rejects(a.deposit(SOL, ONE, "x"), code("backup-first"));
  await assert.rejects(a.confirmBackup(exportKeyFile(AccountKey.generate())), code("wrong-key"));
  assert.equal(a.backedUp, false);
});
test("full path: deposit, issue, return, withdraw", async () => {
  const { w, main, a } = await start();
  assert.equal(a.balance(SOL).total, 10n * ONE);
  await a.issue(SOL, 3n * ONE);
  await settle(w, a, null);
  const [f] = a.wallets;
  assert.equal(w.sol.get(f!.address), 3n * ONE);
  assert.equal(a.walletKey(f!.index).address, f!.address);
  // The wallet has traded: tokens are sold, an empty account, wSOL and an unsold token are left.
  w.add(w.sol, f!.address, ONE);
  const mint = Keypair.generate().publicKey;
  w.tokenAccount(f!.address, mint, 0n);
  w.tokenAccount(f!.address, NATIVE_MINT, 5n, ONE / 2n);
  w.tokenAccount(f!.address, mint, 77n);
  await a.sendBack(f!.index);
  await settle(w, a, null);
  assert.equal(w.sol.get(f!.address), undefined, "SOL went down to zero");
  const back = a.history[0]!;
  assert.equal(back.type, "return");
  assert.equal(back.amount, 4n * ONE + ONE / 2n + 2_039_280n - 10_000n);
  const op = a.operations.at(-1)!;
  assert.deepEqual("kept" in op && op.kept, [{ mint: mint.toBase58(), amount: 77n }]);
  const to = Keypair.generate().publicKey.toBase58();
  await a.withdraw(SOL, await a.maxSpend(SOL), to);
  await settle(w, a, null);
  assert.equal(a.balance(SOL).total, 0n);
  assert.deepEqual(a.history.map((h) => h.type), ["withdraw", "return", "issue", "deposit"]);
  assert.equal(w.sol.get(main.address), 90n * ONE - 5000n);
});
test("another device: the same key from the file gives the same account", async () => {
  const { w, main, key, a } = await start(10n * ONE, 200_000_000n);
  await a.issue(SOL, ONE);
  await a.issue(ZEC, 50_000_000n);
  await a.convert(ZEC, 10_000_000n);
  await a.withdraw(ZEC, 20_000_000n, main.address);
  await settle(w, a, null);
  const b = await Account.open(options(w, importKeyFile(exportKeyFile(key)), new MemoryStore()), true);
  await b.tick();
  assert.deepEqual(b.balance(SOL), a.balance(SOL));
  assert.deepEqual(b.balance(ZEC), a.balance(ZEC));
  assert.deepEqual(b.wallets, a.wallets);
  assert.deepEqual(b.history, a.history);
  assert.equal(a.wallets.length, 2);
  for (const x of a.wallets) assert.deepEqual(b.walletKey(x.index).secretKey, a.walletKey(x.index).secretKey);
  await b.issue(SOL, ONE);
  await settle(w, b, null);
  assert.equal(new Set(b.wallets.map((x) => x.address)).size, 3, "the wallet number was not reused");
});
test("issue from ZEC: SOL arrived on the wallet", async () => {
  const { w, a } = await start(0n, 200_000_000n);
  await a.issue(ZEC, 50_000_000n);
  await settle(w, a, null);
  assert.equal(w.sol.get(a.wallets[0]!.address), 50_000_000n * RATE);
  assert.equal(a.wallets[0]!.funded, true);
  assert.equal(a.history[0]!.order!.status, "settled");
});
test("the swap failed: ZEC is back in the account, nothing arrived on the wallet", async () => {
  const { w, a } = await start(0n, 200_000_000n);
  w.marketOpen = false;
  await a.issue(ZEC, 50_000_000n);
  await settle(w, a, null, 200);
  assert.equal(a.operations.at(-1)!.state, "refunded");
  assert.equal(a.balance(ZEC).total, 200_000_000n - FEE[ZEC]!);
  assert.equal(a.history[0]!.order!.status, "refunded");
  assert.equal(a.wallets[0]!.funded, false);
  w.marketOpen = true;
  await a.issue(ZEC, 190_000_000n);
  await settle(w, a, null);
  assert.equal(a.operations.at(-1)!.state, "done", "the refunded note can be spent");
});
test("many small notes: the account merges them by itself and completes the issue", async () => {
  const { w, main, a } = await start(0n);
  for (let i = 0; i < 5; i++) await a.deposit(SOL, ONE, main.address);
  await settle(w, a, main);
  const max = await a.maxSpend(SOL);
  assert.equal(max, 5n * ONE - 4n * FEE[SOL]!);
  await a.issue(SOL, max);
  await settle(w, a, null);
  assert.equal(w.sol.get(a.wallets[0]!.address), max);
  assert.equal(a.balance(SOL).total, 0n);
});
test("delay, the Now button and cancel", async () => {
  const { w, a } = await start();
  const id = await a.issue(SOL, ONE, 3600);
  for (let i = 0; i < 5; i++) { await a.tick(); w.advance(10); }
  assert.equal(a.wallets.length, 0);
  await assert.rejects(a.cancel(id), code("not-cancellable"));
  await a.hurry(id);
  await settle(w, a, null, 5);
  assert.equal(w.sol.get(a.wallets[0]!.address), ONE);
  const c = await a.issue(SOL, ONE);
  await a.cancel(c);
  assert.equal(a.balance(SOL).available, a.balance(SOL).total);
});
test("Now while a step waits for a slow relayer: the short request leaves at once, one payment", async () => {
  const { w, main, key, store } = await start();
  // One lock for the steps, as in the browser.
  let last: Promise<unknown> = Promise.resolve(), free = () => {}, slow = false, submits = 0;
  const lock = <T>(_: string, f: () => Promise<T>) => { const p = last.then(f); last = p.catch(() => {}); return p; };
  const o = options(w, key, store), relay = { ...w.relay, submit: async (j: any) => (submits++, w.relay.submit(j)), status: async (n: string) => (slow && (await new Promise<void>((r) => (free = r))), w.relay.status(n)) };
  const a = await Account.open({ ...o, lock, ports: { ...w, feed: w.feed, prover: w.prover, chain: w.chain, quotes: w.quotes, relay } });
  const id = await a.issue(SOL, ONE, 3600);
  await a.tick(main);
  slow = true;
  const step = a.tick();
  await new Promise((r) => setTimeout(r, 20));
  const now = a.hurry(id);
  assert.equal(a.hurrying(id), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal([...w.jobs.values()][0]!.notBefore, 0, "the relayer knows, the step is still waiting");
  slow = false;
  free();
  await Promise.all([step, now]);
  assert.equal(a.hurrying(id), false);
  await settle(w, a, null, 5);
  assert.equal(submits, 1, "a confirmed Now does not send the proof again");
  assert.equal(w.paidOut.get(a.wallets[0]!.address), 1);
});
test("Now cut off at every point: the next opening finishes it, one payment, never at the scheduled time", async () => {
  let points = 0;
  for (let at = 0; ; at++) {
    let any = false;
    for (const after of [false, true]) {
      const { w, key, store } = await start(), crash = new Crasher();
      const a = await Account.open(options(w, key, store, crash));
      const id = await a.issue(SOL, ONE, 3600);
      await a.tick();
      crash.count = 0;
      crash.at = at;
      crash.after = after;
      const crashed = await a.hurry(id).then(() => a.tick()).then(() => false, (e) => { if (!(e instanceof Crash)) throw e; return true; });
      if (!crashed) continue;
      any = true;
      points++;
      const b = await Account.open(options(w, key, store));
      await b.hurry(id); // the site repeats a click the account did not confirm
      await settle(w, b, null, 5);
      assert.equal(w.paidOut.get(b.wallets[0]!.address), 1, `point ${at}`);
      assert.equal(w.jobs.size, 1);
    }
    if (!any) break;
  }
  assert.ok(points > 8, String(points));
});
test("Now and a relayer that does not answer or does not know the short request: the whole request goes again", async () => {
  const { w, key, store } = await start();
  const a = await Account.open({ ...options(w, key, store), ports: { feed: w.feed, prover: w.prover, chain: w.chain, quotes: w.quotes, relay: { ...w.relay, hurry: async () => { throw new Error("relay: HTTP 404"); } } } });
  const id = await a.issue(SOL, ONE, 3600);
  await a.tick();
  await a.hurry(id);
  await settle(w, a, null, 5);
  assert.equal(w.paidOut.get(a.wallets[0]!.address), 1);
  await a.hurry(id);
  await a.hurry("no such operation");
});
test("the relayer lost its queue: the request goes again, one payment", async () => {
  const { w, a } = await start();
  await a.issue(SOL, ONE, 100);
  await a.tick();
  w.jobs.clear();
  await settle(w, a, null);
  assert.equal(w.paidOut.get(a.wallets[0]!.address), 1);
});
test("the root went stale during the delay: a new proof, one payment", async () => {
  const { w, a } = await start();
  await a.issue(SOL, ONE, 100);
  await a.tick();
  w.roots.clear();
  w.roots.set(w.seq, String(w.tree.root));
  const j = [...w.jobs.values()][0]!;
  j.statement.rootSeq = 0n;
  w.advance(200);
  assert.equal(j.status.state, "rejected");
  await settle(w, a, null);
  assert.equal(w.paidOut.get(a.wallets[0]!.address), 1);
});
test("declined in the wallet window: the money is in place, retry or cancel", async () => {
  const { w, main, a } = await start(0n);
  main.refuse = true;
  const id = await a.deposit(SOL, ONE, main.address);
  await a.tick(main);
  assert.equal(a.operations[0]!.state, "planned");
  assert.match(a.operations[0]!.error!, /rejected/);
  assert.equal(w.sol.get(main.address), 100n * ONE);
  main.refuse = false;
  await settle(w, a, main);
  assert.equal(a.balance(SOL).total, ONE);
  await assert.rejects(a.cancel(id), code("not-cancellable"));
});
test("the deposit did not reach the network: after the deadline we sign again, one deposit", async () => {
  const { w, main, a } = await start(0n);
  w.dropSends = 3;
  await a.deposit(SOL, ONE, main.address);
  await settle(w, a, main);
  assert.equal(a.balance(SOL).total, ONE);
  assert.equal(w.log.length, 1);
});
test("the indexer lags behind: no second deposit", async () => {
  const { w, main, a } = await start(0n);
  w.lag = 1;
  await a.deposit(SOL, ONE, main.address);
  for (let i = 0; i < 20; i++) { await a.tick(main); w.advance(20); }
  assert.equal(w.log.length, 1);
  assert.equal(main.asked, 1);
  w.lag = 0;
  await settle(w, a, main);
  assert.equal(a.balance(SOL).total, ONE);
});
test("the wallet sent it by itself, the tab closed before the answer: no second window and no second deposit", async () => {
  const { w, main, key, store, a } = await start(0n);
  await a.deposit(SOL, ONE, main.address);
  w.lag = 1;
  const sends = { address: main.address, sign: async (t: Transaction) => { await main.sign(t); await w.chain.send(new Uint8Array(t.serialize())); throw new Crash(); } };
  await assert.rejects(a.tick(sends), { name: "Crash" });
  const b = await Account.open(options(w, key, store));
  assert.equal((b.operations[0] as DepositOp).state, "signing");
  await assert.rejects(b.cancel(b.operations[0]!.id), code("not-cancellable"));
  for (let i = 0; i < 2; i++) { await b.tick(main); w.advance(20); }
  assert.equal(main.asked, 1);
  w.lag = 0;
  await settle(w, b, main);
  assert.equal(b.balance(SOL).total, ONE);
  assert.equal(w.log.length, 1);
});
test("the deposit landed late, when a second signature is already requested: the earlier one closes the operation", async () => {
  const { w, main, a } = await start(0n);
  await a.deposit(SOL, ONE, main.address);
  let late: Uint8Array | null = null;
  const sends = { address: main.address, sign: async (t: Transaction) => { await main.sign(t); if (late) { await w.chain.send(late); throw new Error("User rejected the request"); } late = new Uint8Array(t.serialize()); w.dropSends = 99; return t; } };
  await a.tick(sends);
  w.advance(200);
  w.dropSends = 0;
  await a.tick(sends);
  await settle(w, a, null);
  assert.equal(a.operations[0]!.state, "done");
  assert.equal(a.balance(SOL).total, ONE);
});
test("two devices spend one note: one passes, the money adds up", async () => {
  const { w, key, a } = await start();
  const b = await Account.open(options(w, key, new MemoryStore()), true);
  await b.tick();
  await a.issue(SOL, ONE);
  await b.withdraw(SOL, 2n * ONE, Keypair.generate().publicKey.toBase58());
  await a.tick();
  await b.tick();
  await settle(w, a, null);
  await settle(w, b, null);
  const st = [a.operations.at(-1)!.state, b.operations.at(-1)!.state];
  assert.deepEqual([...st].sort(), ["done", "superseded"]);
  const left = 10n * ONE - (st[0] === "done" ? ONE : 2n * ONE) - FEE[SOL]!;
  assert.deepEqual([a.balance(SOL).total, b.balance(SOL).total], [left, left]);
});
test("altered or incomplete pool data is not accepted", async () => {
  const { w, main, a, key } = await start();
  await a.deposit(SOL, ONE, main.address);
  await settle(w, a, main);
  const bad = async (f: (w: World) => void) => {
    const x = Object.assign(new World(), { log: structuredClone(w.log) });
    f(x);
    const c = await Account.open(options(x, key, new MemoryStore()), true);
    await assert.rejects(c.tick());
    assert.equal(c.balance(SOL).total, 0n);
  };
  await bad((x) => x.log.shift());
  await bad((x) => ((x.log[1]!.event as any).root[0] ^= 1));
  await bad((x) => ((x.log[0]!.event as any).cm[0] ^= 1));
});
test("a stranger sees nothing in the account", async () => {
  const { w } = await start();
  const b = await Account.open(options(w, AccountKey.generate(), new MemoryStore()), true);
  await b.tick();
  assert.equal(b.history.length + b.wallets.length, 0);
});
test("storage: without the key neither addresses nor the key are visible, records cannot be swapped", async () => {
  const { w, main, key, store, a } = await start();
  await a.issue(SOL, ONE);
  await settle(w, a, null);
  const all = [...store.data].map(([k, v]) => k + Buffer.from(v).toString("latin1")).join();
  for (const s of [main.address, a.wallets[0]!.address, key.toString(), Buffer.from(key.bytes()).toString("latin1"), "issue"]) assert.ok(!all.includes(s));
  const [x, y] = [...store.data.keys()];
  store.data.set(x!, store.data.get(y!)!);
  await assert.rejects(Account.open(options(w, key, store)));
});
test("choice of notes and split of the deposit", () => {
  const n = (...v: number[]) => v.map((amount, index) => ({ amount: BigInt(amount), index }) as OwnNote);
  assert.deepEqual(selectNotes(n(1, 5, 9), 4n)!.map((x) => x.amount), [5n]);
  assert.deepEqual(selectNotes(n(3, 5, 9), 11n)!.map((x) => x.amount), [3n, 9n]);
  assert.equal(selectNotes(n(1, 5, 9), 15n), null);
  for (const bps of [0, 1, 30, 100]) for (const total of [1n, 2n, 99n, 10_001n, 3n * ONE + 7n]) {
    const { amount, fee } = splitDeposit(total, bps);
    assert.equal(amount + fee, total);
    assert.ok(fee * 10_000n >= amount * BigInt(bps));
  }
});
