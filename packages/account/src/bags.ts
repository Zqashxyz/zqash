// Bags: any plain coin in the hidden account (SPEC.md, section 13). Instructions and the check of a coin.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { concat, digestBytes, u64le, view, type Digest } from "./bytes.ts";
import { SOL } from "./note.ts";
import type { RawAccount } from "./ports.ts";
import { vaultAddress, type PoolConfig } from "./solana.ts";
import type { Statement } from "./statement.ts";
import { FIRST_WIDE, type CoinInfo } from "./wide.ts";

export const coinProgram = (t22: boolean) => (t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID);
export const coinAccount = (c: CoinInfo, owner: PublicKey) => getAssociatedTokenAddressSync(new PublicKey(c.mint), owner, true, coinProgram(c.t22));
export const bagAddress = (c: PoolConfig, mint: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("bag"), c.pool.toBytes(), mint.toBytes()], c.programId)[0];
export const bagVault = (c: PoolConfig, bag: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("bag_vault"), bag.toBytes()], c.programId)[0];

/** The same rules as check_mint in the program. null: the pool does not take this coin. */
export function plainCoin(a: RawAccount | null | undefined, mint: PublicKey): CoinInfo | null {
  if (!a || mint.equals(NATIVE_MINT) || mint.equals(NATIVE_MINT_2022)) return null;
  const d = a.data, t22 = a.owner === TOKEN_2022_PROGRAM_ID.toBase58();
  if (!t22 && (a.owner !== TOKEN_PROGRAM_ID.toBase58() || d.length !== 82)) return null;
  if (d.length !== 82 && !(d.length > 166 && d[165] === 1)) return null;
  for (const [kind, , whole] of extensions(d)) if (!whole || kind < 18 || kind > 23) return null;
  const v = view(d);
  return v.getUint32(0, true) === 0 && d[45] === 1 && v.getUint32(46, true) === 0 ? { mint: mint.toBytes(), decimals: d[44]!, t22 } : null;
}
function* extensions(d: Uint8Array): Generator<[kind: number, body: Uint8Array, whole: boolean]> {
  for (let at = 166; d.length - at >= 4; ) {
    const kind = d[at]! | (d[at + 1]! << 8), len = d[at + 2]! | (d[at + 3]! << 8);
    if (!kind) return;
    yield [kind, d.subarray(at + 4, at + 4 + len), at + 4 + len <= d.length];
    at += 4 + len;
  }
}
/** Name and symbol a Token-2022 coin carries itself. Anyone can write anything there: it is a label, not a proof. */
export function coinLabel(d: Uint8Array): { name: string; symbol: string } | null {
  for (const [kind, b] of extensions(d)) {
    if (kind !== 19) continue;
    try {
      let at = 64;
      const text = () => {
        const n = view(b).getUint32(at, true), s = new TextDecoder().decode(b.subarray(at + 4, at + 4 + n));
        at += 4 + n;
        return cleanLabel(s);
      };
      return { name: text(), symbol: text() };
    } catch {
      return null;
    }
  }
  return null;
}
/** No control, direction and invisible characters, and not longer than a screen can show. */
export const cleanLabel = (s: string) => s.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 32);

export interface BagRules {
  open: boolean;
  /** flat fee for hiding a coin, lamports */
  fee: bigint;
}
export const bagRules = (pool: Uint8Array): BagRules => ({ open: (pool[248]! & 1) === 1 && pool[237] === 0, fee: BigInt(view(pool).getUint32(244, true)) });
/** null: the coin was not added to this pool yet. */
export function readBag(a: RawAccount | null | undefined, c: PoolConfig): { number: number; total: bigint } | null {
  if (!a || a.owner !== c.programId.toBase58() || a.data.length !== 96) return null;
  return { number: view(a.data).getUint32(80, true), total: view(a.data).getBigUint64(72, true) };
}
/** The record of a coin and its vault: paid once by whoever hides this coin before everybody else. */
export const BAG_SPACE = [96, 165] as const;
export const HIDE_UNITS = 400_000;

const k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const ix = (c: PoolConfig, keys: ReturnType<typeof k>[], data: Uint8Array) => new TransactionInstruction({ programId: c.programId, keys, data: Buffer.from(data) });
/** No. 15: only the pool admin. */
export const configureBagsIx = (c: PoolConfig, admin: PublicKey, open: boolean, fee: number, orders = false) =>
  ix(c, [k(c.pool, true), k(admin, false, true)], Uint8Array.of(15, Number(open) | (Number(orders) << 1), fee & 255, (fee >> 8) & 255, (fee >> 16) & 255, fee >>> 24));
/** No. 16: anyone. */
export function addBagIx(c: PoolConfig, coin: CoinInfo, payer: PublicKey) {
  const mint = new PublicKey(coin.mint), bag = bagAddress(c, mint);
  return ix(c, [k(c.pool, true), k(bag, true), k(bagVault(c, bag), true), k(mint), k(payer, true, true), k(SystemProgram.programId), k(coinProgram(coin.t22))], Uint8Array.of(16, coin.decimals));
}
/** No. 17. The whole amount goes into the note, the fee is separate and in SOL. */
export function hideIx(c: PoolConfig, a: { from: PublicKey; source: PublicKey; coin: CoinInfo; amount: bigint; partial: Digest; ct: Uint8Array }) {
  const mint = new PublicKey(a.coin.mint), bag = bagAddress(c, mint);
  return ix(c, [
    k(c.pool, true), k(c.tree, true), k(a.from, true, true), k(bag, true), k(bagVault(c, bag), true), k(a.source, true), k(mint), k(vaultAddress(c, SOL), true), k(SystemProgram.programId), k(coinProgram(a.coin.t22)),
  ], concat(Uint8Array.of(17), u64le(a.amount), digestBytes(a.partial), a.ct));
}
/** No. 18: taking a coin out, without a fee in the coin. */
export function takeIx(c: PoolConfig, a: { relayer: PublicKey; buffer: PublicKey; mint: PublicKey; t22: boolean; nullifiers: [[PublicKey, number], [PublicKey, number]]; s: Statement }) {
  const { s, nullifiers: [n1, n2] } = a, bag = bagAddress(c, a.mint), number = new Uint8Array(4);
  if (s.asset < FIRST_WIDE || s.fee) throw new Error("not a coin statement");
  view(number).setUint32(0, s.asset, true);
  return ix(c, [
    k(c.pool, true), k(c.tree, true), k(a.buffer, true), k(a.relayer, true, true), k(n1[0], true), k(n2[0], true), k(SystemProgram.programId), k(bag, true), k(bagVault(c, bag), true), k(a.mint), k(coinProgram(a.t22)), k(new PublicKey(s.recipient), true),
  ], concat(Uint8Array.of(18, s.params, s.action), number, Uint8Array.of(n1[1], n2[1]), u64le(s.amount), u64le(s.fee), u64le(s.rootSeq), ...[s.nf1, s.nf2, s.cm1, s.cm2].map(digestBytes), s.ct1, s.ct2));
}
