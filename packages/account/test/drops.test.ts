// Drops: a stranger sends money to the drop address, the account finds it and spends it, and the sender cannot see where it went.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { Account, AccountKey, MemoryStore, SOL, ZEC, base64, compress, decryptNote, depositIx, digestBytes, dropAddress, dropRho, emptyLedger, hex, nullifier, ownerOf, parseDropAddress, sealDrop, transaction, type SeenEvent } from "../src/index.ts";
import { FEE, World, Wallet, options, settle } from "./sim.ts";

const scopeOf = (w: World) => ({ cluster: w.cfg.cluster, pool: w.cfg.pool.toBytes() });
async function sendDrop(w: World, sender: Wallet, to: string, amount: bigint, number: bigint, asset: number = ZEC) {
  const { partial, ct } = sealDrop(parseDropAddress(to, scopeOf(w)), asset, amount, number), t = transaction(sender.key.publicKey, await w.chain.blockhash(), [depositIx(w.cfg, { from: sender.key.publicKey, asset, amount, fee: 0n, partial, ct })]);
  t.sign(sender.key);
  await w.chain.send(new Uint8Array(t.serialize()));
}
function world() {
  const w = new World(), till = new Wallet();
  w.add(w.sol, till.address, 10n ** 10n);
  w.add(w.zec, till.address, 10n ** 10n);
  return { w, till };
}
test("the address: another pool, a typo and rubbish do not pass, two accounts differ", () => {
  const { w } = world(), k = AccountKey.generate(), s = scopeOf(w), a = dropAddress(k, s);
  assert.match(a, /^zqd1[1-9A-HJ-NP-Za-km-z]{85,95}$/);
  assert.deepEqual(parseDropAddress(a, s), { owner: ownerOf(k.dropKeys(s).sk), cipher: k.dropKeys(s).cipher });
  assert.throws(() => parseDropAddress(a, { ...s, pool: new Uint8Array(32).fill(1) }));
  assert.throws(() => parseDropAddress(a.slice(0, -1) + (a.endsWith("2") ? "3" : "2"), s));
  for (const x of ["", "zq1abc", "zqd1", "zqd1" + "1".repeat(90), k.toString()]) assert.throws(() => parseDropAddress(x, s));
  assert.notEqual(a, dropAddress(AccountKey.generate(), s));
  // The address opens neither the notes of the account nor its storage.
  assert.notEqual(hex(k.dropKeys(s).cipher), hex(k.noteCipherKey(s)));
});
test("drops arrive, are seen on another device and are spent together with own notes", async () => {
  const { w, till } = world(), key = AccountKey.generate(), a = await Account.open(options(w, key, new MemoryStore()), true), other = await Account.open(options(w, AccountKey.generate(), new MemoryStore()), true), main = new Wallet();
  w.add(w.zec, main.address, 10n ** 9n);
  w.add(w.sol, main.address, 10n ** 9n);
  await a.deposit(ZEC, 1_000_000n, main.address);
  await settle(w, a, main);
  for (const [i, n] of [300_000n, 200_000n, 500_000n].entries()) await sendDrop(w, till, a.dropAddress, n, BigInt(i + 1));
  await sendDrop(w, till, a.dropAddress, 5_000_000n, 9n, SOL);
  await a.tick();
  await other.tick();
  assert.equal(other.history.length, 0, "a foreign account sees nothing");
  assert.equal(a.balance(ZEC).total, 2_000_000n);
  assert.equal(a.balance(SOL).total, 5_000_000n);
  assert.deepEqual(a.history.map((h) => [h.type, h.amount]), [["drop", 5_000_000n], ["drop", 500_000n], ["drop", 200_000n], ["drop", 300_000n], ["deposit", 1_000_000n]]);
  assert.equal(a.history[0]!.address, till.address);
  const b = await Account.open(options(w, key, new MemoryStore()), true);
  await b.tick();
  assert.deepEqual([b.history, b.balance(ZEC)], [a.history, a.balance(ZEC)]);
  const to = Keypair.generate().publicKey.toBase58(), max = await a.maxSpend(ZEC);
  assert.equal(max, 2_000_000n - 3n * FEE[ZEC]!);
  await a.withdraw(ZEC, max, to);
  await settle(w, a, null);
  assert.equal(a.balance(ZEC).total, 0n);
  assert.equal([...w.zec].find(([k]) => k !== till.address && k !== main.address && k !== w.relayer.toBase58())![1], max);
});
test("the sender knows the address and every number and still cannot tell which spend is this account", async () => {
  const { w, till } = world(), key = AccountKey.generate(), a = await Account.open(options(w, key, new MemoryStore()), true), s = scopeOf(w), address = parseDropAddress(a.dropAddress, s);
  await sendDrop(w, till, a.dropAddress, 900_000n, 77n);
  await a.tick();
  await a.withdraw(ZEC, 400_000n, Keypair.generate().publicKey.toBase58());
  await settle(w, a, null);
  const spend = w.log.find((x: SeenEvent) => x.event.type === "transact")!.event;
  assert.ok(spend.type === "transact");
  // Everything the sender has: the owner, the shared key, rho, the leaf index. The ciphertexts of the spend do not open with it.
  assert.deepEqual([decryptNote(address.cipher, spend.ct1), decryptNote(address.cipher, spend.ct2)], [null, null]);
  const rho = dropRho(address.cipher, 77n), known = [address.owner, rho, compress(address.owner, rho)], nfs = [spend.nf1, spend.nf2].map(hex);
  for (const x of known) assert.ok(!nfs.includes(hex(digestBytes(nullifier(x, 0)))), "the spent mark is not computable from what the sender knows");
  assert.ok(nfs.includes(hex(digestBytes(nullifier(key.dropKeys(s).sk, 0)))), "and it is computable from the secret of the account");
  const text = JSON.stringify(spend, (_, v) => (v instanceof Uint8Array ? hex(v) : typeof v === "bigint" ? String(v) : v));
  for (const x of [hex(digestBytes(address.owner)), hex(address.cipher), base64(address.cipher)]) assert.ok(!text.includes(x));
});
test("a sealed note that lies about its amount or kind is not shown", async () => {
  const { w, till } = world(), a = await Account.open(options(w, AccountKey.generate(), new MemoryStore()), true), to = parseDropAddress(a.dropAddress, scopeOf(w));
  const send = async (partial: any, ct: Uint8Array) => { const t = transaction(till.key.publicKey, await w.chain.blockhash(), [depositIx(w.cfg, { from: till.key.publicKey, asset: ZEC, amount: 1000n, fee: 0n, partial, ct })]); t.sign(till.key); await w.chain.send(new Uint8Array(t.serialize())); };
  await send(sealDrop(to, ZEC, 1000n, 1n).partial, sealDrop(to, ZEC, 1000n, 2n).ct);
  await a.tick();
  assert.equal(a.balance(ZEC).total, 0n, "the commitment does not match the number");
  // The amount on chain is the truth, whatever is written inside.
  await send(sealDrop(to, ZEC, 1n, 3n).partial, sealDrop(to, ZEC, 999_999n, 3n).ct);
  await a.tick();
  assert.equal(a.balance(ZEC).total, 1000n);
});
test("an old tab read past a drop: the new version reads everything again and loses nothing", async () => {
  const { w, till } = world(), key = AccountKey.generate(), store = new MemoryStore(), a = await Account.open(options(w, key, store), true), main = new Wallet();
  w.add(w.sol, main.address, 10n ** 10n);
  await a.deposit(SOL, 10n ** 9n, main.address);
  await settle(w, a, main);
  await a.issue(SOL, 10n ** 8n);
  await settle(w, a, null);
  await sendDrop(w, till, a.dropAddress, 700_000n, 5n);
  await a.tick();
  const want = [a.history, a.wallets, a.balance(ZEC), a.balance(SOL)];
  // The same account as an older version leaves it: the event is counted, the note is not there.
  const { SealedStore, decode, encode } = await import("../src/index.ts"), s = scopeOf(w), sealed = new SealedStore(store, key.storageKey(s), key.storageName(s)), st = decode<any>((await sealed.get("state"))!);
  st.ledger.notes = st.ledger.notes.filter((n: any) => !n.drop);
  st.ledger.history = st.ledger.history.filter((h: any) => h.type !== "drop");
  delete st.ledger.dropCursor;
  await sealed.put({ state: encode(st) });
  const b = await Account.open(options(w, key, store), true);
  assert.equal(b.balance(ZEC).total, 0n);
  await b.tick();
  assert.deepEqual([b.history, b.wallets, b.balance(ZEC), b.balance(SOL)], want);
  assert.ok(b.operations.every((o) => o.state === "done"));
  assert.equal(emptyLedger().dropCursor, 0);
});
