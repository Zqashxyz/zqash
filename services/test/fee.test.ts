// The reduced fee on the real pool program (LiteSVM): our signature passes; a forgery, a foreign transaction and an expired one do not.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { Account, AccountKey, MemoryStore, SOL, ZEC, budgetIxs, concat, depositIx, type Discount } from "../../packages/account/src/index.ts";
import { LiveWorld, PROVER, SO } from "../../packages/account/test/live.ts";
import { Wallet } from "../../packages/account/test/sim.ts";
import { readPool } from "../admin/pool-view.ts";
import { Refused, cosign, readDeposit } from "../tiers/cosign.ts";

const ONE = 1_000_000_000n, BASE = 20, TIER = 5;
const skip = !existsSync(SO) || !existsSync(PROVER) ? "zqash.so and test/prover are required" : false;
const u16 = (n: number) => Uint8Array.of(n & 255, n >> 8);

/** A world where the regular fee is 0.2% and only the signer key can lower it. */
function world(signer: Keypair) {
  const w = new LiveWorld();
  // The pool creator in LiveWorld is private, so we write the settings straight into the pool account, the way Configure would do it.
  const a = w.svm.getAccount(w.cfg.pool.toBase58() as any) as any, d = new Uint8Array(a.data);
  d.set(u16(BASE), 234);
  d.set(signer.publicKey.toBytes(), 104);
  w.svm.setAccount({ ...a, data: d } as any);
  assert.deepEqual([readPool(d).feeBps, readPool(d).feeSigner], [BASE, signer.publicKey.toBase58()]);
  return { w };
}
const service = (w: LiveWorld, key: Keypair, over: Partial<Discount> = {}) => {
  const seen: Uint8Array[] = [];
  const discount: Discount = {
    signer: async () => key.publicKey.toBase58(),
    sign: async (raw) => (seen.push(raw), cosign(readDeposit(raw, w.cfg, key.publicKey.toBase58()), key, TIER)), ...over,
  };
  return { discount, seen };
};
const open = (w: LiveWorld, discount?: Discount) =>
  Account.open({ key: AccountKey.generate(), pool: w.cfg, store: new MemoryStore(), now: w.now, depositFeeBps: BASE, ports: { feed: w.feed, prover: w.prover, relay: w.relay, chain: w.chain, quotes: w.quotes, ...(discount && { discount }) } }, true);
async function settle(w: LiveWorld, a: Account, main: Wallet) {
  for (let i = 0; i < 40; i++) {
    if (!(await a.tick(main))) return;
    w.advance(20);
  }
}

test("deposit by tier, SOL and ZEC; a return from a fresh wallet goes at the regular fee and past the service", { skip }, async () => {
  const key = Keypair.generate(), { w } = world(key), main = new Wallet(), s = service(w, key), a = await open(w, s.discount);
  w.fund(main.key.publicKey, 10n * ONE);
  w.zecTo(main.key.publicKey, 500_000_000n);
  await a.deposit(SOL, 2n * ONE, main.address, TIER);
  await a.deposit(ZEC, 100_000_000n, main.address, TIER);
  await a.deposit(SOL, ONE, main.address);
  await settle(w, a, main);
  assert.deepEqual(a.history.map((h) => h.fee).reverse(), [(2n * ONE * 5n) / 10_000n, 50_000n, (ONE * 20n) / 10_000n]);
  assert.equal(s.seen.length, 2, "the regular fee does not ask for a signature");
  await a.issue(SOL, ONE);
  await settle(w, a, main);
  await a.sendBack(a.wallets[0]!.index);
  await settle(w, a, main);
  assert.equal(a.history[0]!.type, "return");
  assert.ok(a.history[0]!.fee >= (a.history[0]!.amount * 20n) / 10_000n);
  assert.equal(s.seen.length, 2, "the service did not learn about the fresh wallet");
  for (const raw of s.seen) assert.ok(!Buffer.from(raw).includes(Buffer.from(new PublicKey(a.wallets[0]!.address).toBytes())));
});
test("forgery: a foreign key, a foreign signature, a signature of another transaction", { skip }, async () => {
  const key = Keypair.generate(), { w } = world(key), main = new Wallet(), thief = Keypair.generate();
  w.fund(main.key.publicKey, 10n * ONE);
  // The client trusts a signature only after checking it itself.
  const bad = await open(w, service(w, key, { sign: async () => new Uint8Array(64).fill(1) }).discount), id = await bad.deposit(SOL, ONE, main.address, TIER);
  await bad.tick(main);
  assert.equal(bad.operations.find((o) => o.id === id)!.error, "discount signature is not valid");
  assert.equal(main.asked, 0, "the wallet was not even opened");
  // The cheater signs with his own key: the signature is valid, but the program knows another address. Code 103: fee.
  const own = await open(w, service(w, thief).discount), id2 = await own.deposit(SOL, ONE, main.address, TIER);
  await own.tick(main);
  assert.match(own.operations.find((o) => o.id === id2)!.error!, /103|0x67/);
  // A lower fee without any signature.
  const ix = depositIx(w.cfg, { from: main.key.publicKey, asset: SOL, amount: ONE, fee: 0n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72) });
  assert.match(w.run("?free", [ix], [main.key])!, /103|0x67/);
  // The real address without its signature.
  const named = depositIx(w.cfg, { from: main.key.publicKey, asset: SOL, amount: ONE, fee: 0n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72), feeSigner: key.publicKey });
  named.keys[4]!.isSigner = false;
  assert.match(w.run("?named", [named], [main.key])!, /103|0x67/);
  // They took the signature and raised the amount.
  const make = (amount: bigint) => new Transaction({ feePayer: main.key.publicKey, recentBlockhash: w.svm.latestBlockhash() as string }).add(depositIx(w.cfg, { from: main.key.publicKey, asset: SOL, amount, fee: (ONE * 5n) / 10_000n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72), feeSigner: key.publicKey }));
  const honest = make(ONE), signature = cosign(readDeposit(new Uint8Array(honest.serialize({ requireAllSignatures: false })), w.cfg, key.publicKey.toBase58()), key, TIER);
  const more = make(5n * ONE);
  more.partialSign(main.key);
  more.addSignature(key.publicKey, Buffer.from(signature));
  const raw = new Uint8Array(more.serialize({ requireAllSignatures: false, verifySignatures: false }));
  assert.ok(w.exec(raw, "x"), "rejected by the network");
  assert.equal(w.log.length, 0, "nothing got into the pool");
});
test("expiry: the signature dies together with the blockhash, the account asks for a new one by itself", { skip }, async () => {
  const key = Keypair.generate(), { w } = world(key), main = new Wallet(), s = service(w, key), a = await open(w, s.discount);
  w.fund(main.key.publicKey, 10n * ONE);
  const send = w.chain.send;
  let kept: Uint8Array | null = null;
  w.chain.send = async (raw) => void (kept = raw);
  const id = await a.deposit(SOL, ONE, main.address, TIER);
  await a.tick(main);
  assert.equal(a.operations.find((o) => o.id === id)!.state, "signed");
  w.advance(200);
  for (let i = 0; i < 400; i++) w.svm.expireBlockhash();
  assert.match(w.exec(kept!, "late")!, /lockhash/i);
  w.chain.send = send;
  await a.tick(main);
  await settle(w, a, main);
  assert.equal(a.operations.find((o) => o.id === id)!.state, "done");
  assert.equal(s.seen.length, 2);
  assert.equal(w.log.length, 1, "one deposit");
});
test("the service signs only a single deposit into our pool with the due fee", { skip }, async () => {
  const key = Keypair.generate(), { w } = world(key), from = Keypair.generate(), me = key.publicKey.toBase58();
  const good = (over: object = {}) => depositIx(w.cfg, { from: from.publicKey, asset: SOL, amount: ONE, fee: 500_000n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72), feeSigner: key.publicKey, ...over });
  const raw = (ixs: any[], payer = from.publicKey) => new Uint8Array(new Transaction({ feePayer: payer, recentBlockhash: w.svm.latestBlockhash() as string }).add(...ixs).serialize({ requireAllSignatures: false }));
  const ask = (b: Uint8Array) => cosign(readDeposit(b, w.cfg, me), key, TIER);
  assert.equal(ask(raw([...budgetIxs(450_000, 1000), good()])).length, 64);
  const other = { ...w.cfg, pool: Keypair.generate().publicKey };
  const steal = SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: from.publicKey, lamports: 1 });
  const nonce = SystemProgram.nonceAdvance({ noncePubkey: Keypair.generate().publicKey, authorizedPubkey: from.publicKey });
  const swapped = good();
  swapped.keys[3]!.pubkey = key.publicKey;
  for (const [name, b] of Object.entries({
    "the fee is too low": raw([good({ fee: 499_999n })]), "two deposits": raw([good(), good()]), "a transfer from our key": raw([good(), steal]), "a nonce, that is, no expiry": raw([nonce, good()]),
    "foreign pool": raw([depositIx(other, { from: from.publicKey, asset: SOL, amount: ONE, fee: 500_000n, partial: [1, 2, 3, 4, 5, 6, 7, 8], ct: new Uint8Array(72), feeSigner: key.publicKey })]),
    "we pay the gas": raw([good()], key.publicKey), "our key is also the vault": raw([swapped]), "garbage": concat(Uint8Array.of(1, 2, 3)),
  })) assert.throws(() => ask(b), Refused, name);
});
