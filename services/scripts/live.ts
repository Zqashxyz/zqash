// The user path through the released services on devnet. Does not start services: they can be killed on the server meanwhile.
//   node scripts/live.ts <https://relay...> <pool.json> <user key with 0.35 SOL>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, SystemProgram, type Transaction } from "@solana/web3.js";
import { Account, AccountKey, MemoryStore, SOL, exportKeyFile, importKeyFile, isFinal } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

const [base, poolPath, userPath] = process.argv.slice(2), file = JSON.parse(readFileSync(poolPath!, "utf8")), feed = base + "/feed";
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath!, "utf8")))), key = AccountKey.generate();
const chain = new RpcChain(new Rpc(["https://api.devnet.solana.com", ...(process.env.HELIUS_API_KEY ? [`https://devnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`] : [])]));
const ports = { feed: new HttpFeed(feed), relay: new HttpRelay(base!), chain, quotes: new HttpQuotes(feed), prover: wasmProver(await loadWasm(), file.params) };
const open = (k: AccountKey) => Account.open({ key: k, pool: poolConfig(file), store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
const a = await open(key), main = { address: user.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(user), t) };
const now = () => new Date().toISOString().slice(11, 19);
async function finish(name: string, id: string) {
  const t = Date.now();
  let was = "", error = "";
  for (;;) {
    await a.tick(main).catch((e) => e.message !== error && console.log(now(), "  no connection, retrying:", (error = e.message)));
    const o = a.operations.find((x) => x.id === id)!;
    if (o.state !== was) console.log(now(), "  ", name, (was = o.state));
    if (isFinal(o)) return console.log(now(), name, "in", Math.round((Date.now() - t) / 1000), "s", o.signature), o;
    if (Date.now() - t > 400_000) throw new Error(name + ": " + o.error);
    await sleep(1000);
  }
}
await finish("deposit 0.3", await a.deposit(SOL, 300_000_000n, main.address));
await finish("issue 0.1", await a.issue(SOL, 100_000_000n));
const w = a.wallets[0]!, k = Keypair.fromSecretKey(a.walletKey(w.index).secretKey), other = Keypair.generate().publicKey;
assert.equal(await chain.balance(w.address), 100_000_000n);
const t = legacyTx(await chain.blockhash(), [k], [SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: other, lamports: 10_000_000 })]);
assert.equal(await deliver(chain, t), "ok");
console.log(now(), "transfer from", w.address, t.signature);
await finish("refund", await a.sendBack(w.index));
const b = await open(importKeyFile(exportKeyFile(key)));
await b.tick();
assert.deepEqual([b.balance(SOL), b.wallets], [a.balance(SOL), a.wallets]);
while ((await a.maxSpend(SOL)) > 1_000_000n) await finish("withdrawal", await a.withdraw(SOL, await a.maxSpend(SOL), main.address));
console.log(now(), "done, left in the account", a.balance(SOL).total);
process.exit(0);
