// Settings that live in the program itself: fee, pause, limits. Only the pool admin wallet changes them.
// The key of this wallet is not on the server: we build the transaction here, the admin signs it in the browser.
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { SOL, concat, configureBagsIx, u64le, vaultAddress, type PoolConfig } from "../../packages/account/src/index.ts";
import type { PoolView } from "./pool-view.ts";
import { SettingsError } from "./settings.ts";

export type PoolChange =
  | { kind: "configure"; paused: boolean; feeBps: number; feeSigner: string }
  | { kind: "limits"; asset: number; cap: string; minDeposit: string }
  | { kind: "bags"; open: boolean; fee: number; orders?: boolean }
  | { kind: "collect"; asset: number };
const need = (ok: unknown, why: string) => {
  if (!ok) throw new SettingsError(why);
};
const amount = (x: unknown) => {
  need(typeof x === "string" && /^\d{1,19}$/.test(x) && BigInt(x) < 1n << 63n, "amount");
  return BigInt(x as string);
};
export function poolChangeTx(c: PoolConfig, p: PoolView, x: PoolChange, bh: { blockhash: string; lastValidBlockHeight: number }): { tx: Transaction; text: string } {
  const admin = new PublicKey(p.admin), k = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const ix = (keys: ReturnType<typeof k>[], data: Uint8Array) => new TransactionInstruction({ programId: c.programId, keys, data: Buffer.from(data) });
  const t = new Transaction({ feePayer: admin, ...bh });
  if (x.kind === "configure") {
    need(typeof x.paused === "boolean" && Number.isInteger(x.feeBps) && x.feeBps >= 0 && x.feeBps <= 100, "fee: 0 to 100 bps");
    t.add(ix([k(c.pool, true), k(admin, false, true)], concat(Uint8Array.of(2, Number(x.paused), x.feeBps & 255, x.feeBps >> 8), new PublicKey(x.feeSigner).toBytes(), new PublicKey(p.treasury).toBytes())));
    return { tx: t, text: `Deposits ${x.paused ? "paused" : "open"}, deposit fee ${x.feeBps / 100}%` };
  }
  if (x.kind === "bags") {
    need(typeof x.open === "boolean" && Number.isInteger(x.fee) && x.fee >= 0 && x.fee <= 10_000_000, "fee: 0 to 0.01 SOL");
    // Anyone can fill the tree for free otherwise.
    need(!x.open || x.fee >= 100_000, "fee: at least 0.0001 SOL while coins are taken in");
    need(x.orders === undefined || typeof x.orders === "boolean", "orders");
    const orders = x.orders ?? p.bags.orders;
    t.add(configureBagsIx(c, admin, x.open, x.fee, orders));
    return { tx: t, text: `Coins ${x.open ? "are taken in" : "are not taken in"}, fee ${x.fee / 1e9} SOL${orders ? ", new orders are taken" : ""}` };
  }
  const a = p.assets.find((y) => y.asset === x.asset);
  need(a, "asset");
  const vault = vaultAddress(c, a!.asset);
  if (x.kind === "limits") {
    const [cap, min] = [amount(x.cap), amount(x.minDeposit)];
    need(min > 0n && min <= cap, "minimum deposit must be above 0 and below the pool limit");
    t.add(ix([k(c.pool, true), k(admin, false, true)], concat(Uint8Array.of(3, a!.asset), u64le(cap), u64le(min))));
    return { tx: t, text: `Asset ${a!.asset}: limit ${cap}, minimum ${min}` };
  }
  need(x.kind === "collect", "kind");
  need(a!.fees > 0n, "no fees to collect");
  const treasury = new PublicKey(p.treasury), mint = new PublicKey(a!.mint), to = a!.asset === SOL ? treasury : getAssociatedTokenAddressSync(mint, treasury, true);
  if (a!.asset !== SOL) t.add(createAssociatedTokenAccountIdempotentInstruction(admin, to, treasury, mint));
  t.add(ix([k(c.pool, true), k(vault, true), k(to, true), k(admin, false, true), k(a!.asset === SOL ? SystemProgram.programId : TOKEN_PROGRAM_ID)], Uint8Array.of(6, a!.asset)));
  return { tx: t, text: `Collect fees, asset ${a!.asset}: ${a!.fees}` };
}
