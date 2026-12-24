// Filler: whatever happens to the swap, the order is intact, and after the deadline the service sends the refund itself. The network is fake.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import type { SeenEvent } from "../../packages/account/src/index.ts";
import { JUPITER_PROGRAM, SwapError, ZEC_MINT, orderAddresses } from "../../packages/swap/src/index.ts";
import type { PoolFile, RpcChain } from "../client/index.ts";
import { jupiterExchange, makeExchange, testExchange, type Exchange } from "../src/exchange.ts";
import { Filler } from "../src/filler.ts";
import { unix } from "../src/log.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)), me = key(6), program = key(1).publicKey;
const genesis = base58.encode(new Uint8Array(32).fill(4));
const file: PoolFile = { cluster: "localnet", genesis, program: program.toBase58(), pool: key(2).publicKey.toBase58(), tree: key(3).publicKey.toBase58(), mints: [ZEC_MINT.toBase58()], depositFeeBps: 0, params: 2, testRate: 126 };
const lines: string[] = [], print = console.log, clock = Date.now;
console.log = (...x) => void lines.push(x.join(" "));
after(() => ((console.log = print), (Date.now = clock)));

function world(exchange: Exchange, seconds = 300) {
  const nf1 = crypto.getRandomValues(new Uint8Array(32)), address = orderAddresses(program, nf1).order.toBase58();
  const d = new Uint8Array(224), sent: Uint8Array[] = [], w = { sent, open: true, feedDown: false, sendError: null as Error | null, status: "ok", sol: 10n ** 10n, genesis };
  d.set(new TextEncoder().encode("ZQORDER1"));
  d.set(key(8).publicKey.toBytes(), 104);
  const order = { terms: { outKind: 0, amountIn: 1_000_000n, minOut: 120_000_000n, deadline: BigInt(unix() + seconds), recipient: key(9).publicKey.toBytes(), refundPartial: new Uint8Array(32) }, refundCt: new Uint8Array(72), outCt: new Uint8Array(72) };
  const events = [{ signature: "a", time: 0, event: { type: "transact", action: 2, asset: 2, amount: 1_000_000n, nf1, order } }] as unknown as SeenEvent[];
  const chain = {
    accounts: async (k: unknown[]) => k.map((x) => (String(x) === address && w.open ? { owner: file.program, lamports: 1n, data: d } : null)),
    balance: async () => w.sol, blockhash: async () => ({ blockhash: base58.encode(new Uint8Array(32).fill(5)), lastValidBlockHeight: 100 }), blockHeight: async () => 1,
    send: async (raw: Uint8Array) => { if (w.sendError) throw w.sendError; sent.push(raw); }, status: async () => w.status,
    rpc: { call: async () => w.genesis },
  } as unknown as RpcChain;
  const filler = new Filler({ chain, key: me, pool: file, exchange, feed: { events: async (n) => { if (w.feedDown) throw new Error("data is unavailable"); return events.slice(n); } } });
  const go = async (forward = 0) => {
    const t = Date.now() + forward * 1000;
    Date.now = () => t;
    await filler.step().catch(() => {});
    await filler.idle();
  };
  return { ...w, w, go, filler };
}
const program0 = (raw: Uint8Array) => {
  const m = VersionedTransaction.deserialize(raw).message, ix = m.compiledInstructions.find((i) => m.staticAccountKeys[i.programIdIndex]!.equals(program))!;
  return ix.data[0];
};
const failing = (e: Error): Exchange => ({ ...testExchange(126), build: async () => { throw e; } });

test("successful swap: take, swap, pay in one transaction", async () => {
  const x = world(testExchange(126));
  await x.go();
  assert.equal(program0(x.sent[0]!), 11);
});
test("no route, rate, failure, did not fit, foreign instruction: nothing is sent, a refund after the deadline", async () => {
  for (const kind of ["no-route", "price", "unavailable", "too-big", "untrusted"] as const) {
    const x = world(failing(new SwapError(kind, kind)));
    await x.go();
    await x.go(60);
    assert.equal(x.sent.length, 0, kind);
    await x.go(250);
    assert.deepEqual(x.sent.map(program0).slice(0, 1), [13], kind);
    assert.ok(lines.some((l) => l.includes(`"${kind}"`)));
  }
});
test("the dry run is rejected or it failed on chain: at most five retries, then a refund", async () => {
  const a = world(testExchange(126));
  a.w.sendError = new Error("custom program error: 0x1771");
  await a.go();
  a.w.sendError = null;
  await a.go(310);
  assert.deepEqual([...new Set(a.sent.map(program0))], [13]);
  const b = world(testExchange(126), 900);
  b.w.status = "failed";
  for (let i = 0; i < 20; i++) await b.go(31);
  assert.equal(b.sent.length, 10, "five attempts, each one a send and a landing");
  b.w.status = "ok";
  await b.go(400);
  assert.equal(program0(b.sent.at(-1)!), 13);
});
test("429: swaps stand still, refunds go on", async () => {
  let asked = 0;
  const x = world({ ...testExchange(126), build: async () => { asked++; throw new SwapError("limited", "429", 120); } });
  await x.go();
  await x.go(60);
  assert.equal(asked, 1);
  await x.go(65);
  assert.equal(asked, 2);
  await x.go(200);
  assert.deepEqual(x.sent.map(program0).slice(0, 1), [13]);
});
test("pool data is unavailable: a known order is still refunded", async () => {
  const x = world(failing(new SwapError("price", "price")));
  await x.go();
  x.w.feedDown = true;
  await x.go(310);
  assert.deepEqual(x.sent.map(program0).slice(0, 1), [13]);
});
test("the order is already closed, close to the deadline, low on SOL, a node of another network: we send nothing", async () => {
  const a = world(testExchange(126)), b = world(testExchange(126), 15), c = world(testExchange(126)), d = world(testExchange(126));
  a.w.open = false;
  c.w.sol = 100_000_000n;
  d.w.genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  for (const x of [a, b, c, d]) {
    await x.go();
    assert.equal(x.sent.length, 0);
  }
});
test("jupiter: a route that is too large is requested shorter, the priority price is not above the gas fee", async () => {
  const asked: string[] = [], m = (k = Keypair.generate().publicKey, isSigner = false) => ({ pubkey: k.toBase58(), isSigner, isWritable: true });
  const fake = (async (u: string) => {
    const max = new URL(u).searchParams.get("maxAccounts");
    if (max) return asked.push(max), Response.json({ outAmount: "125000000", slippageBps: 50 });
    return Response.json({ setupInstructions: [], swapInstruction: { programId: JUPITER_PROGRAM.toBase58(), accounts: [m(me.publicKey, true), ...Array.from({ length: asked.length < 3 ? 40 : 4 }, () => m())], data: "AAAA" }, cleanupInstruction: null, addressLookupTableAddresses: [] });
  }) as unknown as typeof fetch;
  const x = world(jupiterExchange({ chain: { accounts: async () => [] } as unknown as RpcChain, keep: 100_000n, microLamports: 10_000_000, fetch: fake }));
  await x.go();
  assert.deepEqual(asked, ["40", "28", "18"]);
  const msg = VersionedTransaction.deserialize(x.sent[0]!).message, [limit, price] = msg.compiledInstructions.map((i) => new DataView(i.data.buffer, i.data.byteOffset));
  assert.ok((limit!.getUint32(1, true) * Number(price!.getBigUint64(1, true))) / 1e6 + 5000 <= 100_000);
});
test("setting: the test rate is not for mainnet, jupiter only with the real ZEC", () => {
  const o = { keep: 100_000n, microLamports: 0 }, chain = {} as RpcChain;
  assert.equal(makeExchange("test", file, chain, o).name, "test");
  assert.equal(makeExchange("jupiter", file, chain, o).name, "jupiter");
  assert.throws(() => makeExchange("test", { ...file, cluster: "mainnet" }, chain, o));
  assert.throws(() => makeExchange("jupiter", { ...file, mints: [key(5).publicKey.toBase58()] }, chain, o));
  assert.throws(() => makeExchange("", file, chain, o));
});
