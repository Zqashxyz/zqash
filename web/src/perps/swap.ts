// SOL to USDC and back on a fresh wallet. From Jupiter we take one instruction and look where its money goes. Everything else in the transaction is ours.
import { AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createSyncNativeInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import type { RpcChain } from "../../../services/client/index.ts";
import { JUPITER_PROGRAM, trustedIx } from "../../../packages/swap/src/fill.ts";
import { jupiter, type JupiterQuote } from "../../../packages/swap/src/quote.ts";
import { USDC } from "./api.ts";

export interface Ready {
  raw: Uint8Array;
  signature: string;
  last: number;
}
const MINT = new PublicKey(USDC), SLIPPAGE = 50;
export type Net = Pick<RpcChain, "blockhash" | "accounts" | "priority">;
type JupIx = Parameters<typeof trustedIx>[0];
const token = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner);

async function finish(net: Net, k: Keypair, ixs: TransactionInstruction[], unitsMax: number, tables: string[] = []): Promise<Ready> {
  const [bh, price, found] = await Promise.all([net.blockhash(), net.priority(), tables.length ? net.accounts(tables) : []]);
  const alts = found.map((a, i) => { if (!a) throw new Error("HTTP a table is not there yet"); return new AddressLookupTableAccount({ key: new PublicKey(tables[i]!), state: AddressLookupTableAccount.deserialize(a.data) }); });
  const m = new TransactionMessage({ payerKey: k.publicKey, recentBlockhash: bh.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: unitsMax }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }), ...ixs] }).compileToV0Message(alts), tx = new VersionedTransaction(m);
  tx.sign([k]);
  return { raw: tx.serialize(), signature: base58.encode(tx.signatures[0]!), last: bh.lastValidBlockHeight };
}
/** least: we take no less than this, whatever Jupiter says about the price. */
export async function swapTx(net: Net, k: Keypair, o: { buy: "USDC" | "SOL"; amount: bigint; least: bigint; base?: string }): Promise<Ready> {
  const me = k.publicKey, wsol = token(NATIVE_MINT, me), usdc = token(MINT, me), opt = o.base ? { base: o.base } : {}, [from, to] = o.buy === "USDC" ? [NATIVE_MINT, MINT] : [MINT, NATIVE_MINT];
  const q = await jupiter<JupiterQuote & { inputMint: string; outputMint: string; inAmount: string }>(`/quote?${new URLSearchParams({ inputMint: from.toBase58(), outputMint: to.toBase58(), amount: String(o.amount), slippageBps: String(SLIPPAGE), maxAccounts: "36" })}`, opt), out = BigInt(q.outAmount);
  if ((out * BigInt(10_000 - SLIPPAGE)) / 10_000n < o.least || q.inAmount !== String(o.amount)) throw new Error("price moved");
  const j = await jupiter<{ computeUnitLimit?: number; swapInstruction: JupIx; addressLookupTableAddresses: string[] }>("/swap-instructions", opt, { quoteResponse: q, userPublicKey: me.toBase58(), wrapAndUnwrapSol: false });
  const run = trustedIx(j.swapInstruction, me), touched = new Set(run.keys.map((x) => x.pubkey.toBase58()));
  if (!run.programId.equals(JUPITER_PROGRAM) || !touched.has(wsol.toBase58()) || !touched.has(usdc.toBase58())) throw new Error("price moved");
  return finish(net, k, [
    createAssociatedTokenAccountIdempotentInstruction(me, wsol, me, NATIVE_MINT), createAssociatedTokenAccountIdempotentInstruction(me, usdc, me, MINT),
    ...(o.buy === "USDC" ? [SystemProgram.transfer({ fromPubkey: me, toPubkey: wsol, lamports: o.amount }), createSyncNativeInstruction(wsol)] : []),
    run, createCloseAccountInstruction(wsol, me, me),
  ], Math.min(1_400_000, (j.computeUnitLimit || 600_000) + 60_000), j.addressLookupTableAddresses);
}
export function depositTx(net: Net, k: Keypair, to: string, amount: bigint): Promise<Ready> {
  const me = k.publicKey, owner = new PublicKey(to), t = getAssociatedTokenAddressSync(MINT, owner, true);
  return finish(net, k, [createAssociatedTokenAccountIdempotentInstruction(me, t, owner, MINT), createTransferCheckedInstruction(token(MINT, me), MINT, t, me, amount, 6)], 80_000);
}
export const usdcAccount = (owner: string) => token(MINT, new PublicKey(owner)).toBase58();
