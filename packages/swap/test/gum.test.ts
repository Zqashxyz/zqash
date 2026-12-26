import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Message, PublicKey } from "@solana/web3.js";
import { checkMove, checkWithdraw, coins, fromPriceLots, lotsFor, orderMessage, toPriceLots, units, worth, type GumMarket } from "../src/perps/gum.ts";

const W = "Em6jV57Fi2FEFj1hem6A8aEdwxoPYmFnqSmuNBXLfZ5z", T = "7aZZtwx9NwyjhqU5aEduDi3b4ck3EwQmwf7XzBBrceq5", OTHER = "9LTUNbbymXYWnynhY8LxtK57UHxs7qNcn2gX8BDQjsTE";
const ZEC: GumMarket = { symbol: "ZEC", baseDecimals: 6, baseLotSize: 1000, quoteLotSize: 10 }, NVDA: GumMarket = { symbol: "NVDA", baseDecimals: 6, baseLotSize: 10000, quoteLotSize: 100 };
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("the bytes of an order are the ones GUM asks to sign", () => {
  // Two quotes of api.gum.ag for this wallet, 26 December 2026.
  const buy = "841e0ced4bb9833db44df17e74bf1908e4623f1dcf613e52179b0f57467bb2090afd23d1134d8b39513c49c67720abbffa8addf50eb783a890bab5fb6473bedb01cc73f7a63e0a4e38ad065ea1236955a25405f09d2303f7436c6dfe5a5fdea381260300030000005a4543ea3e0100000000001800000000000000000100010115cd5b0700000000";
  const at = (h: string) => new PublicKey(Buffer.from(h.slice(0, 64), "hex")).toBase58();
  assert.equal(hex(orderMessage(W, at(buy), { symbol: "ZEC", buys: true, lots: 24n, priceLots: toPriceLots(ZEC, 816_420_000n), onlyReduce: false, id: 123456789n })), buy);
  const sell = "71e57dcc675bbbc916364f0fca5899453a2c572c10c1f7a242701d3f7feb33590afd23d1134d8b39513c49c67720abbffa8addf50eb783a890bab5fb6473bedb01cc73f7a63e0a4e38ad065ea1236955a25405f09d2303f7436c6dfe5a5fdea3811f0300040000004e56444178360000000000000e0000000000000001010101";
  const mine = hex(orderMessage(W, at(sell), { symbol: "NVDA", buys: false, lots: 14n, priceLots: toPriceLots(NVDA, 139_440_000n), onlyReduce: true, id: 5n }));
  // Theirs has no number of the order, ours always has one: the length byte and the end differ.
  assert.equal(mine.slice(0, 194), sell.slice(0, 194));
  assert.equal(mine.slice(196), sell.slice(196) + "010500000000000000");
});

test("lots and prices without floats", () => {
  assert.equal(units("808.6", 6), 808_600_000n);
  assert.equal(units("0.0000019", 6), 1n);
  assert.throws(() => units("-1", 6));
  assert.throws(() => units("1e5", 6));
  assert.equal(lotsFor(ZEC, 30_000_000n, 808_600_000n), 37n);
  assert.equal(worth(ZEC, 37n, 808_600_000n), 29_918_200n);
  assert.equal(fromPriceLots(ZEC, toPriceLots(ZEC, 816_425_999n)), 816_420_000n);
  assert.equal(coins(ZEC, 37n), "0.037");
  assert.equal(coins(NVDA, 100n), "1");
});

const file = new URL("./gum-moves.json", import.meta.url);
test("transfers: only ours, only this amount, nothing else in the transaction", { skip: !existsSync(file) }, () => {
  const s = JSON.parse(readFileSync(file, "utf8")) as { in10: string; out9: string; leverage: string; withdraw10: string };
  const b = (x: string) => new Uint8Array(Buffer.from(x, "base64")), at = { owner: W, account: T };
  const ok = checkMove(b(s.in10), { kind: "in", amount: 10_000_000n, ...at }), signed = ok.signed(new Uint8Array(64).fill(7));
  assert.equal(signed.length, b(s.in10).length);
  assert.deepEqual(signed.slice(3 + 64 + 2, 3 + 64 + 2 + 64 + 0).filter((x) => x !== 7).length, 0);
  assert.deepEqual(signed.slice(signed.length - ok.message.length), ok.message);
  checkMove(b(s.out9), { kind: "out", amount: 9_000_000n, ...at });
  assert.throws(() => checkMove(b(s.in10), { kind: "in", amount: 10_000_001n, ...at }), /amount/);
  assert.throws(() => checkMove(b(s.in10), { kind: "out", amount: 10_000_000n, ...at }), /call/);
  assert.throws(() => checkMove(b(s.in10), { kind: "in", amount: 10_000_000n, owner: OTHER, account: T }), /signer/);
  assert.throws(() => checkMove(b(s.in10), { kind: "in", amount: 10_000_000n, owner: W, account: OTHER }), /account/);
  assert.throws(() => checkMove(b(s.leverage), { kind: "in", amount: 3n, ...at }));
  checkWithdraw(b(s.withdraw10), { owner: W, to: W, amount: 10_000_000n });
  assert.throws(() => checkWithdraw(b(s.withdraw10), { owner: W, to: OTHER, amount: 10_000_000n }), /address/);
  assert.throws(() => checkWithdraw(b(s.withdraw10), { owner: W, to: W, amount: 9_999_999n }), /amount/);
  // The same transfer with one more call in it.
  const m = Message.from(Buffer.from(ok.message));
  m.instructions.push({ programIdIndex: 5, accounts: [2, 4, 1], data: m.instructions[0]!.data });
  const longer = new Uint8Array([...b(s.in10).slice(0, b(s.in10).length - ok.message.length), ...m.serialize()]);
  assert.throws(() => checkMove(longer, { kind: "in", amount: 10_000_000n, ...at }), /foreign call/);
});
