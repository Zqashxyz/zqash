// Creates a pool and a test token instead of ZEC. Takes pool settings from scripts/<cluster>.json, writes the result to pool.json.
//   node scripts/provision.ts <rpc> <devnet|localnet|mainnet> <program> <creator key> <pool.json output> [pool number] [existing mint: mainnet fork, filling through Jupiter]
// mainnet: settings from scripts/mainnet-pool.json, the real ZEC only, needs ZQASH_MAINNET=yes. The creator is the admin and receives deposit fees.
// ZQASH_SETTINGS_FILE: other settings, for a rehearsal. ZQASH_FEE_SIGNER: address that may approve a lower fee (default: the creator).
// ZQASH_PARAMS=3: a pool with the 110+ bit set, the program must be built with set3 or mainnet.
import { existsSync, readFileSync } from "node:fs";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createInitializeMintInstruction } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { SOL, ZEC, concat, u64le, vaultAddress } from "../../packages/account/src/index.ts";
import { Rpc, RpcChain, poolConfig, type PoolFile } from "../client/index.ts";
import { writeAtomic } from "../src/config.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { ZEC_MINT } from "../../packages/swap/src/index.ts";

const [url, cluster, program, keyPath, out, number = "0", ready] = process.argv.slice(2);
if (!out || (cluster !== "devnet" && cluster !== "localnet" && cluster !== "mainnet")) throw new Error("see the top of the file");
if (cluster === "mainnet" && (process.env.ZQASH_MAINNET !== "yes" || ready !== ZEC_MINT.toBase58())) throw new Error("mainnet: ZQASH_MAINNET=yes and the real ZEC mint are required");
if (existsSync(out)) throw new Error(out + " already exists: the pool is created");
const params = Number(process.env.ZQASH_PARAMS || 0);
const set = JSON.parse(readFileSync(process.env.ZQASH_SETTINGS_FILE ?? new URL(cluster === "mainnet" ? "./mainnet-pool.json" : "./test-pool.json", import.meta.url), "utf8")) as { capSol: string; capZec: string; minDepositSol: string; minDepositZec: string; depositFeeBps: number; params: number; testRate?: number };
const chain = new RpcChain(new Rpc([url!])), me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath!, "utf8"))));
const id = new PublicKey(program!), u16 = (n: number) => Uint8Array.of(n & 255, n >> 8), pid = u16(Number(number));
const pool = PublicKey.findProgramAddressSync([Buffer.from("pool"), me.publicKey.toBytes(), pid], id)[0], tree = Keypair.generate(), mint = Keypair.generate(), zec = ready ? new PublicKey(ready) : mint.publicKey;
const genesis = await chain.rpc.call<string>("getGenesisHash");
if (cluster === "devnet" && genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("this is not devnet");
if (cluster === "mainnet" && genesis !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("this is not mainnet");
const micro = Number(process.env.ZQASH_PRIORITY || 0), feeSigner = process.env.ZQASH_FEE_SIGNER ? new PublicKey(process.env.ZQASH_FEE_SIGNER) : me.publicKey;
const file: PoolFile = { cluster, genesis, program: program!, pool: pool.toBase58(), tree: tree.publicKey.toBase58(), mints: [zec.toBase58()], depositFeeBps: set.depositFeeBps, params: params || set.params, ...(!ready && set.testRate && { testRate: set.testRate }) };
const c = poolConfig(file), k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const run = async (name: string, signers: Keypair[], ixs: TransactionInstruction[]) => {
  const t = legacyTx(await chain.blockhash(), signers, ixs, 400_000, micro), s = await deliver(chain, t);
  console.log(name, s, t.signature);
  if (s !== "ok") throw new Error(name);
};
const size = 832 + 512 * 32, sys = k(SystemProgram.programId), key = me.publicKey;
const poolIxs = [
  SystemProgram.createAccount({ fromPubkey: key, newAccountPubkey: tree.publicKey, lamports: await chain.rent(size), space: size, programId: id }),
  new TransactionInstruction({
    programId: id, keys: [k(pool, true), k(tree.publicKey, true), k(vaultAddress(c, SOL), true), k(key, true, true), sys],
    data: Buffer.from(concat(Uint8Array.of(0), pid, base58.decode(genesis), u64le(BigInt(set.capSol)), u64le(BigInt(set.minDepositSol)), u16(set.depositFeeBps), feeSigner.toBytes(), key.toBytes())),
  }),
];
const zecIxs = [
  ...(ready ? [] : [
    SystemProgram.createAccount({ fromPubkey: key, newAccountPubkey: mint.publicKey, lamports: await chain.rent(82), space: 82, programId: TOKEN_PROGRAM_ID }),
    createInitializeMintInstruction(mint.publicKey, 8, key, null),
  ]),
  new TransactionInstruction({
    programId: id, keys: [k(pool, true), k(vaultAddress(c, ZEC), true), k(zec), k(key, true, true), sys, k(TOKEN_PROGRAM_ID)],
    data: Buffer.from(concat(Uint8Array.of(1), u64le(BigInt(set.capZec)), u64le(BigInt(set.minDepositZec)))),
  }),
];
// With an existing mint everything fits into one transaction: there is no half-made pool.
if (ready) await run("pool and ZEC", [me, tree], [...poolIxs, ...zecIxs]);
else {
  await run("pool", [me, tree], poolIxs);
  await run("test ZEC", [me, mint], zecIxs);
}
writeAtomic(out, JSON.stringify(file, null, 2) + "\n");
console.log(JSON.stringify(file, null, 2));
