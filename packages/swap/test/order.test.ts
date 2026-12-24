import assert from "node:assert/strict";
import { test } from "node:test";
import { address } from "@solana/kit";
import { Keypair, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { createTransferInstruction } from "@solana/spl-token";
import { OUT_ADDRESS, OUT_NOTE, buildFillTx, decodeOrder, estimateOut, inventorySwap, minOut, orderAddresses, refundIx, settleIx, takeIx, type Terms } from "../src/index.ts";
import { PROGRAM, VAULT_AUTH, data, lamports, newSvm, openIx, send, setMint, setToken, tokens } from "./svm.ts";

const ZEC = 100_000_000n, SOL = 1_000_000_000n;
function world() {
  const svm = newSvm();
  const [filler, evil, user] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const [mint, vault, fillerToken, evilToken] = Array.from({ length: 4 }, () => Keypair.generate().publicKey) as [any, any, any, any];
  for (const k of [filler, evil]) svm.airdrop(address(k.publicKey.toBase58()), (100n * SOL) as never);
  svm.airdrop(address(VAULT_AUTH.toBase58()), SOL as never);
  setMint(svm, mint, evil.publicKey);
  setToken(svm, vault, mint, VAULT_AUTH, 50n * ZEC);
  setToken(svm, fillerToken, mint, filler.publicKey, 0n);
  setToken(svm, evilToken, mint, evil.publicKey, ZEC);
  let n = 0;
  const now = () => svm.getClock().unixTimestamp;
  const open = (o: Partial<Terms> = {}) => {
    const nullifier = new Uint8Array(32).fill(++n);
    const terms: Terms = { outKind: OUT_ADDRESS, amountIn: 2n * ZEC, minOut: 25n * SOL, deadline: now() + 120n, recipient: user.publicKey.toBytes(), refundPartial: new Uint8Array(32).fill(9), ...o };
    const r = send(svm, [openIx(mint, vault, filler.publicKey, nullifier, terms)], [filler]);
    return { nullifier, terms, r, ...orderAddresses(PROGRAM.programId, nullifier) };
  };
  const take = (nullifier: Uint8Array, who = filler, tok = fillerToken) => takeIx(PROGRAM, { nullifier, filler: who.publicKey, fillerToken: tok, rentPayer: filler.publicKey });
  const settle = (nullifier: Uint8Array, exact: bigint, x: { who?: Keypair; to?: any } = {}) =>
    settleIx(PROGRAM, { nullifier, filler: (x.who ?? filler).publicKey, recipient: x.to ?? user.publicKey, rentPayer: filler.publicKey, solVault: VAULT_AUTH, pay: { exact } });
  const refund = (nullifier: Uint8Array) => refundIx(PROGRAM, { nullifier, vault, rentPayer: filler.publicKey });
  const later = (s: bigint) => {
    const c = svm.getClock();
    c.unixTimestamp = c.unixTimestamp + s;
    svm.setClock(c);
  };
  return { svm, filler, evil, user, mint, vault, fillerToken, evilToken, open, take, settle, refund, later, now };
}
const fails = (w: ReturnType<typeof world>, ixs: TransactionInstruction[], signers: Keypair[], code: number | RegExp) => {
  const r = send(w.svm, ixs, signers);
  assert.equal(r.ok, false, "the transaction must fail");
  assert.match(r.err, typeof code === "number" ? new RegExp(`Custom\\D+${code}\\b|0x${code.toString(16)}\\b`) : code);
};

test("fill: the recipient got SOL, the rent came back, the order is closed", () => {
  const w = world();
  const before = lamports(w.svm, w.filler.publicKey);
  const o = w.open();
  assert.ok(o.r.ok, o.r.err);
  assert.equal(tokens(w.svm, w.vault), 48n * ZEC);
  const st = decodeOrder(data(w.svm, o.order)!)!;
  assert.equal(st.minOut, 25n * SOL);
  assert.deepEqual(st.nullifier, o.nullifier);
  const r = send(w.svm, [w.take(o.nullifier), w.settle(o.nullifier, 25n * SOL)], [w.filler]);
  assert.ok(r.ok, r.err);
  assert.equal(lamports(w.svm, w.user.publicKey), 25n * SOL);
  assert.equal(tokens(w.svm, w.fillerToken), 2n * ZEC);
  assert.equal(data(w.svm, o.order), null);
  assert.equal(data(w.svm, o.orderToken), null);
  assert.equal(before - lamports(w.svm, w.filler.publicKey), 25n * SOL + 10_000n, "besides the payment only two network fees were spent");
});
test("swap into hidden SOL: money in the vault, a note for the actual amount", () => {
  const w = world();
  const partial = new Uint8Array(32).fill(5);
  const o = w.open({ outKind: OUT_NOTE, recipient: partial });
  const before = lamports(w.svm, VAULT_AUTH);
  fails(w, [w.take(o.nullifier), w.settle(o.nullifier, 26n * SOL)], [w.filler], 207);
  const r = send(w.svm, [w.take(o.nullifier), w.settle(o.nullifier, 26n * SOL, { to: VAULT_AUTH })], [w.filler]);
  assert.ok(r.ok, r.err);
  assert.equal(lamports(w.svm, VAULT_AUTH) - before, 26n * SOL);
  assert.deepEqual(r.ret.slice(0, 32), partial);
  assert.equal(Buffer.from(r.ret).readBigUInt64LE(32), 26n * SOL);
});
test("refund after the deadline: by anyone, ZEC in the vault, a refund note for the whole amount", () => {
  const w = world();
  const o = w.open();
  fails(w, [w.refund(o.nullifier)], [w.evil], 203);
  w.later(121n);
  fails(w, [w.take(o.nullifier), w.settle(o.nullifier, 25n * SOL)], [w.filler], 202);
  const r = send(w.svm, [w.refund(o.nullifier)], [w.evil]);
  assert.ok(r.ok, r.err);
  assert.equal(tokens(w.svm, w.vault), 50n * ZEC);
  assert.deepEqual(r.ret.slice(0, 32), o.terms.refundPartial);
  assert.equal(Buffer.from(r.ret).readBigUInt64LE(32), 2n * ZEC);
  assert.equal(send(w.svm, [w.refund(o.nullifier)], [w.evil]).ok, false, "second refund");
});
test("a foreign unit of ZEC on the order blocks neither the fill nor the refund", () => {
  const w = world();
  const [a, b] = [w.open(), w.open()];
  for (const o of [a, b]) assert.ok(send(w.svm, [createTransferInstruction(w.evilToken, o.orderToken, w.evil.publicKey, 1n)], [w.evil]).ok);
  assert.ok(send(w.svm, [w.take(a.nullifier), w.settle(a.nullifier, 25n * SOL)], [w.filler]).ok);
  w.later(121n);
  const r = send(w.svm, [w.refund(b.nullifier)], [w.filler]);
  assert.ok(r.ok, r.err);
  assert.equal(Buffer.from(r.ret).readBigUInt64LE(32), 2n * ZEC, "the note is only for the order amount");
});
test("an order address funded beforehand does not block opening", () => {
  const w = world();
  const a = orderAddresses(PROGRAM.programId, new Uint8Array(32).fill(1));
  for (const k of [a.order, a.orderToken]) assert.ok(send(w.svm, [SystemProgram.transfer({ fromPubkey: w.evil.publicKey, toPubkey: k, lamports: 1_000_000 })], [w.evil]).ok);
  const o = w.open();
  assert.ok(o.r.ok, o.r.err);
});
test("attacks", () => {
  const w = world();
  const [a, b] = [w.open(), w.open()];
  const pay = 25n * SOL;
  fails(w, [w.take(a.nullifier)], [w.filler], 205);
  fails(w, [w.settle(a.nullifier, pay), w.take(a.nullifier)], [w.filler], 201);
  fails(w, [w.take(a.nullifier), w.settle(b.nullifier, pay)], [w.filler], 205);
  fails(w, [w.take(a.nullifier), w.settle(a.nullifier, pay - 1n)], [w.filler], 204);
  fails(w, [w.take(a.nullifier), w.settle(a.nullifier, pay, { to: w.evil.publicKey })], [w.filler], 207);
  fails(w, [w.take(a.nullifier), w.settle(a.nullifier, pay, { who: w.evil })], [w.filler, w.evil], 205);
  fails(w, [w.take(a.nullifier), w.take(b.nullifier), w.settle(a.nullifier, pay)], [w.filler], 205);
  fails(w, [w.take(a.nullifier), w.settle(a.nullifier, pay), w.settle(a.nullifier, pay)], [w.filler], /./);
  fails(w, [w.take(a.nullifier), w.take(a.nullifier), w.settle(a.nullifier, pay)], [w.filler], 201);
  // Swapped rent recipient.
  const t = w.take(a.nullifier);
  t.keys[4]!.pubkey = w.evil.publicKey;
  fails(w, [t, w.settle(a.nullifier, pay)], [w.filler], 200);
  // Refund into a foreign vault.
  w.later(121n);
  const r = w.refund(a.nullifier);
  r.keys[2]!.pubkey = w.evilToken;
  fails(w, [r], [w.evil], 200);
  assert.equal(tokens(w.svm, a.orderToken), 2n * ZEC, "the order money is in place");
});
test("two orders to one address require two payments", () => {
  const w = world();
  const [a, b] = [w.open(), w.open()];
  const r = send(w.svm, [w.take(a.nullifier), w.take(b.nullifier), w.settle(a.nullifier, 25n * SOL), w.settle(b.nullifier, 25n * SOL)], [w.filler]);
  assert.ok(r.ok, r.err);
  assert.equal(lamports(w.svm, w.user.publicKey), 50n * SOL);
});
test("an expired or too distant deadline: the order does not open", () => {
  const w = world();
  assert.match(w.open({ deadline: w.now() }).r.err, /208|0xd0/);
  assert.match(w.open({ deadline: w.now() + 3601n }).r.err, /208|0xd0/);
  assert.match(w.open({ minOut: 0n }).r.err, /209|0xd1/);
  assert.equal(tokens(w.svm, w.vault), 50n * ZEC);
});
test("devnet stub: the filler pays from its own money", () => {
  const w = world();
  const o = w.open();
  const tx = buildFillTx(PROGRAM, { order: { nullifier: o.nullifier, amountIn: o.terms.amountIn, minOut: o.terms.minOut, recipient: w.user.publicKey, rentPayer: w.filler.publicKey }, filler: w.filler.publicKey, swap: inventorySwap(), pay: { exact: 25n * SOL }, mint: w.mint, solVault: VAULT_AUTH, tables: [], blockhash: w.svm.latestBlockhash() });
  const r = send(w.svm, tx, [w.filler]);
  assert.ok(r.ok, r.err);
  assert.equal(lamports(w.svm, w.user.publicKey), 25n * SOL);
});
test("rate estimate and minimum", () => {
  const l = [{ amountIn: 100n, amountOut: 1000n }, { amountIn: 1000n, amountOut: 9000n }];
  assert.equal(estimateOut(l, 50n), 500n);
  assert.equal(estimateOut(l, 500n), 4500n);
  assert.throws(() => estimateOut(l, 1001n));
  assert.equal(minOut(10_000n, 100, 50n), 9850n);
  assert.throws(() => minOut(10n, 100, 50n));
});
