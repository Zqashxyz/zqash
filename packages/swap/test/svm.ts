import { readFileSync } from "node:fs";
import { address, getTransactionDecoder } from "@solana/kit";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { AccountLayout, MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { encodeTerms, orderAddresses, type OrderProgram, type Terms } from "../src/index.ts";

export const PROGRAM: OrderProgram = { programId: new PublicKey(new Uint8Array(32).fill(7)), takeTag: 11, settleTag: 12, refundTag: 13 };
export const SO = new URL("../harness/target/deploy/zqash_order_harness.so", import.meta.url).pathname;
export const [VAULT_AUTH, VAULT_BUMP] = PublicKey.findProgramAddressSync([Buffer.from("vault")], PROGRAM.programId);

export const setAcc = (svm: LiteSVM, key: PublicKey, a: { lamports: bigint; data: Uint8Array; owner: PublicKey; executable?: boolean }) =>
  svm.setAccount({ address: address(key.toBase58()), lamports: a.lamports as never, data: a.data, programAddress: address(a.owner.toBase58()), executable: a.executable ?? false, space: BigInt(a.data.length) });
export const lamports = (svm: LiteSVM, k: PublicKey) => BigInt(svm.getBalance(address(k.toBase58())) ?? 0n);
export const data = (svm: LiteSVM, k: PublicKey): Uint8Array | null => {
  const a = svm.getAccount(address(k.toBase58()));
  return a.exists && a.lamports > 0n ? new Uint8Array(a.data) : null;
};
export const tokens = (svm: LiteSVM, k: PublicKey) => {
  const d = data(svm, k);
  return d ? AccountLayout.decode(d).amount : null;
};
export function setToken(svm: LiteSVM, key: PublicKey, mint: PublicKey, owner: PublicKey, amount: bigint) {
  const d = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({ mint, owner, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d);
  setAcc(svm, key, { lamports: 2_039_280n, data: d, owner: TOKEN_PROGRAM_ID });
}
export function setMint(svm: LiteSVM, key: PublicKey, authority: PublicKey) {
  const d = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: authority, supply: 0n, decimals: 8, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d);
  setAcc(svm, key, { lamports: 1_461_600n, data: d, owner: TOKEN_PROGRAM_ID });
}
export interface Res {
  ok: boolean;
  err: string;
  cu: bigint;
  logs: string[];
  ret: Uint8Array;
}
export function send(svm: LiteSVM, ixs: TransactionInstruction[] | VersionedTransaction, signers: Keypair[]): Res {
  svm.expireBlockhash();
  let raw: Uint8Array;
  if (Array.isArray(ixs)) {
    const t = new Transaction({ feePayer: signers[0]!.publicKey, recentBlockhash: svm.latestBlockhash() }).add(...ixs);
    t.sign(...signers);
    raw = t.serialize();
  } else {
    ixs.message.recentBlockhash = svm.latestBlockhash();
    ixs.sign(signers);
    raw = ixs.serialize();
  }
  const r = svm.sendTransaction(getTransactionDecoder().decode(raw));
  const bad = r instanceof FailedTransactionMetadata;
  const m = bad ? r.meta() : r;
  return { ok: !bad, err: bad ? r.toString() + m.logs().join("\n") : "", cu: m.computeUnitsConsumed(), logs: m.logs(), ret: new Uint8Array(m.returnData().data()) };
}
export function openIx(mint: PublicKey, vault: PublicKey, payer: PublicKey, nullifier: Uint8Array, t: Terms) {
  const o = orderAddresses(PROGRAM.programId, nullifier);
  const k = (pubkey: PublicKey, isWritable = true, isSigner = false) => ({ pubkey, isWritable, isSigner });
  return new TransactionInstruction({
    programId: PROGRAM.programId,
    keys: [k(payer, true, true), k(o.order), k(o.orderToken), k(vault), k(VAULT_AUTH), k(mint, false), k(TOKEN_PROGRAM_ID, false), k(SystemProgram.programId, false)],
    data: Buffer.concat([Buffer.from([10]), nullifier, Buffer.from([o.orderBump, o.tokenBump, VAULT_BUMP]), encodeTerms(t)]),
  });
}
export function newSvm() {
  const svm = new LiteSVM();
  svm.addProgram(address(PROGRAM.programId.toBase58()), readFileSync(SO));
  return svm;
}
