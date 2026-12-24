// A delayed request and an ageing root on a real node: 420 deposits move the root journal, the issue is due in 20 hours.
// Then a ZEC order: it cannot be sent early, the root expires, the relayer rejects it, the account builds a new proof.
// Needs a running scripts/localnet.sh.
//   node scripts/old-root.ts <key folder>
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Keypair, SystemProgram, type Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Account, AccountKey, MemoryStore, P, SOL, ZEC, depositIx, isFinal, view, type SpendOp } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { loadKey } from "../src/config.ts";
import { sleep, unix } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const root = new URL("../", import.meta.url).pathname, keys = process.argv[2]!, run = join(root, ".run/localnet"), data = join(root, ".run/old-root"), LOCAL = "http://127.0.0.1:8899";
rmSync(data, { recursive: true, force: true });
const file = JSON.parse(readFileSync(join(run, "pool.json"), "utf8")) as PoolFile, pool = poolConfig(file), chain = new RpcChain(new Rpc([LOCAL], { paceMs: 0 }));
assert.equal(file.cluster, "localnet");
const say = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);
const [deployer, relayerKey] = [loadKey(join(keys, "localnet-deployer.json")), loadKey(join(keys, "localnet-relayer.json"))], user = Keypair.generate();
const env = { ...process.env, ZQASH_POOL: join(run, "pool.json"), ZQASH_DATA: data, ZQASH_RPC: LOCAL, ZQASH_FEE_SOL: "1000000", ZQASH_FEE_ZEC: "25000", ZQASH_RELAYER_KEY: join(keys, "localnet-relayer.json"), ZQASH_FEED_PORT: "8751", ZQASH_RELAY_PORT: "8750", ZQASH_POLL_MS: "500", ZQASH_FILLER_KEY: join(keys, "localnet-filler.json"), ZQASH_FEED_URL: "http://127.0.0.1:8751", ZQASH_SWAP: "test" };
const all: ChildProcess[] = [], service = (n: string) => (all.push(spawn(process.execPath, [join(root, "src/bin", n + ".ts")], { env, stdio: "ignore" })), all.at(-1)!);
process.on("exit", () => all.forEach((p) => p.kill("SIGKILL")));
const send = async (signers: Keypair[], ixs: Parameters<typeof legacyTx>[2]) => assert.equal(await deliver(chain, legacyTx(await chain.blockhash(), signers, ixs)), "ok");
await send([deployer], [[relayerKey, 3], [user, 1], [loadKey(join(keys, "localnet-filler.json")), 1]].map(([k, n]) => SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: (k as Keypair).publicKey, lamports: (n as number) * 1e9 })));
service("indexer");
service("filler");
let relayer = service("relayer");
const RELAY = "http://127.0.0.1:8750", FEED = "http://127.0.0.1:8751", up = async () => { while (!(await fetch(RELAY + "/health").then((r) => r.ok, () => false))) await sleep(200); };
await up();
const last = async () => view((await chain.accounts([pool.tree]))[0]!.data).getBigUint64(48, true);
const a = await Account.open({ key: AccountKey.generate(), pool, store: new MemoryStore(), depositFeeBps: file.depositFeeBps, ports: { feed: new HttpFeed(FEED), relay: new HttpRelay(RELAY), chain, quotes: new HttpQuotes(FEED), prover: wasmProver(await loadWasm(), file.params) } }, true);
const main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) }, op = (id: string) => a.operations.find((o) => o.id === id) as SpendOp;
const until = async (id: string, done: () => boolean) => { while (!done()) { await a.tick(main).catch(() => {}); await sleep(500); } return op(id); };
const dep = await a.deposit(SOL, 300_000_000n, main.address);
await until(dep, () => isFinal(op(dep)));
const id = await a.issue(SOL, 100_000_000n, 72_000), o = await until(id, () => op(id)?.state === "sent"), seq = o.statement!.rootSeq;
say("request accepted, due in", ((o.notBefore - unix()) / 3600).toFixed(1), "h, root", String(seq));
relayer.kill("SIGKILL");
await sleep(500);
relayer = service("relayer");
await up();
/** Foreign deposits: each one is one pool operation. */
async function push(from: bigint, age: number) {
  for (;;) {
    const left = age - Number((await last()) - from);
    if (left <= 0) return;
    const bh = await chain.blockhash();
    await Promise.all(Array.from({ length: Math.min(25, left) }, async () => {
      const partial = Array.from({ length: 8 }, () => Math.floor(Math.random() * P)), ct = crypto.getRandomValues(new Uint8Array(72));
      return deliver(chain, legacyTx(bh, [deployer], [depositIx(pool, { from: deployer.publicKey, asset: SOL, amount: 1_000_000n, fee: 2_000n, partial, ct })], 450_000));
    }));
  }
}
const age = async () => Number((await last()) - seq), state = async () => (await (await fetch(RELAY + "/v1/status", { method: "POST", body: JSON.stringify({ nf1: o.nf1 ?? null }) })).text(), (await a.tick(main), op(id).state));
await push(seq, 400);
await sleep(45_000);
say("operations after the root:", await age(), "the relayer waits, request:", await state());
assert.equal(op(id).state, "sent");
assert.equal(await chain.balance(op(id).to!), 0n);
await push(seq, 416);
say("operations after the root:", await age(), "left", 512 - (await age()));
await until(id, () => isFinal(op(id)));
assert.equal(op(id).state, "done");
assert.equal(await chain.balance(op(id).to!), 100_000_000n);
say("sent", ((o.notBefore - unix()) / 3600).toFixed(1), "h before the due time, money on the wallet:", op(id).signature);

const mint = pool.mints[0]!, ata = getAssociatedTokenAddressSync(mint, user.publicKey);
await send([deployer], [createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, ata, user.publicKey, mint), createMintToInstruction(mint, ata, deployer.publicKey, 2_010_000n)]);
const zec = await a.deposit(ZEC, 2_000_000n, main.address);
await until(zec, () => isFinal(op(zec)));
const order = await a.issue(ZEC, 500_000n, 36_000), first = await until(order, () => op(order)?.state === "sent"), old = first.statement!.rootSeq, whole = a.balance(ZEC).total;
say("ZEC order accepted, due in 10 h, root", String(old));
for (let n = 416; n <= 512; n += 32) await push(old, n);
say("operations after the order root:", Number((await last()) - old));
// The account saw the rejection: the request waits again, the reason is recorded, the notes are intact.
for (let i = 0; op(order).error !== "stale root"; i++) {
  assert.ok(i < 400, "the relayer did not reject it");
  await a.tick(main).catch(() => {});
  if (op(order).state === "sent" && op(order).statement!.rootSeq > old) break;
  await sleep(300);
}
assert.equal(a.balance(ZEC).total, whole, "ZEC in the account has not changed");
assert.equal(await chain.balance(op(order).to!), 0n);
await until(order, () => op(order).state === "sent" && op(order).statement!.rootSeq > old);
say("the relayer rejected it because of the old root, ZEC is in place:", String(whole), "| new proof accepted, root", String(op(order).statement!.rootSeq));
await a.hurry(order);
await until(order, () => isFinal(op(order)));
assert.equal(op(order).state, "done");
assert.equal(await chain.balance(op(order).to!), 500_000n * BigInt(file.testRate!));
say("order filled, on the new wallet", String(await chain.balance(op(order).to!)), "lamports", op(order).signature);
process.exit(0);
