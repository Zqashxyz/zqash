// Creates a pool and a test token instead of ZEC. Takes pool settings from scripts/<cluster>.json, writes the result to pool.json.
//   node scripts/provision.ts <rpc> <devnet|localnet> <program> <creator key> <pool.json output> [pool number] [existing mint: mainnet fork, filling through Jupiter]
// ZQASH_PARAMS=3: a pool with the 110+ bit set, the program must be built with set3 or mainnet.
import { existsSync, readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createInitializeMintInstruction } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { SOL, ZEC, concat, u64le, vaultAddress } from "../../packages/account/src/index.ts";
import { Rpc, RpcChain, poolConfig, type PoolFile } from "../client/index.ts";
import { writeAtomic } from "../src/config.ts";
import { deliver, legacyTx } from "../src/tx.ts";

const [url, cluster, program, keyPath, out, number = "0", ready] = process.argv.slice(2);
if (!out || (cluster !== "devnet" && cluster !== "localnet")) throw new Error("devnet and localnet only; see the top of the file");
if (existsSync(out)) throw new Error(out + " already exists: the pool is created");
const params = Number(process.env.ZQASH_PARAMS || 0);
const set = JSON.parse(readFileSync(new URL("./test-pool.json", import.meta.url), "utf8")) as { capSol: string; capZec: string; minDepositSol: string; minDepositZec: string; depositFeeBps: number; params: number; testRate: number };
const chain = new RpcChain(new Rpc([url!])), me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath!, "utf8"))));
const id = new PublicKey(program!), u16 = (n: number) => Uint8Array.of(n & 255, n >> 8), pid = u16(Number(number));
const pool = PublicKey.findProgramAddressSync([Buffer.from("pool"), me.publicKey.toBytes(), pid], id)[0], tree = Keypair.generate(), mint = Keypair.generate(), zec = ready ? new PublicKey(ready) : mint.publicKey;
const genesis = await chain.rpc.call<string>("getGenesisHash");
if (cluster === "devnet" && genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("this is not devnet");
const file: PoolFile = { cluster, genesis, program: program!, pool: pool.toBase58(), tree: tree.publicKey.toBase58(), mints: [zec.toBase58()], depositFeeBps: set.depositFeeBps, params: params || set.params, ...(!ready && { testRate: set.testRate }) };
const c = poolConfig(file), k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const run = async (name: string, signers: Keypair[], ixs: TransactionInstruction[]) => {
  const t = legacyTx(await chain.blockhash(), signers, ixs), s = await deliver(chain, t);
  console.log(name, s, t.signature);
  if (s !== "ok") throw new Error(name);
};
const size = 832 + 512 * 32, sys = k(SystemProgram.programId), key = me.publicKey;
await run("pool", [me, tree], [
  SystemProgram.createAccount({ fromPubkey: key, newAccountPubkey: tree.publicKey, lamports: await chain.rent(size), space: size, programId: id }),
  new TransactionInstruction({
    programId: id, keys: [k(pool, true), k(tree.publicKey, true), k(vaultAddress(c, SOL), true), k(key, true, true), sys],
    data: Buffer.from(concat(Uint8Array.of(0), pid, base58.decode(genesis), u64le(BigInt(set.capSol)), u64le(BigInt(set.minDepositSol)), u16(set.depositFeeBps), key.toBytes(), key.toBytes())),
  }),
]);
await run(ready ? "ZEC" : "test ZEC", ready ? [me] : [me, mint], [
  ...(ready ? [] : [
    SystemProgram.createAccount({ fromPubkey: key, newAccountPubkey: mint.publicKey, lamports: await chain.rent(82), space: 82, programId: TOKEN_PROGRAM_ID }),
    createInitializeMintInstruction(mint.publicKey, 8, key, null),
  ]),
  new TransactionInstruction({
    programId: id, keys: [k(pool, true), k(vaultAddress(c, ZEC), true), k(zec), k(key, true, true), sys, k(TOKEN_PROGRAM_ID)],
    data: Buffer.from(concat(Uint8Array.of(1), u64le(BigInt(set.capZec)), u64le(BigInt(set.minDepositZec)))),
  }),
]);
writeAtomic(out, JSON.stringify(file, null, 2) + "\n");
console.log(JSON.stringify(file, null, 2));
