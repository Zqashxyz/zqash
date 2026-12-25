import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { Rpc, RpcChain, poolConfig, type PoolFile } from "../client/index.ts";
import { SOL, ZEC } from "../../packages/account/src/index.ts";

export const env = (k: string, d?: string) => {
  const v = process.env[k] || d;
  if (v === undefined) throw new Error("not set " + k);
  return v;
};
export const dataDir = () => env("ZQASH_DATA");
export const feedDir = () => env("ZQASH_FEED_DIR", join(dataDir(), "feed"));

/** Shared by the relayer and the filler, nobody else. */
export const ordersPath = () => env("ZQASH_ORDERS", join(dataDir(), "orders.sqlite"));

export function loadPool() {
  const file = JSON.parse(readFileSync(env("ZQASH_POOL"), "utf8")) as PoolFile;
  return { file, pool: poolConfig(file) };
}
/** Public nodes in order, Helius last. */
export function loadChain(cluster: PoolFile["cluster"]): RpcChain {
  const urls = env("ZQASH_RPC", cluster === "devnet" ? "https://api.devnet.solana.com" : cluster === "localnet" ? "http://127.0.0.1:8899" : undefined).split(",");
  const key = process.env.HELIUS_API_KEY;
  if (key && cluster === "devnet") urls.push(`https://devnet.helius-rpc.com/?api-key=${key}`);
  return new RpcChain(new Rpc(urls, { paceMs: cluster === "localnet" ? 0 : 120 }));
}
/** Relayer fee in the smallest units of the asset, the same for everyone. In ZEC it also covers the rent of the recipient token account. */
export const fees = (): Record<number, bigint> => ({ [SOL]: BigInt(env("ZQASH_FEE_SOL")), [ZEC]: BigInt(env("ZQASH_FEE_ZEC")) });

/** A project key. No file: we create it in place with permissions 600, it never leaves. */
export function loadKey(path: string): Keypair {
  if (!existsSync(path)) writeAtomic(path, JSON.stringify([...Keypair.generate().secretKey]), 0o600);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}
/** Either the old file as a whole or the new one as a whole, even if the power is lost. */
export function writeAtomic(path: string, data: string | Uint8Array, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`, f = openSync(tmp, "w", mode);
  try {
    const b = typeof data === "string" ? Buffer.from(data) : data;
    for (let at = 0; at < b.length; ) at += writeSync(f, b, at);
    fsyncSync(f);
  } finally {
    closeSync(f);
  }
  chmodSync(tmp, mode);
  renameSync(tmp, path);
  const d = openSync(dirname(path), "r");
  fsyncSync(d);
  closeSync(d);
}
