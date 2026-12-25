// Accepting requests: rejection before spending, replacement, speed-up, and what exactly stays in the database and the log. The proof is real, the network is fake.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import {
  Account, AccountKey, MemoryStore, SOL, ZERO, commitment, concat, digestBytes, encode, hex, readDigest, u64le, type PoolConfig, type SeenEvent, type Statement,
} from "../../packages/account/src/index.ts";
import { Tree } from "../../packages/account/src/tree.ts";
import { HttpRelay, wasmProver, type RawAccount, type RelayJob, type RpcChain } from "../client/index.ts";
import { RelayDb } from "../src/relay-db.ts";
import { relayServer } from "../src/relay-http.ts";
import { Relayer } from "../src/relayer.ts";
import { nullifierAddress } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const pool: PoolConfig = { programId: key(1).publicKey, pool: key(2).publicKey, tree: key(3).publicKey, cluster: new Uint8Array(32).fill(4), mints: [key(5).publicKey] };
const relayerKey = key(6), depositor = key(7), wasm = await loadWasm(), FEE = 1_000_000n;
const dir = mkdtempSync(join(tmpdir(), "zq-relay-")), db = new RelayDb(join(dir, "relay.sqlite"));

/** A network of one tree and a list of spent notes. */
const tree = new Tree(), spent = new Set<string>();
let to = "", seq = 0n, sends = 0, recipient: RawAccount | null = null;
const roots = new Map<bigint, Uint8Array>([[0n, digestBytes(tree.root)]]);
const treeData = () => {
  const d = new Uint8Array(832 + 512 * 32);
  d.set(u64le(BigInt(tree.size)), 40);
  d.set(u64le(seq), 48);
  for (const [s, r] of roots) d.set(r, 832 + Number(s % 512n) * 32);
  return d;
};
const chain = {
  accounts: async (keys: (PublicKey | string)[]) =>
    keys.map(String).map((k): RawAccount | null => (k === pool.tree.toBase58() ? { owner: pool.programId.toBase58(), lamports: 1n, data: treeData() } : spent.has(k) ? { owner: pool.programId.toBase58(), lamports: 1n, data: new Uint8Array() } : k === to ? recipient : null)),
  rent: async (n: number) => 700_000 + n * 2575, balance: async () => 0n,
  send: async () => void sends++, rpc: { call: async () => [] },
} as unknown as RpcChain;
const relayer = new Relayer({ chain, db, key: relayerKey, rules: { pool, relayer: relayerKey.publicKey, params: 2, fees: { 1: FEE, 2: 25_000n }, maxDelay: 3600, verify: wasm.verify } });

const lines: string[] = [], print = console.log;
console.log = (...x) => void lines.push(x.join(" "));
const server = relayServer(relayer, { behindProxy: true, submits: 40, reads: 1000 }).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => (server.closeAllConnections(), server.close(), (console.log = print)));

/** An account with one deposit builds a real request. */
const secret = AccountKey.generate(), log: SeenEvent[] = [], jobs: RelayJob[] = [];
let raw: Uint8Array | null = null;
const account = await Account.open({
  key: secret, pool, store: new MemoryStore(),
  ports: {
    feed: { events: async (n) => log.slice(n) }, prover: wasmProver(wasm, 2), quotes: { minOut: async () => 1n },
    relay: { info: async () => ({ relayer: relayer.address, fee: { 1: FEE } }), submit: async (j) => void jobs.push(j), status: async () => ({ state: "queued" }), hurry: async () => ({ state: "unknown" }), refund: async () => {} },
    chain: { blockhash: async () => ({ blockhash: base58.encode(new Uint8Array(32).fill(9)), lastValidBlockHeight: 100 }), blockHeight: async () => 1, balance: async () => 0n, tokenAccounts: async () => [], status: async () => "unknown", priority: async () => 0, accounts: async () => [], rent: async () => 0, send: async (b) => void (raw = b) },
  },
}, true);
await account.deposit(SOL, 900_000_000n, depositor.publicKey.toBase58());
await account.tick({ address: depositor.publicKey.toBase58(), sign: async (t) => (t.partialSign(depositor), t) });
const { Transaction } = await import("@solana/web3.js");
const d = new Uint8Array(Transaction.from(raw!).instructions.at(-1)!.data), cm = commitment(readDigest(d.slice(18, 50)), SOL, 900_000_000n), depositTx = base58.encode(raw!.slice(1, 65));
tree.append(cm);
tree.append(ZERO);
roots.set(++seq, digestBytes(tree.root));
log.push({ signature: depositTx, time: 1_700_000_000, event: { type: "deposit", pool: pool.pool.toBytes(), index: 0, rootSeq: 1n, root: tree.root, asset: SOL, amount: 900_000_000n, fee: 0n, depositor: depositor.publicKey.toBytes(), cm, ct: d.slice(50) } });
await account.tick();
await account.issue(SOL, 100_000_000n, 600);
await account.tick();
const job = jobs[0]!, s = job.statement, nf1 = hex(digestBytes(s.nf1));
to = base58.encode(s.recipient);
const MARKS = { cookie: "session=MARK-COOKIE", "user-agent": "MARK-AGENT", "x-forwarded-for": "198.51.100.23, 203.0.113.77", referer: "https://app.zqash.xyz/?user=MARK-REF" };
const post = async (path: string, x: unknown, headers: Record<string, string> = MARKS) => {
  const r = await fetch(url + path, { method: "POST", body: (x instanceof Uint8Array ? x : encode(x)) as BodyInit, headers });
  return { code: r.status, headers: r.headers, body: (await r.json()) as any };
};
const files = () => readdirSync(dir).map((f) => readFileSync(join(dir, f)).toString("latin1")).join("");

test("before acceptance: foreign pool, fee, set, relayer, extra fields, a broken proof", async () => {
  const cases: [string, (x: any) => void][] = [
    ["wrong pool", (x) => (x.statement.pool = new Uint8Array(32))], ["wrong pool", (x) => (x.statement.cluster = new Uint8Array(32))], ["fee", (x) => (x.statement.fee = 0n)], ["fee", (x) => (x.statement.fee = FEE + 1n)],
    ["parameter set", (x) => (x.statement.params = 1)], ["wrong relayer", (x) => (x.statement.relayer = depositor.publicKey.toBytes())], ["same nullifier", (x) => (x.statement.nf2 = x.statement.nf1)],
    ["proof", (x) => (x.statement.amount += 1n)], ["proof", (x) => (x.statement.recipient = depositor.publicKey.toBytes())], ["proof", (x) => (x.proof[40_000] ^= 1)], ["proof", (x) => (x.statement.ct1[5] ^= 1)],
    ["format", (x) => (x.user = "42")], ["format", (x) => (x.statement.session = "42")], ["format", (x) => (x.statement.nf1 = [1, 2])], ["format", (x) => (x.statement.nf1[0] = 2 ** 31)], ["format", (x) => (x.proof = new Uint8Array(200_000))],
    ["format", (x) => (x.notBefore = -1)], ["format", (x) => (x.statement.amount = 5)], ["delay too long", (x) => (x.notBefore = 9_999_999_999)],
  ];
  for (const [why, spoil] of cases) {
    const x = structuredClone(job);
    spoil(x);
    const r = await post("/v1/submit", x, { "x-forwarded-for": String(Math.random()) });
    // A body that is too large is cut off before parsing.
    if (r.code !== 413) assert.deepEqual([r.code, r.body], [400, { state: "rejected", reason: why }]);
  }
  assert.equal((await post("/v1/submit", new TextEncoder().encode("{"), {})).code, 400);
  assert.equal((await post("/v1/submit", encode(null), {})).code, 400);
  assert.equal((await post("/v1/submit", new TextEncoder().encode('{"statement":{"$n":"x"}}'), {})).code, 400);
  assert.equal(db.active().length, 0);
  assert.equal(sends, 0, "not a single transaction");
});
test("the recipient cannot be paid, the root is stale: rejection without spending", async () => {
  recipient = { owner: pool.programId.toBase58(), lamports: 1n, data: new Uint8Array(8) };
  assert.equal((await post("/v1/submit", job)).body.reason, "recipient cannot receive SOL");
  recipient = null;
  const was = seq;
  seq = 600n;
  assert.equal((await post("/v1/submit", job)).body.reason, "stale root");
  seq = was;
  assert.equal(sends, 0);
});
test("the client remembers a rejection and gives it to the account", async () => {
  const c = new HttpRelay(url), bad = structuredClone(job);
  (bad.statement as any).fee = 5n;
  await c.submit(bad);
  assert.deepEqual(await c.status(nf1), { state: "rejected", reason: "fee" });
  assert.deepEqual((await c.info()).fee, { 1: FEE, 2: 25_000n });
  assert.equal((await c.info()).params, 2);
});
test("accept, repeat, Now; no cookies in the answer", async () => {
  const r = await post("/v1/submit", job);
  assert.deepEqual(r.body, { state: "queued" });
  assert.equal(r.headers.get("set-cookie"), null);
  assert.equal(r.headers.get("access-control-allow-credentials"), null);
  assert.deepEqual(db.active().map((x) => x.notBefore), [job.notBefore]);
  assert.deepEqual((await post("/v1/status", { nf1 })).body, { state: "queued" });
  assert.deepEqual((await post("/v1/status", { nf1: "00".repeat(32) })).body, { state: "unknown" });
  await post("/v1/submit", { ...job, notBefore: job.notBefore + 500 });
  assert.equal(db.active()[0]!.notBefore, job.notBefore, "it is never moved later");
  await relayer.step();
  assert.equal(db.active()[0]!.state, "queued", "the time has not come");
  // Now: a short request with nf1 only. An unknown one changes nothing.
  const c = new HttpRelay(url), other = "00".repeat(32);
  assert.deepEqual(await c.hurry(other), { state: "unknown" });
  assert.equal(db.get(other), null);
  assert.equal((await post("/v1/now", { nf1: "x" })).code, 400);
  assert.equal(db.active()[0]!.notBefore, job.notBefore);
  for (let i = 0; i < 2; i++) assert.deepEqual(await c.hurry(nf1), { state: "queued" });
  assert.deepEqual(db.active().map((x) => [x.nf1, x.notBefore]), [[nf1, 0]], "one request, its time has come");
  // The same note under another leading nullifier: the slot is already taken.
  const twin: Statement = { ...s, nf1: s.nf2, nf2: s.nf1 };
  assert.equal((await post("/v1/submit", { ...job, statement: twin })).body.reason, "note is busy");
});
test("a deposit and an issue are not linked by anything: the database while the request waits, the database after, the log", async () => {
  const forms = (n: string, b: Uint8Array): [string, string][] => [[n, Buffer.from(b).toString("latin1")], [n + " hex", hex(b)], [n + " base58", base58.encode(b)], [n + " base64", Buffer.from(b).toString("base64")]];
  const link: [string, string][] = [
    ["cookie", "MARK-COOKIE"], ["agent", "MARK-AGENT"], ["page", "MARK-REF"], ["ip", "203.0.113"], ["ip", "198.51.100"], ["ip", "127.0.0.1"], ["account key", secret.toString()], ["deposit tx", depositTx],
    ...forms("wallet", depositor.publicKey.toBytes()), ...forms("deposit note", digestBytes(cm)), ...forms("deposit ciphertext", d.slice(50)), ...forms("account key", secret.bytes()),
    ...forms("wallet secret", account.walletKey(0).secretKey.slice(0, 32)),
  ];
  const waiting = files();
  assert.ok(waiting.includes('"proof"'), "the request is in the database");
  for (const [n, x] of link) assert.ok(!waiting.includes(x), "waiting: " + n);
  // A time in the past is not stored: it almost equals the request time.
  await post("/v1/submit", { ...job, notBefore: Math.floor(Date.now() / 1000) - 1 });
  assert.equal(db.active()[0]!.notBefore, 0);
  // The operation went through on the network.
  spent.add(nullifierAddress(pool, s.nf1)[0].toBase58());
  await relayer.step();
  await relayer.idle();
  assert.deepEqual((await post("/v1/status", { nf1 })).body, { state: "sent" });
  const after = files(), journal = lines.join("\n");
  for (const [n, x] of [...link, ["proof", '"proof"'], ...forms("recipient", s.recipient), ...forms("nf2", digestBytes(s.nf2)), ["amount", "100000000"]] as [string, string][]) {
    assert.ok(!after.includes(x), "after: " + n);
    assert.ok(!journal.includes(x), "log: " + n);
  }
  assert.ok(!journal.includes(nf1));
  assert.ok(lines.length > 0);
  // The list of database fields is fixed: a new field must pass through this test deliberately.
  const row = db.get(nf1)!;
  assert.deepEqual(row, { nf1, nf2: "", state: "done", reason: null, notBefore: 0, attempt: 0, job: null, tx: null, txSignature: null, txLast: null });
  assert.equal(sends, 0, "an operation that already went through is not paid twice");
});
test("request limit: addresses live only in memory", async () => {
  const codes = [];
  for (let i = 0; i < 45; i++) codes.push((await post("/v1/submit", {}, { "x-forwarded-for": "192.0.2.1" })).code);
  assert.equal(codes.filter((c) => c === 429).length, 5);
  assert.equal((await post("/v1/submit", {}, { "x-forwarded-for": "192.0.2.2" })).code, 400, "another address is not affected");
  assert.equal((await post("/v1/submit", {}, { "x-forwarded-for": "9.9.9.9, 192.0.2.1" })).code, 429, "an address made up by the client does not help");
  assert.ok(!files().includes("192.0.2") && !lines.join().includes("192.0.2"));
});
