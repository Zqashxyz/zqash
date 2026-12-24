// A crash at EVERY point: before and after every call to the network, the relayer, the prover and the storage.
// After the crash the account is opened again in two ways: from the local storage and from the key alone on another device.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import { Account, AccountKey, MemoryStore, SOL, ZEC, type MainWallet } from "../src/index.ts";
import { Crash, Crasher, FEE, RATE, Wallet, World, options, settle } from "./sim.ts";

const ONE = 1_000_000_000n, TARGET = Keypair.generate().publicKey.toBase58();
interface Case {
  prepare?(a: Account, w: World, main: Wallet): Promise<void>;
  act(a: Account, main: Wallet): Promise<string>;
  /** The result once everything is completed. */
  check(a: Account, w: World, main: Wallet, before: { sol: bigint; zec: bigint }): void;
  market?: boolean;
  outside: (a: Account, w: World) => bigint;
}
const cases: Record<string, Case> = {
  "deposit": {
    act: (a, m) => a.deposit(SOL, ONE, m.address),
    check: (a, w, m, b) => (assert.equal(a.balance(SOL).total, b.sol + ONE), assert.equal(w.log.filter((x) => x.event.type === "deposit").length, 3)),
    outside: () => 0n,
  },
  "issue": {
    act: (a) => a.issue(SOL, ONE),
    check: (a, w, _, b) => {
      assert.equal(a.balance(SOL).total, b.sol - ONE - FEE[SOL]!);
      assert.equal([...w.paidOut.values()].reduce((x, y) => x + y, 0), 1);
      assert.equal(w.sol.get(a.wallets[0]!.address), ONE);
    },
    outside: (a, w) => a.wallets.reduce((s, x) => s + (w.sol.get(x.address) ?? 0n), 0n),
  },
  "issue from ZEC": {
    act: (a) => a.issue(ZEC, 100_000n),
    check: (a, w, _, b) => {
      assert.equal(a.balance(ZEC).total, b.zec - 100_000n - FEE[ZEC]!);
      assert.equal(w.sol.get(a.wallets[0]!.address), 100_000n * RATE);
      assert.equal([...w.paidOut.values()].reduce((x, y) => x + y, 0), 1);
    },
    outside: (a, w) => a.wallets.reduce((s, x) => s + (w.sol.get(x.address) ?? 0n), 0n),
  },
  "issue from ZEC, the swap fails": {
    market: false,
    act: (a) => a.issue(ZEC, 100_000n),
    check: (a, w, _, b) => (assert.equal(a.balance(ZEC).total, b.zec - FEE[ZEC]!), assert.equal(w.paidOut.size, 0)),
    outside: () => 0n,
  },
  "swap inside the account": {
    act: (a) => a.convert(ZEC, 100_000n),
    check: (a, _, __, b) => (assert.equal(a.balance(ZEC).total, b.zec - 100_000n - FEE[ZEC]!), assert.equal(a.balance(SOL).total, b.sol + 100_000n * RATE)),
    outside: () => 0n,
  },
  "return from the wallet": {
    prepare: async (a, w) => {
      await a.issue(SOL, ONE);
      await settle(w, a, null);
      const f = a.wallets[0]!.address;
      w.tokenAccount(f, Keypair.generate().publicKey, 0n);
      w.tokenAccount(f, NATIVE_MINT, 5n, ONE / 2n);
    },
    act: (a) => a.sendBack(0),
    check: (a, w, _, b) => {
      assert.equal(w.sol.get(a.wallets[0]!.address), undefined);
      assert.equal(w.tokens.size, 0);
      const fees = b.sol + ONE + ONE / 2n + 2_039_280n - a.balance(SOL).total;
      assert.ok(fees >= 10_000n && fees <= 15_000n, `lost ${fees}`);
    },
    outside: (a, w) => a.wallets.reduce((s, x) => s + (w.sol.get(x.address) ?? 0n), 0n),
  },
  "withdrawal with merging of notes": {
    prepare: async (a, w, m) => {
      for (let i = 0; i < 2; i++) await a.deposit(SOL, ONE, m.address);
      await settle(w, a, m);
    },
    act: (a) => a.withdraw(SOL, 4n * ONE - ONE / 2n, TARGET),
    check: (a, w, _, b) => {
      assert.equal(w.sol.get(TARGET), 4n * ONE - ONE / 2n);
      const n = a.operations.filter((o) => o.kind === "merge" && o.state === "done").length;
      assert.ok(n >= 1);
      assert.equal(a.balance(SOL).total, b.sol - (4n * ONE - ONE / 2n) - BigInt(n + 1) * FEE[SOL]!);
    },
    outside: (_, w) => w.sol.get(TARGET) ?? 0n,
  },
};

async function setup(c: Case) {
  const w = new World(), main = new Wallet(), key = AccountKey.generate(), store = new MemoryStore();
  w.add(w.sol, main.address, 50n * ONE);
  w.add(w.zec, main.address, ONE);
  const a = await Account.open(options(w, key, store), true);
  await a.deposit(SOL, 2n * ONE, main.address);
  await a.deposit(ZEC, 1_000_000n, main.address);
  await settle(w, a, main);
  await c.prepare?.(a, w, main);
  w.marketOpen = c.market ?? true;
  return { w, main, key, store, before: { sol: a.balance(SOL).total, zec: a.balance(ZEC).total }, total: w.totalSol(), ops: a.operations.length };
}
/** One attempt with a crash at point at. Returns whether the crash happened. */
async function attempt(c: Case, at: number, after: boolean) {
  const x = await setup(c), crash = new Crasher();
  crash.at = at;
  crash.after = after;
  const main = crash.wrap(x.main, "wallet") as MainWallet;
  let id: string | null = null, crashed = false;
  try {
    const a = await Account.open(options(x.w, x.key, x.store, crash));
    id = await c.act(a, x.main);
    await settle(x.w, a, main, 100);
  } catch (e) {
    if (!(e instanceof Crash)) throw e;
    crashed = true;
  }
  return { ...x, id, crashed, names: crash.names };
}

for (const [name, c] of Object.entries(cases)) {
  test(`crash at every point: ${name}`, async (t) => {
    let points = 0, names: string[] = [];
    for (let at = 0; ; at++) {
      let any = false;
      for (const after of [false, true]) {
        const r = await attempt(c, at, after), where = `point ${at} ${r.names[at]} ${after ? "after" : "before"}`;
        if (!r.crashed) continue;
        any = true;
        points++;
        names = r.names;
        r.w.advance(at % 3 ? 0 : 90); // the tab was opened at once or later
        // 1. The same tab again.
        const a = await Account.open(options(r.w, r.key, r.store));
        // The intention was not written in time: nothing has started, the user clicks once more.
        if (a.operations.length === r.ops) await c.act(a, r.main);
        try {
          await settle(r.w, a, r.main, 150);
          c.check(a, r.w, r.main, r.before);
        } catch (e) {
          throw new Error(`${where}: ${(e as Error).message}`, { cause: e });
        }
        assert.equal(r.w.totalSol() - (c.market === false || !name.includes("ZEC") && !name.includes("swap") ? 0n : 100_000n * RATE), r.total, where + ": SOL adds up");
      }
      if (!any) break;
    }
    assert.ok(points > 15, "too few crash points");
    t.diagnostic(`${name}: ${points} crashes, points: ${[...new Set(names)].join(", ")}`);
  });

  test(`storage erased at every point, only the key is left: ${name}`, async (t) => {
    let points = 0;
    for (let at = 0; ; at++) {
      const r = await attempt(c, at, true);
      if (!r.crashed) break;
      points++;
      // The network and the relayer finish what they already received.
      for (let i = 0; i < 80; i++) r.w.advance(20);
      for (const nf1 of [...r.w.orders.keys()]) await r.w.relay.refund(nf1);
      const b = await Account.open(options(r.w, r.key, new MemoryStore()), true);
      await b.tick();
      // All the money is either in the account, or on a wallet the account knows, or still with the user.
      const known = b.balance(SOL).total + [...r.w.sol].filter(([k]) => k === r.main.address || k === r.w.relayer.toBase58() || b.wallets.some((x) => x.address === k) || k === TARGET).reduce((s, [, v]) => s + v, 0n) + [...r.w.tokens.values()].reduce((s, x) => s + x.lamports, 0n) + r.w.networkFees;
      assert.equal(known, r.w.totalSol(), `point ${at} ${r.names[at]}: SOL lost`);
      assert.equal(b.balance(ZEC).total, r.w.vault[ZEC], `point ${at} ${r.names[at]}: ZEC lost`);
      assert.equal(r.w.orders.size, 0);
    }
    t.diagnostic(`${name}: ${points} points`);
    assert.ok(points > 8);
  });
}
