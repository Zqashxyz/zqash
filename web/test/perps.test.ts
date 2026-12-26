// The way of the money with everything that can break. A made-up GUM and a made-up Solana with real balances: whatever breaks, no money is lost,
// nothing is sent twice, there is never a second position, and the wallet comes back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { checkMove } from "../../packages/swap/src/perps/gum.ts";
(globalThis as any).__PERPS__ = true;
const { PerpsDesk } = await import("../src/perps/worker.ts"), { ApiError, Gum, accountOf } = await import("../src/perps/api.ts"), { planOf } = await import("../src/perps/types.ts");

const W = "Em6jV57Fi2FEFj1hem6A8aEdwxoPYmFnqSmuNBXLfZ5z", T = accountOf(W), KEY = Keypair.generate().secretKey;
const seen = JSON.parse(readFileSync(new URL("../../packages/swap/test/gum-moves.json", import.meta.url), "utf8")) as Record<string, string>;
/** A real answer of GUM with another amount in it. */
function withAmount(name: string, old: bigint, amount: bigint) {
  const b = Buffer.from(seen[name]!, "base64"), find = Buffer.alloc(8), put = Buffer.alloc(8);
  find.writeBigUInt64LE(old);
  put.writeBigUInt64LE(amount);
  const at = b.lastIndexOf(find);
  assert.ok(at > 0 && b.indexOf(find) === at);
  put.copy(b, at);
  return b.toString("base64");
}
class Crash extends Error {}
type Way = "lost" | "never" | "crash-before" | "crash-after" | "refused";
class World {
  time = 1_800_000_000_000;
  sol = 200_000_000n;
  usdc = 0n;
  balance = 0n;
  trading = 0n;
  position: { long: boolean; lots: bigint; entry: number } | null = null;
  price = 800;
  returned = 0;
  opened = 0;
  closedOrders = 0;
  sends = 0;
  store = new Map<string, Uint8Array>();
  txs = new Map<string, { run(): void; state: "new" | "ok" }>();
  gateOpen = true;
  /** the tab is closed: it writes nothing anymore */
  dead = false;
  /** how many times GUM answers "too many requests" */
  crowd = 0;
  /** how many times GUM still tells the old sums after something changed */
  lag = 0;
  told = { balance: 0n, trading: 0n, left: 0 };
  /** GUM takes the question and never answers */
  mute: "balances" | "line" | undefined;
  /** what breaks at the n-th thing that moves money */
  plan = new Map<number, Way>();
  done = new Set<string>();
  /** the total in dollars at the start price of SOL, 60 */
  total = () => Number(this.sol) / 1e9 * 60 + Number(this.usdc + this.balance + this.trading) / 1e6 + (this.position ? (this.position.long ? 1 : -1) * (this.price - this.position.entry) * Number(this.position.lots) / 1000 : 0);
  effect(run: () => void, solana = false) {
    const way = this.plan.get(++this.sends);
    if (way === "crash-before") throw ((this.dead = true), new Crash());
    if (way === "refused") throw solana ? new Error("simulation failed") : new ApiError(400, "refused");
    if (way !== "never") run();
    if (way === "crash-after") throw ((this.dead = true), new Crash());
    if (way === "lost" || way === "never") throw solana ? new Error("HTTP 503") : new ApiError(0, "HTTP no answer");
  }
}
const market = (w: World, s: string) => ({ symbol: s, baseDecimals: 6, baseLotSize: 1000, quoteLotSize: 10, markPrice: s === "SOL" ? 60 : w.price, bestBid: s === "SOL" ? 60 : w.price, bestAsk: s === "SOL" ? 60 : w.price, maxLeverage: 50, maintenanceMarginRatioBps: 100, takerFeeBps: 3.5, liquidationFeeBps: 75, status: "active" });
function desk(w: World) {
  const tx = (run: () => void) => { const signature = "tx" + (w.txs.size + 1); w.txs.set(signature, { run, state: "new" }); return Promise.resolve({ raw: new TextEncoder().encode(signature), signature, last: Math.floor(w.time / 400) + 150 }); };
  const orders = new Map<string, "filled" | "nothing">();
  return new PerpsDesk({
    now: () => w.time, lock: (_, f) => f(), changed() {}, wallet: (index) => ({ index, address: W, secretKey: KEY }),
    store: { get: async (n) => w.store.get(n) ?? null, put: async (e) => { if (w.dead) return; for (const [k, v] of Object.entries(e)) v ? w.store.set(k, v) : w.store.delete(k); } },
    sendBack: async () => { w.effect(() => { if (w.returned) throw new Error("busy"); w.returned++; }); },
    chain: {
      blockhash: async () => ({ blockhash: "", lastValidBlockHeight: 0 }), priority: async () => 1, blockHeight: async () => Math.floor(w.time / 400), balance: async () => w.sol,
      accounts: async () => { const d = Buffer.alloc(165); AccountLayout.encode({ mint: PublicKey.default, owner: new PublicKey(W), amount: w.usdc, delegateOption: 0, delegate: PublicKey.default, delegatedAmount: 0n, state: 1, isNativeOption: 0, isNative: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d); return [{ owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 1n, data: new Uint8Array(d) }]; },
      send: async (raw) => { const t = w.txs.get(new TextDecoder().decode(raw))!; if (t.state === "ok") return; w.effect(() => { t.run(); t.state = "ok"; }, true); },
      status: async (s) => (w.txs.get(s)!.state === "ok" ? "ok" : "unknown"),
    },
    tx: {
      swap: (_, __, o) => tx(() => o.buy === "USDC" ? ((w.sol -= o.amount), (w.usdc += o.amount * 60n / 1000n)) : ((w.usdc -= o.amount), (w.sol += o.amount * 1000n / 60n))),
      deposit: (_, __, ___, amount) => tx(() => { assert.ok(w.usdc >= amount); w.usdc -= amount; w.balance += amount; }),
    },
    gum: {
      gate: async () => ({ open: w.gateOpen }), markets: async () => [market(w, "SOL"), market(w, "ZEC")] as any, balances: async () => { if (w.mute === "balances") return new Promise<never>(() => {}); if (w.crowd > 0) { w.crowd--; throw new ApiError(429, "slow down"); } if (w.told.balance !== w.balance || w.told.trading !== w.trading) { if (w.told.left-- <= 0) w.told = { balance: w.balance, trading: w.trading, left: w.lag }; } return { balance: w.told.balance, trading: w.told.trading }; }, depositAddress: async () => W,
      account: async () => { if (!w.gateOpen) throw new ApiError(451, "not available here"); return T; },
      build: async (way, _, __, amount) => { if (way === "in" && !w.gateOpen) throw new ApiError(451, "no"); return way === "in" ? withAmount("in10", 10_000_000n, amount) : withAmount("out9", 9_000_000n, amount); },
      send: async (way, _, tx) => {
        const b = new Uint8Array(Buffer.from(tx, "base64")), amount = Buffer.from(b).readBigUInt64LE(b.length - 8);
        checkMove(b, { kind: way, amount, owner: W, account: T });
        w.effect(() => { assert.ok((way === "in" ? w.balance : w.trading) >= amount && !(way === "out" && w.position)); w.balance += way === "in" ? -amount : amount; w.trading += way === "in" ? amount : -amount; });
      },
      withdrawQuote: async (_, amount) => ({ transaction: amount, message: withAmount("withdraw10", 10_000_000n, BigInt(amount.replace(".", ""))) }),
      withdraw: async (t) => { const n = BigInt(t.replace(".", "")); w.effect(() => { assert.equal(w.balance, n); w.balance = 0n; w.usdc += n - 300_000n; }); return "id"; },
      withdrawal: async () => "done",
      line: () => ({
        position: async () => { if (w.mute === "line") return new Promise<never>(() => {}); w.time += 1000; const p = w.position; return p && { symbol: "ZEC", long: p.long, size: String(Number(p.lots) / 1000), entry: p.entry, mark: w.price, pnl: 0, liq: 1, funding: 0 }; },
        quote: async () => ({ bid: w.price, ask: w.price }), blockhash: async () => T, outcome: (id) => orders.get(id), close() {},
        place: async (_, a: any, id) => w.effect(() => {
          assert.ok(!w.done.has(id));
          w.done.add(id);
          const lots = BigInt(Math.round(a.quantity * 1000)), buys = a.side === "Bid";
          if (buys ? a.price < w.price : a.price > w.price) return void orders.set(id, "nothing");
          orders.set(id, "filled");
          if (a.reduceOnly) { assert.ok(w.position && w.position.long !== buys && lots <= w.position.lots); w.trading += BigInt(Math.round((w.position!.long ? 1 : -1) * (w.price - w.position!.entry) * Number(lots) * 1000)); w.position = null; w.closedOrders++; }
          else { assert.equal(w.position, null, "a second position"); w.position = { long: buys, lots, entry: w.price }; w.opened++; }
        }),
      }),
    },
  });
}
/** Runs until f. A crash is a closed tab: a new desk reads what the old one has written. */
async function run(w: World, d: InstanceType<typeof PerpsDesk>, f: (d: InstanceType<typeof PerpsDesk>) => boolean, most = 600) {
  for (let i = 0; i < most; i++) {
    if (f(d)) return d;
    const left = w.sends;
    try {
      await d.tick();
    } catch (e) {
      if (!(e instanceof Crash)) throw e;
    }
    if (w.sends > left && String(w.plan.get(w.sends)).startsWith("crash")) { w.dead = false; d = desk(w); await d.open(); }
    w.time += 2000;
  }
  throw new Error("it never got there: " + JSON.stringify(d.view, (_, x) => (typeof x === "bigint" ? String(x) : x)));
}
const order = { symbol: "ZEC", long: true, lev: 3, spend: 150_000_000n, shown: 800_000_000n };
const stage = (d: InstanceType<typeof PerpsDesk>) => d.view[0]?.stage;

test("a whole circle, long and short", async () => {
  for (const long of [true, false]) {
    const w = new World(), start = w.total();
    let d = desk(w);
    await d.start(0, { ...order, long });
    await assert.rejects(d.start(0, order), /busy/);
    d = await run(w, d, (d) => stage(d) === "open");
    assert.ok(w.position!.long === long && Math.abs(Number(w.position!.lots) / 1000 * 800 - 27) < 0.9, "three times nine dollars");
    w.price = 810;
    await d.leave(0);
    d = await run(w, d, (d) => !d.busy);
    const gain = (long ? 1 : -1) * 10 * 0.033;
    assert.ok(Math.abs(w.total() - (start + gain - 0.3)) < 0.001, `${w.total()} of ${start}`);
    assert.deepEqual([w.opened, w.closedOrders, w.returned, w.usdc, w.balance, w.trading], [1, 1, 1, 0n, 0n, 0n]);
  }
});
test("every single break at every step, and every pair of them", async () => {
  const ways: Way[] = ["lost", "never", "crash-before", "crash-after", "refused"];
  let n = 0;
  const go = async (plan: [number, Way][]) => {
    const w = new World(), start = w.total();
    w.plan = new Map(plan);
    let d = desk(w);
    await d.start(0, order);
    d = await run(w, d, (d) => stage(d) === "open" || stage(d) === "stopped");
    await d.leave(0);
    d = await run(w, d, (d) => !d.busy);
    assert.ok(Math.abs(w.total() - (start - 0.3)) < 0.001, `${JSON.stringify(plan)}: ${w.total()} of ${start}`);
    assert.ok(w.opened <= 1 && w.closedOrders === w.opened && w.returned === 1 && !w.position, JSON.stringify(plan));
    // A way out that GUM refused twice leaves a cent there, on purpose.
    const twice = plan.length === 2 && plan.every((x) => x[1] === "refused");
    assert.ok(w.usdc === 0n && w.balance === 0n && (w.trading === 0n || (twice && w.trading === 10_000n)), JSON.stringify(plan));
    n++;
  };
  for (let i = 1; i <= 10; i++) for (const a of ways) {
    await go([[i, a]]);
    for (let k = i + 1; k <= 11; k++) for (const b of ways) await go([[i, a], [k, b]]);
  }
  console.log("ways it broke:", n);
});
test("the user turns back at any moment", async () => {
  for (let ticks = 0; ticks < 14; ticks++) for (const way of [undefined, "crash-after", "never"] as (Way | undefined)[]) {
    const w = new World(), start = w.total();
    if (way) w.plan.set(3, way);
    let d = desk(w), i = 0;
    await d.start(0, order);
    d = await run(w, d, (d) => i++ >= ticks || !d.busy);
    await d.leave(0);
    d = await run(w, d, (d) => !d.busy);
    assert.ok(w.total() > start - 0.3001 && !w.position && w.returned === 1 && w.usdc + w.balance + w.trading === 0n, `${ticks} ${way}: ${w.total()} of ${start}`);
  }
});
test("between the balance and the trading account: both are shown, and it goes on without a second transfer", async () => {
  const w = new World();
  w.plan.set(3, "lost");
  let d = desk(w);
  await d.start(0, order);
  d = await run(w, d, () => w.sends === 3);
  assert.deepEqual([w.balance, w.trading], [0n, 9_000_000n]);
  assert.equal(stage(d), "in");
  d = desk(w);
  await d.open();
  d = await run(w, d, (d) => stage(d) === "open");
  assert.equal(w.sends, 4);
  assert.deepEqual(d.view[0]!.at, { wallet: 0n, balance: 0n, trading: 9_000_000n });
});
test("a price that ran away opens nothing, then the user tries again", async () => {
  const w = new World();
  let d = desk(w);
  await d.start(0, order);
  d = await run(w, d, (d) => stage(d) === "in" || w.balance > 0n);
  w.price = 830;
  d = await run(w, d, (d) => stage(d) === "stopped");
  assert.equal(d.view[0]!.problem, "price-moved");
  assert.equal(w.opened, 0);
  await d.again(0, 830_000_000n);
  d = await run(w, d, (d) => stage(d) === "open");
  assert.equal(w.opened, 1);
});
test("a closed country: the money that is already there comes back", async () => {
  const w = new World();
  let d = desk(w);
  await d.start(0, order);
  w.gateOpen = false;
  d = await run(w, d, (d) => stage(d) === "stopped");
  assert.equal(d.view[0]!.problem, "country");
  await assert.rejects(d.start(1, order));
  await d.leave(0);
  d = await run(w, d, (d) => !d.busy);
  assert.equal(w.returned, 1);
});
test("GUM tells old sums for a while after a profit or a loss: nothing stays there, the screen shows what arrives", async () => {
  for (const price of [900, 700]) for (const lag of [0, 1, 2, 5]) {
    const w = new World(), start = w.total();
    w.lag = w.told.left = lag;
    let d = desk(w), shown = 0n, result: bigint | undefined;
    await d.start(0, order);
    d = await run(w, d, (d) => stage(d) === "open");
    w.price = price;
    await d.leave(0);
    d = await run(w, d, (d) => { const v = d.view[0]; if (v?.stage === "home" || v?.stage === "arrive") (shown = v.usd), (result = v.closed?.result); return stage(d) === "sell"; });
    assert.equal(w.usdc, shown, `${price} ${lag}`);
    assert.equal(result, shown + 300_000n - 9_000_000n);
    d = await run(w, d, (d) => !d.busy);
    const gain = (price - 800) * 0.033;
    assert.ok(Math.abs(w.total() - (start + gain - 0.3)) < 0.001 && w.balance + w.trading === 0n, `${price} ${lag}: ${w.total()} of ${start}, left ${w.balance + w.trading}`);
  }
});
test("GUM has too many requests: the screen says so, it is no refusal, and the trade goes on", async () => {
  const w = new World(), start = w.total();
  let d = desk(w);
  await d.start(0, order);
  d = await run(w, d, (d) => stage(d) === "open");
  await d.leave(0);
  d = await run(w, d, (d) => stage(d) === "out");
  w.crowd = 6;
  const told = new Set<string | undefined>();
  d = await run(w, d, (d) => { if (w.crowd > 0 && w.crowd < 6) told.add(d.view[0]?.problem); return w.crowd === 0; });
  assert.deepEqual([...told], ["busy"]);
  assert.equal(w.trading + w.balance, 9_000_000n);
  d = await run(w, d, (d) => { if (stage(d) === "home") assert.equal(d.view[0]!.problem, undefined); return !d.busy; });
  assert.ok(Math.abs(w.total() - (start - 0.3)) < 0.001 && w.returned === 1 && w.closedOrders === 1);
});
test("a call that waits for its turn says so at once, prices do not", async () => {
  const real = globalThis.fetch, asked: string[] = [];
  globalThis.fetch = (async (u: string) => { asked.push(u); return asked.length % 2 ? new Response("{}", { status: 429, headers: { "ratelimit-reset": "0.01" } }) : Response.json(u.endsWith("/markets") ? [] : { usd: "1.5", perpsUsd: "2" }); }) as typeof fetch;
  try {
    const g = new Gum("https://x/api"); let n = 0;
    g.onBusy = () => n++;
    assert.deepEqual(await g.balances(W), { balance: 1_500_000n, trading: 2_000_000n });
    assert.equal(n, 1);
    await g.markets();
    assert.deepEqual([n, asked.length], [1, 4]);
  } finally {
    globalThis.fetch = real;
  }
});
test("the sum on the screen: the margin in SOL until it is swapped, what is left after a liquidation, never a zero while there is money", async () => {
  const w = new World();
  let d = desk(w);
  await d.start(0, order);
  assert.deepEqual([d.view[0]!.sol, d.view[0]!.usd], [order.spend, 0n]);
  d = await run(w, d, (d) => { const v = d.view[0]!; assert.ok(v.usd > 0n || v.sol === order.spend, v.stage); return v.stage === "open"; });
  assert.equal(d.view[0]!.sol, undefined);
  w.position = null;
  w.trading = 1_230_000n;
  d = await run(w, d, (d) => stage(d) === "stopped");
  assert.deepEqual([d.view[0]!.usd, d.view[0]!.sol], [1_230_000n, undefined]);
  // Turned back before the swap: still the same SOL.
  const x = new World();
  d = desk(x);
  await d.start(0, order);
  await d.leave(0);
  d = await run(x, d, (d) => { const v = d.view[0]; assert.ok(!v || v.usd > 0n || v.sol === order.spend); return !d.busy; });
  assert.equal(x.returned, 1);
});
test("liquidated or closed elsewhere", async () => {
  const w = new World();
  let d = desk(w);
  await d.start(0, order);
  d = await run(w, d, (d) => stage(d) === "open");
  w.position = null;
  w.trading = 0n;
  d = await run(w, d, (d) => stage(d) === "stopped");
  assert.equal(d.view[0]!.problem, "gone");
  const t = w.time;
  await d.leave(0);
  d = await run(w, d, (d) => !d.busy);
  assert.ok(w.returned === 1 && w.time - t < 60_000);
});
test("a device that knows nothing finds the position by its wallet", async () => {
  const w = new World();
  w.trading = 9_000_000n;
  w.position = { long: false, lots: 30n, entry: 800 };
  let d = desk(w);
  await d.look(0);
  assert.deepEqual([d.view[0]!.stage, d.view[0]!.symbol, d.view[0]!.long], ["open", "ZEC", false]);
  await d.leave(0);
  d = await run(w, d, (d) => !d.busy);
  assert.equal(w.returned, 1);
});
test("GUM takes the question about a wallet and says nothing: the look ends with an error, writes nothing down, and can be repeated", async () => {
  for (const mute of ["balances", "line"] as const) {
    const w = new World();
    w.trading = 9_000_000n;
    w.position = { long: true, lots: 30n, entry: 800 };
    w.mute = mute;
    let d = desk(w), said = "";
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const look = d.look(0).then(() => (said = "nothing there"), (e) => (said = e.message));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      mock.timers.tick(44_000);
      await new Promise((r) => setImmediate(r));
      assert.equal(said, "", mute);
      mock.timers.tick(1_000);
      await look;
    } finally {
      mock.timers.reset();
    }
    assert.match(said, /no answer/);
    assert.deepEqual([d.view.length, w.store.size, w.sends], [0, 0, 0]);
    w.mute = undefined;
    await d.look(0);
    assert.deepEqual([d.view[0]!.stage, d.view[0]!.symbol], ["open", "ZEC"]);
    await d.leave(0);
    d = await run(w, d, (d) => !d.busy);
    assert.ok(w.returned === 1 && w.balance + w.trading === 0n);
  }
});
test("every question to GUM has a limit: a server that takes the connection and keeps silent", async () => {
  const { createServer } = await import("node:http"), silent = createServer(() => {}), real = globalThis.fetch, limit = AbortSignal.timeout, limits: number[] = [];
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  AbortSignal.timeout = (ms) => (limits.push(ms), limit.call(AbortSignal, 200));
  globalThis.fetch = ((_: string, o: RequestInit) => real(`http://127.0.0.1:${(silent.address() as any).port}/`, o)) as typeof fetch;
  try {
    const g = new Gum("https://x/api");
    await assert.rejects(g.balances(W), /no answer/);
    await assert.rejects(g.gate(), /no answer/);
    assert.deepEqual(limits, [30_000, 30_000]);
  } finally {
    globalThis.fetch = real;
    AbortSignal.timeout = limit;
    silent.closeAllConnections();
    silent.close();
  }
});
test("the liquidation price is the one GUM shows", () => {
  // Two real positions of 26 December 2026: gum.ag said 314.578 and 196.747.
  const zec = planOf({ ...market(new World(), "ZEC"), bestAsk: 808.68 } as any, { long: true, lev: 1, margin: 12 });
  const k = (m: number) => (m + 3.5 + 75) / 10_000;
  assert.ok(zec.liq < 20);
  const size = 0.024, money = 12 - size * 808.68 * 0.00035;
  assert.ok(Math.abs((size * 808.68 - money) / (size * (1 - k(100))) - 314.578) < 0.1);
  const m = { ...market(new World(), "NVDA"), baseLotSize: 10_000, bestBid: 140.18, maintenanceMarginRatioBps: 250, liquidationFeeBps: 100 } as any, p = planOf(m, { long: false, lev: 140.18 * 0.14 / 8.900001 + 1e-6, margin: 8.900001 });
  assert.ok(Math.abs(p.size - 0.14) < 1e-9 && Math.abs(p.liq - 196.747) < 0.1, String(p.liq));
});
