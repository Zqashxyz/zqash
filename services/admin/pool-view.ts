// Pool state from the blockchain (SPEC.md, section 7).
import { PublicKey } from "@solana/web3.js";
import { SOL, vaultAddress, view, type PoolConfig } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";

export interface AssetView {
  asset: number;
  mint: string;
  decimals: number;
  total: bigint;
  cap: bigint;
  minDeposit: bigint;
  fees: bigint;
}
export interface PoolView {
  admin: string;
  feeSigner: string;
  treasury: string;
  feeBps: number;
  paused: boolean;
  /** coins that anyone can add: the switch, the flat fee in lamports, how many there are */
  bags: { open: boolean; fee: number; count: number; orders: boolean };
  assets: AssetView[];
}
export function readPool(d: Uint8Array): PoolView {
  if (new TextDecoder().decode(d.subarray(0, 8)) !== "ZQPOOL01") throw new Error("this is not a pool");
  const v = view(d), key = (at: number) => new PublicKey(d.subarray(at, at + 32)).toBase58();
  return {
    admin: key(40), feeSigner: key(104), treasury: key(136), feeBps: v.getUint16(234, true), paused: d[237] === 1, bags: { open: (d[248]! & 1) === 1, orders: (d[248]! & 2) === 2, fee: v.getUint32(244, true), count: v.getUint32(240, true) },
    assets: Array.from({ length: d[238]! }, (_, i) => {
      const at = 256 + i * 96, u = (n: number) => v.getBigUint64(at + n, true);
      return { asset: i + 1, mint: key(at), total: u(32), cap: u(40), minDeposit: u(48), fees: u(56), decimals: d[at + 65]! };
    }),
  };
}
export interface PoolHealth extends PoolView {
  /** how much the vaults really hold, by asset */
  vaults: bigint[];
  leaves: number;
  rootSeq: bigint;
}
export async function poolHealth(chain: RpcChain, c: PoolConfig): Promise<PoolHealth> {
  const [p, t] = await chain.accounts([c.pool, c.tree]);
  if (!p || !t) throw new Error("the pool is not on the network");
  const pool = readPool(p.data), floor = BigInt(await chain.rent(0));
  const v = await chain.accounts(pool.assets.map((a) => vaultAddress(c, a.asset)));
  return { ...pool, vaults: pool.assets.map((a, i) => (!v[i] ? 0n : a.asset === SOL ? v[i]!.lamports - floor : view(v[i]!.data).getBigUint64(64, true))), leaves: Number(view(t.data).getBigUint64(40, true)), rootSeq: view(t.data).getBigUint64(48, true) };
}
/** One answer for everyone for a few seconds. If the network is silent we return the previous one, but not older than a minute. */
export function cached<T>(ms: number, load: () => Promise<T>, staleMs = 60_000): (() => Promise<T>) & { forget(): void } {
  let at = 0, value: T | undefined, going: Promise<T> | null = null;
  const get = () => {
    if (value !== undefined && Date.now() - at < ms) return Promise.resolve(value);
    return (going ??= load()
      .then((v) => ((at = Date.now()), (value = v)))
      .catch((e) => {
        if (value !== undefined && Date.now() - at < staleMs) return value;
        throw e;
      })
      .finally(() => (going = null)));
  };
  return Object.assign(get, { forget: () => void (at = 0) });
}
