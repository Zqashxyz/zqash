// Mints test ZEC on devnet or localnet (by pool.json).
//   node scripts/test-zec.ts <pool.json> <mint creator key> <how much ZEC> <address ...>
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Rpc, RpcChain, poolConfig, type PoolFile } from "../client/index.ts";
import { deliver, legacyTx } from "../src/tx.ts";

const [poolPath, keyPath, zec, ...to] = process.argv.slice(2), file = JSON.parse(readFileSync(poolPath!, "utf8")) as PoolFile;
if (file.cluster === "mainnet" || !to.length) throw new Error("devnet and localnet only; see the top of the file");
const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath!, "utf8")))), mint = poolConfig(file).mints[0]!, chain = new RpcChain(new Rpc([file.cluster === "devnet" ? "https://api.devnet.solana.com" : "http://127.0.0.1:8899"]));
for (const owner of to.map((x) => new PublicKey(x))) {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  const t = legacyTx(await chain.blockhash(), [me], [createAssociatedTokenAccountIdempotentInstruction(me.publicKey, ata, owner, mint), createMintToInstruction(mint, ata, me.publicKey, BigInt(Math.round(Number(zec) * 1e8)))]);
  console.log(owner.toBase58(), await deliver(chain, t), t.signature);
}
