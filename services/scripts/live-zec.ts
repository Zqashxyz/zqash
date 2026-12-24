// ZEC orders through the released services on devnet: a filled one, a swap inside the account and an expired one with a refund.
// Does not start or touch services: the filler on the server must make the refund itself.
//   node scripts/live-zec.ts <https://relay...> <pool.json> <user key with 0.05 SOL> <key that mints test ZEC>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, type Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Account, AccountKey, MemoryStore, SOL, ZEC, isFinal, type SpendOp } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const [base, poolPath, userPath, mintPath] = process.argv.slice(2), file = JSON.parse(readFileSync(poolPath!, "utf8")) as PoolFile, feed = base + "/feed", pool = poolConfig(file);
if (file.cluster !== "devnet") throw new Error("devnet only");
const load = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8")))), user = load(userPath!), minter = load(mintPath!), key = AccountKey.generate();
const chain = new RpcChain(new Rpc(["https://api.devnet.solana.com", ...(process.env.HELIUS_API_KEY ? [`https://devnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`] : [])]));
const quotes = new HttpQuotes(feed), ports = { feed: new HttpFeed(feed), relay: new HttpRelay(base!), chain, quotes, prover: wasmProver(await loadWasm(), file.params) };
const open = () => Account.open({ key, pool, store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
const a = await open(), main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) };
const say = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);
const op = (id: string) => a.operations.find((x) => x.id === id)!;
async function until(name: string, id: string, done = () => isFinal(op(id)), seconds = 400) {
  const t = Date.now();
  let was = "";
  for (;;) {
    await a.tick(main).catch(() => {});
    if (op(id).state !== was) {
      was = op(id).state;
      if (was === "ordered") say("  order open:", name, op(id).signature);
    }
    if (done()) return say(name + ":", op(id).state, op(id).signature), op(id) as SpendOp;
    if (Date.now() - t > seconds * 1000) throw new Error(`${name}: ${was} ${op(id).error}`);
    await sleep(1500);
  }
}
const mint = pool.mints[0]!, ata = getAssociatedTokenAddressSync(mint, user.publicKey);
const t = legacyTx(await chain.blockhash(), [minter], [createAssociatedTokenAccountIdempotentInstruction(minter.publicKey, ata, user.publicKey, mint), createMintToInstruction(mint, ata, minter.publicKey, 2_010_000n)]);
assert.equal(await deliver(chain, t), "ok");
await until("deposit 0.02 test ZEC", await a.deposit(ZEC, 2_000_000n, main.address));

// The minimum is a thousand times above the rate: it cannot be filled.
ports.quotes = { minOut: async (x: bigint) => x * 126_000n } as unknown as HttpQuotes;
const late = await a.convert(ZEC, 300_000n);
await until("unfillable order", late, () => op(late).state === "ordered");
ports.quotes = quotes;

const issue = await until("wallet issue from 0.005 ZEC", await a.issue(ZEC, 500_000n)), w = a.wallets.find((x) => x.index === issue.walletIndex)!;
assert.equal(issue.state, "done");
assert.equal(await chain.balance(w.address), 500_000n * BigInt(file.testRate!));
say("  on the new wallet", w.address, String(await chain.balance(w.address)), "lamports");
const conv = await until("swap of 0.003 ZEC into hidden SOL", await a.convert(ZEC, 300_000n));
assert.equal(conv.state, "done");
assert.equal(a.balance(SOL).total, 300_000n * BigInt(file.testRate!));

const before = a.balance(ZEC).total, order = op(late) as SpendOp;
say("waiting for the deadline of the unfillable order:", new Date(Number(order.plan!.order!.terms.deadline) * 1000).toISOString().slice(11, 19));
const back = await until("the service itself refunded the expired order", late, undefined, 1300);
assert.equal(back.state, "refunded");
assert.equal(a.balance(ZEC).total - before, 300_000n);
const b = await open();
await b.tick();
assert.deepEqual([b.balance(SOL), b.balance(ZEC), b.history], [a.balance(SOL), a.balance(ZEC), a.history]);
say("account restored with the key alone: SOL", String(b.balance(SOL).total), "ZEC", String(b.balance(ZEC).total));
await until("return from the wallet", await a.sendBack(w.index));
for (const asset of [ZEC, SOL]) while ((await a.maxSpend(asset)) > 1_000_000n || (asset === ZEC && (await a.maxSpend(asset)) > 0n)) await until("withdrawal " + (asset === ZEC ? "ZEC" : "SOL"), await a.withdraw(asset, await a.maxSpend(asset), main.address));
say("done, SOL in the account", String(a.balance(SOL).total), "ZEC", String(a.balance(ZEC).total));
process.exit(0);
