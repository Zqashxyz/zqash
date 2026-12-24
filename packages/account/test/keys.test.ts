import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inspect } from "node:util";
import { Keypair } from "@solana/web3.js";
import { P, digestBytes, hex, readDigest } from "../src/bytes.ts";
import { AccountKey, KeyFileError, exportKeyFile, exportWalletBase58, exportWalletJson, importKeyFile } from "../src/keys.ts";
import { ZEC, commitment, decryptNote, deriveNote, encryptNote, nullifier } from "../src/note.ts";
import { compress } from "../src/poseidon2.ts";
import { DEPTH, Tree } from "../src/tree.ts";
import { base58 } from "@scure/base";
import { vectors } from "./vectors.ts";

const load = (n: string) => JSON.parse(readFileSync(new URL(`./vectors/${n}.json`, import.meta.url), "utf8"));
const problem = (p: string) => (e: unknown) => e instanceof KeyFileError && e.problem === p;

test("Poseidon2 equals the Rust code of the core", () => {
  for (const v of load("poseidon2")) assert.deepEqual(compress(v.l, v.r), v.out);
});
test("derivation from the account key equals the saved vectors", () => assert.deepEqual(vectors(), load("account")));
test("network, pool and number change the secrets; the wallet does not depend on the pool", () => {
  const k = new AccountKey(new Uint8Array(32).fill(1));
  const s = { cluster: new Uint8Array(32).fill(2), pool: new Uint8Array(32).fill(3) };
  const all = [s, { ...s, pool: s.cluster }, { ...s, cluster: s.pool }].flatMap((x) => [0n, 1n].flatMap((n) => Object.values(k.noteSecrets(x, n)).map(String)));
  assert.equal(new Set(all).size, all.length);
  assert.notEqual(k.wallet(s.cluster, 0).address, k.wallet(s.pool, 0).address);
});
test("key file: there and back, with and without a password, as a string", () => {
  const k = AccountKey.generate();
  assert.deepEqual(importKeyFile(exportKeyFile(k)).bytes(), k.bytes());
  assert.deepEqual(importKeyFile("\uFEFF  " + k.toString() + "\n").bytes(), k.bytes());
  const f = exportKeyFile(k, "password 1");
  assert.ok(!f.includes(k.toString()));
  assert.deepEqual(importKeyFile(f, "password 1").bytes(), k.bytes());
  assert.throws(() => importKeyFile(f), problem("password-needed"));
  assert.throws(() => importKeyFile(f, "x"), problem("wrong-password"));
});
test("a broken, a foreign and a newer file are told apart", () => {
  const s = AccountKey.generate().toString();
  const bad = s.slice(0, -1) + (s.endsWith("2") ? "3" : "2");
  assert.throws(() => importKeyFile(bad), problem("damaged"));
  assert.throws(() => importKeyFile(s.slice(0, 20)), problem("damaged"));
  assert.throws(() => importKeyFile("[1,2,3]"), problem("not-a-key"));
  assert.throws(() => importKeyFile("hello"), problem("not-a-key"));
  assert.throws(() => importKeyFile("null"), problem("not-a-key"));
  assert.throws(() => importKeyFile('{"format":"zqash-account-key","version":2}'), problem("newer-version"));
});
test("the key does not leak through JSON and logs", () => {
  const k = AccountKey.generate();
  for (const s of [JSON.stringify({ k }), inspect(k), inspect({ k }, { depth: 9, showHidden: true })]) {
    assert.ok(!s.includes(k.toString()) && !s.includes(hex(k.bytes())), s);
  }
});
test("the exported wallet opens as a normal Solana key", () => {
  const w = AccountKey.generate().wallet(new Uint8Array(32), 5);
  for (const b of [base58.decode(exportWalletBase58(w)), Uint8Array.from(JSON.parse(exportWalletJson(w)))]) {
    assert.equal(b.length, 64);
    assert.equal(Keypair.fromSecretKey(b).publicKey.toBase58(), w.address);
  }
});
test("note: cipher, foreign key, tampering, non-canonical bytes", () => {
  const key = new Uint8Array(32).fill(4);
  const n = { asset: ZEC, kind: 1, tag: 7, amount: 2n ** 64n - 1n, number: 2n ** 63n + 5n };
  const ct = encryptNote(key, n);
  assert.equal(ct.length, 72);
  assert.deepEqual(decryptNote(key, ct), n);
  assert.equal(decryptNote(new Uint8Array(32), ct), null);
  ct[30]! ^= 1;
  assert.equal(decryptNote(key, ct), null);
  const b = digestBytes([P - 1, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(readDigest(b)[0], P - 1);
  new DataView(b.buffer).setUint32(0, P, true);
  assert.throws(() => readDigest(b));
});
test("the nullifier depends on the place: equal notes do not burn each other", () => {
  const k = AccountKey.generate(), s = { cluster: new Uint8Array(32), pool: new Uint8Array(32) };
  const n = deriveNote(k, s, 1n);
  assert.deepEqual(commitment(n.partial, 1, 5n), commitment(deriveNote(k, s, 1n).partial, 1, 5n));
  assert.notDeepEqual(nullifier(n.sk, 0), nullifier(n.sk, 2));
});
test("tree: the path of every leaf leads to the root, save and load", () => {
  const t = new Tree();
  const leaf = (i: number) => compress([i, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0, 0]);
  for (let i = 0; i < 13; i++) t.append(leaf(i));
  for (let i = 0; i < 13; i++) {
    let h = leaf(i);
    t.path(i).forEach((s, l) => (h = (i >> l) & 1 ? compress(s, h) : compress(h, s)));
    assert.deepEqual(h, t.root);
  }
  assert.equal(t.path(0).length, DEPTH);
  assert.deepEqual(Tree.fromBytes(t.toBytes()).root, t.root);
  assert.equal(Tree.fromBytes(t.toBytes(), 12).size, 12);
});
