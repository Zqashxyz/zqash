// Puts test SOL into an account by its key file (devnet). Back: test/rescue.ts.
//   node test/fund.ts <account key file> <wallet> <lamports>
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { Account, MemoryStore, SOL, importKeyFile, isFinal } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver } from "../../services/client/index.ts";
import { loadWasm } from "../../services/src/wasm.ts";

const [keyPath, walletPath, lamports] = process.argv.slice(2), file = JSON.parse(readFileSync(new URL("../../services/deploy/pool.devnet.json", import.meta.url), "utf8")), base = "https://relay.zqash.xyz";
const w = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath!, "utf8")))), chain = new RpcChain(new Rpc(["https://api.devnet.solana.com"]));
const ports = { feed: new HttpFeed(base + "/feed"), relay: new HttpRelay(base), chain, quotes: new HttpQuotes(base + "/feed"), prover: wasmProver(await loadWasm(), file.params) };
const a = await Account.open({ key: importKeyFile(readFileSync(keyPath!, "utf8")), pool: poolConfig(file), store: new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
const id = await a.deposit(SOL, BigInt(lamports!), w.publicKey.toBase58());
const main = { address: w.publicKey.toBase58(), sign: async (t: any) => (t.partialSign(w), t) };
while (!isFinal(a.operations.find((o) => o.id === id)!)) await a.tick(main), await new Promise((r) => setTimeout(r, 1000));
console.log("in the account", a.balance(SOL).total);
process.exit(0);
