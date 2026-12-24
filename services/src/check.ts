// Everything that is checked before a single lamport is spent. A rejection here is free.
import { PublicKey } from "@solana/web3.js";
import { AccountLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { P, SOL, digestBytes, equal, mintOf, publicValues, readDigest, vaultAddress, view, type Digest, type PoolConfig, type Statement } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { nullifierAddress } from "./tx.ts";

/** The request cannot be fulfilled, and a retry will not help. */
export class Rejected extends Error {}
const need = (ok: unknown, why: string) => {
  if (!ok) throw new Rejected(why);
};

export interface Job {
  statement: Statement;
  proof: Uint8Array;
  owner?: string;
}
const bytes = (x: unknown, n: number): Uint8Array => {
  need(x instanceof Uint8Array && x.length === n, "format");
  return x as Uint8Array;
};
const int = (x: unknown, max: number): number => {
  need(Number.isInteger(x) && (x as number) >= 0 && (x as number) <= max, "format");
  return x as number;
};
const u64 = (x: unknown): bigint => {
  need(typeof x === "bigint" && x >= 0n && x < 1n << 64n, "format");
  return x as bigint;
};
const digest = (x: unknown): Digest => {
  need(Array.isArray(x) && x.length === 8, "format");
  return (x as unknown[]).map((v) => int(v, P - 1));
};
const only = (x: any, keys: string[]) => need(x && typeof x === "object" && !(x instanceof Uint8Array) && Object.keys(x).every((k) => keys.includes(k)), "format");

/** Rebuilds the request from checked fields. An extra field is a rejection: nothing but the needed goes into the database. */
export function parseJob(x: any): Job & { notBefore: number } {
  only(x, ["statement", "proof", "notBefore", "owner"]);
  const s = x.statement;
  only(s, ["program", "pool", "cluster", "params", "action", "asset", "amount", "fee", "recipient", "relayer", "rootSeq", "root", "nf1", "nf2", "cm1", "cm2", "ct1", "ct2", "order"]);
  const statement: Statement = {
    program: bytes(s.program, 32), pool: bytes(s.pool, 32), cluster: bytes(s.cluster, 32), params: int(s.params, 255), action: int(s.action, 2), asset: int(s.asset, 255),
    amount: u64(s.amount), fee: u64(s.fee), recipient: bytes(s.recipient, 32), relayer: bytes(s.relayer, 32), rootSeq: u64(s.rootSeq), root: digest(s.root),
    nf1: digest(s.nf1), nf2: digest(s.nf2), cm1: digest(s.cm1), cm2: digest(s.cm2), ct1: bytes(s.ct1, 72), ct2: bytes(s.ct2, 72),
  };
  need((statement.action === 2) === (s.order !== undefined), "format");
  if (s.order) {
    only(s.order, ["terms", "refundCt", "outCt"]);
    const t = s.order.terms;
    only(t, ["outKind", "amountIn", "minOut", "deadline", "recipient", "refundPartial"]);
    statement.order = {
      terms: { outKind: int(t.outKind, 1), amountIn: u64(t.amountIn), minOut: u64(t.minOut), deadline: u64(t.deadline), recipient: bytes(t.recipient, 32), refundPartial: bytes(t.refundPartial, 32) },
      refundCt: bytes(s.order.refundCt, 72), outCt: bytes(s.order.outCt, 72),
    };
  }
  need(x.proof instanceof Uint8Array && x.proof.length > 0 && x.proof.length <= 130_000 && x.proof.length % 4 === 0, "format");
  let owner: string | undefined;
  if (x.owner !== undefined) {
    need(typeof x.owner === "string" && x.owner.length <= 44, "format");
    try {
      owner = new PublicKey(x.owner).toBase58();
    } catch {
      throw new Rejected("format");
    }
  }
  return { statement, proof: x.proof, notBefore: int(x.notBefore, 2 ** 40), ...(owner && { owner }) };
}

export interface Rules {
  pool: PoolConfig;
  relayer: PublicKey;
  params: number;
  fees: Record<number, bigint>;
  maxDelay: number;
  verify(a: { params: number; publics: number[]; proof: Uint8Array }): number;
}
/** Checks without the network: is it our pool, is it our fee, is the proof valid. */
export function checkStatement(r: Rules, j: Job, notBefore: number, now: number) {
  const s = j.statement, c = r.pool, total = s.amount + s.fee;
  need(equal(s.program, c.programId.toBytes()) && equal(s.pool, c.pool.toBytes()) && equal(s.cluster, c.cluster), "wrong pool");
  need(equal(s.relayer, r.relayer.toBytes()), "wrong relayer");
  need(s.params === r.params, "parameter set");
  need(s.fee === r.fees[s.asset], "fee");
  need(total < 1n << 64n, "amount");
  need(String(s.nf1) !== String(s.nf2), "same nullifier");
  need(s.action === 0 ? s.amount === 0n : s.amount > 0n, "amount");
  if (s.action !== 1) need(s.recipient.every((x) => x === 0), "recipient");
  need(notBefore <= now + r.maxDelay, "delay too long");
  const t = s.order?.terms;
  if (t) {
    const at = Math.max(now, notBefore);
    need(s.asset !== SOL && t.amountIn === s.amount && t.minOut > 0n, "order terms");
    need(t.deadline > BigInt(at + 60) && t.deadline <= BigInt(at + 3600), "order deadline");
    try {
      readDigest(t.refundPartial);
      if (t.outKind === 1) readDigest(t.recipient);
    } catch {
      throw new Rejected("order terms");
    }
  }
  need(r.verify({ params: s.params, publics: publicValues(s), proof: j.proof }) === 0, "proof");
}

const ROOTS = 512n;
export interface ChainView {
  spent: [boolean, boolean];
  rootSeq: bigint;
}
/** Checks over the network: notes are not spent, the root is still in the journal, the recipient can be paid. */
export async function checkChain(chain: RpcChain, c: PoolConfig, j: Job, rentFloor: bigint): Promise<ChainView> {
  const s = j.statement, me = c.programId.toBase58(), to = new PublicKey(s.recipient);
  const [tree, n1, n2, dest] = await chain.accounts([c.tree, nullifierAddress(c, s.nf1)[0], nullifierAddress(c, s.nf2)[0], ...(s.action === 1 ? [to] : [])]);
  // Anyone can fund a nullifier address, a note is spent only if the program owns it.
  const spent: [boolean, boolean] = [n1?.owner === me, n2?.owner === me];
  const rootSeq = view(tree!.data).getBigUint64(48, true);
  if (spent[0] || spent[1]) return { spent, rootSeq };
  need(s.rootSeq <= rootSeq && s.rootSeq + ROOTS - 4n > rootSeq, "stale root");
  const at = 832 + Number(s.rootSeq % ROOTS) * 32;
  need(equal(tree!.data.subarray(at, at + 32), digestBytes(s.root)), "stale root");
  if (s.action !== 1) return { spent, rootSeq };
  need(!to.equals(vaultAddress(c, s.asset)) && !to.equals(c.pool) && !to.equals(c.tree), "recipient");
  if (s.asset === SOL) {
    if (dest) need(dest.owner === "11111111111111111111111111111111" && dest.data.length === 0, "recipient cannot receive SOL");
    need(s.amount + (dest?.lamports ?? 0n) >= rentFloor, "amount too small for an empty address");
  } else if (dest) {
    need(dest.owner === TOKEN_PROGRAM_ID.toBase58() && dest.data.length === AccountLayout.span, "recipient");
    const a = AccountLayout.decode(dest.data);
    need(a.mint.toBase58() === mintOf(c, s.asset).toBase58() && a.state === 1, "recipient");
  } else {
    need(j.owner && getAssociatedTokenAddressSync(mintOf(c, s.asset), new PublicKey(j.owner), true).toBase58() === to.toBase58(), "recipient has no token account");
  }
  return { spent, rootSeq };
}
