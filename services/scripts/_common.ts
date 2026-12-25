// Shared by the scripts that move real money: keys, sending, accounts without a stored state.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, type Transaction, type TransactionInstruction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { Account, MemoryStore, importKeyFile, isFinal, utf8, view, type MainWallet, type Op, type Ports, type Store } from "../../packages/account/src/index.ts";
import { HttpFeed, HttpQuotes, HttpRelay, Rpc, RpcChain, poolConfig, wasmProver, type PoolFile } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { deliver, legacyTx } from "../src/tx.ts";
import { loadWasm } from "../src/wasm.ts";

export const say = (...x: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...x);
export const sol = (x: bigint | number) => (Number(x) / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "") + " SOL";
/** Only an existing key: a script with real money never creates one silently. */
export function readKey(path: string): Keypair {
  if (!existsSync(path)) throw new Error("no key: " + path);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}
export const readPoolFile = (path: string) => JSON.parse(readFileSync(path, "utf8")) as PoolFile;
export async function connect(url: string, file: PoolFile): Promise<RpcChain> {
  const chain = new RpcChain(new Rpc(url.split(","), { paceMs: file.cluster === "localnet" ? 0 : 150 }), { priority: PRIORITY });
  if ((await chain.rpc.call<string>("getGenesisHash")) !== file.genesis) throw new Error("the node is from another network than pool.json");
  return chain;
}
/** micro-lamports per CU for our own transactions */
export const PRIORITY = Number(process.env.ZQASH_PRIORITY || 20_000);
export async function send(chain: RpcChain, name: string, signers: Keypair[], ixs: TransactionInstruction[], units = 100_000): Promise<string> {
  const t = legacyTx(await chain.blockhash(), signers, ixs, units, PRIORITY), s = await deliver(chain, t);
  say(name, s, t.signature);
  if (s !== "ok") throw new Error(name + ": " + s);
  return t.signature;
}
export const wallet = (k: Keypair): MainWallet => ({ address: k.publicKey.toBase58(), sign: async (t: Transaction) => (t.partialSign(k), t) });
export async function openAccount(keyPath: string, file: PoolFile, chain: RpcChain, relayUrl: string, o: { store?: Store; ports?: Partial<Ports> } = {}) {
  const feed = relayUrl + "/feed", ports: Ports = { feed: new HttpFeed(process.env.ZQASH_FEED_URL ?? feed), relay: new HttpRelay(relayUrl), chain, quotes: new HttpQuotes(process.env.ZQASH_FEED_URL ?? feed), prover: wasmProver(await loadWasm(), file.params), ...o.ports };
  const a = await Account.open({ key: importKeyFile(readFileSync(keyPath, "utf8")), pool: poolConfig(file), store: o.store ?? new MemoryStore(), ports, depositFeeBps: file.depositFeeBps }, true);
  await a.tick();
  return a;
}
export async function finish(a: Account, name: string, id: string, main: MainWallet | null = null, seconds = 600): Promise<Op> {
  const from = Date.now();
  for (let was = ""; ; await sleep(1000)) {
    await a.tick(main).catch((e) => say("  retrying:", e.message));
    const o = a.operations.find((x) => x.id === id)!, q = "queue" in o && o.queue ? ` (${o.queue.ahead} ahead, about ${o.queue.wait} s)` : "";
    if (o.state + q !== was) say(`  ${name}: ${(was = o.state + q)}`);
    if (isFinal(o)) return say(`${name}: ${o.state} in ${Math.round((Date.now() - from) / 1000)} s`, o.signature ?? ""), o;
    if (o.failures >= 3 || Date.now() - from > seconds * 1000) throw new Error(`${name}: ${o.state} ${o.error}`);
  }
}
const accountsOf = (chain: RpcChain, file: PoolFile, filters: object[]) => chain.rpc.call<{ pubkey: string }[]>("getProgramAccounts", [file.program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters }]);
/** Proof buffers: of one wallet or all of them. */
export const buffersOf = (chain: RpcChain, file: PoolFile, owner?: PublicKey) => accountsOf(chain, file, [{ memcmp: { offset: 0, bytes: base58.encode(utf8("ZQPROOF1")) } }, ...(owner ? [{ memcmp: { offset: 8, bytes: owner.toBase58() } }] : [])]);
export const openOrders = (chain: RpcChain, file: PoolFile) => accountsOf(chain, file, [{ dataSize: 224 }, { memcmp: { offset: 0, bytes: base58.encode(utf8("ZQORDER1")) } }]);
export const tokenAmount = (d: Uint8Array) => view(d).getBigUint64(64, true);
/** Service keys in one folder: <net>-relayer.json and so on. */
export function serviceKeys(dir: string, net: string) {
  const own = [0, 1, 2].map((i) => join(dir, `${net}-background/main-${i}.json`)).filter(existsSync);
  return { deployer: readKey(join(dir, `${net}-deployer.json`)), relayer: readKey(join(dir, `${net}-relayer.json`)), filler: readKey(join(dir, `${net}-filler.json`)), background: own.map(readKey), backgroundAccount: join(dir, `${net}-background/account-key.json`) };
}
