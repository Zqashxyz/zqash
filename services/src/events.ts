// From a node transaction to pool events. The main source: `Program data` lines inside a call of our program.
// The transaction log is truncated at 10 KB, and a foreign program can fill it on purpose. Then we build the event from the instruction data:
// otherwise one such transaction would stop the indexer for everyone.
import { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import {
  SOL, Tree, ZERO, commitment, concat, decodeEvent, digestBytes, equal, hex, readDigest, u64le, unbase64, unhex, view,
  type Digest, type OrderTerms, type PoolEvent, type SeenEvent,
} from "../../packages/account/src/index.ts";

interface Ix {
  programIdIndex: number;
  accounts: number[];
  data: string;
}
/** getTransaction, encoding json. */
export interface RpcTx {
  blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: Ix[] } };
  meta: { err: unknown; logMessages: string[] | null; innerInstructions: { index: number; instructions: Ix[] }[] | null; loadedAddresses?: { writable: string[]; readonly: string[] } };
}

/** The tree and open orders. Every event is checked: leaf index, root number and the root itself. */
export class PoolState {
  tree = new Tree();
  rootSeq = 0n;
  orders = new Map<string, { nf1: string; asset: number; terms: OrderTerms }>();
  readonly #program: PublicKey;
  constructor(program: string) {
    this.#program = new PublicKey(program);
  }
  apply(e: PoolEvent) {
    const at = e.type === "settled" ? e.leaf : e;
    if (at) {
      if (at.index !== this.tree.size || at.rootSeq !== this.rootSeq + 1n) throw new Error(`gap in events: leaf ${at.index}, expected ${this.tree.size}`);
      const [a, b] = e.type === "transact" ? [e.cm1, e.cm2] : [(e.type === "settled" ? e.leaf! : e).cm, ZERO];
      this.push(a, b);
      if (String(this.tree.root) !== String(at.root)) throw new Error("tree root does not match");
    }
    this.track(e);
  }
  track(e: PoolEvent) {
    if (e.type === "transact" && e.order) this.orders.set(this.#address(e.nf1), { nf1: hex(e.nf1), asset: e.asset, terms: e.order.terms });
    if (e.type === "settled" || e.type === "refunded") this.orders.delete(this.#address(e.nf1));
  }
  /** Adds two leaves, returns the event fields: index of the leading leaf, root number, root. */
  push(a: Digest, b: Digest): Uint8Array {
    const index = u64le(BigInt(this.tree.size));
    this.tree.append(a);
    this.tree.append(b);
    return concat(index, u64le(++this.rootSeq), digestBytes(this.tree.root));
  }
  #address = (nf1: Uint8Array) => PublicKey.findProgramAddressSync([Buffer.from("order"), nf1], this.#program)[0].toBase58();
}

/** null: the log is truncated and cannot be trusted. */
export function eventsFromLogs(tx: RpcTx, program: string): Uint8Array[] | null {
  const out: Uint8Array[] = [], stack: string[] = [];
  if (!tx.meta.logMessages) return null;
  for (const l of tx.meta.logMessages) {
    if (l === "Log truncated") return null;
    const [, id, what] = /^Program (\w+) (invoke \[\d+\]|success|failed.*)$/.exec(l) ?? [];
    if (id && what!.startsWith("invoke")) stack.push(id);
    else if (id) stack.pop();
    else if (l.startsWith("Program data: ") && stack.at(-1) === program) out.push(unbase64(l.slice(14)));
  }
  return out;
}

const HEAD = (n: number) => Uint8Array.of(0x5a, 0x51, 0x31, n);
const SYSTEM = "11111111111111111111111111111111";
/** The same bytes the program writes (SPEC.md, section 9), but from the instruction data. Changes state along the way. */
export function eventsFromInstructions(tx: RpcTx, program: string, pool: string, state: PoolState): PoolEvent[] {
  const m = tx.transaction.message, l = tx.meta.loadedAddresses, out: PoolEvent[] = [], P = base58.decode(pool);
  const keys = [...m.accountKeys, ...(l?.writable ?? []), ...(l?.readonly ?? [])];
  const order = (address: string) => {
    const o = state.orders.get(address);
    if (!o) throw new Error("unknown order: an event is missing");
    return o;
  };
  for (const [i, top] of m.instructions.entries()) {
    const run = [top, ...(tx.meta.innerInstructions?.find((x) => x.index === i)?.instructions ?? [])];
    for (const [n, ix] of run.entries()) {
      if (keys[ix.programIdIndex] !== program) continue;
      const d = base58.decode(ix.data), acc = ix.accounts.map((a) => keys[a]!);
      let raw: Uint8Array;
      if (d[0] === 7 && acc[0] === pool) {
        const cm = commitment(readDigest(d.slice(18, 50)), d[1]!, view(d).getBigUint64(2, true));
        raw = concat(HEAD(1), P, state.push(cm, ZERO), d.slice(1, 18), base58.decode(acc[2]!), digestBytes(cm), d.slice(50));
      } else if (d[0] === 14 && acc[0] === pool) {
        const action = d[2]!, to = action === 1 ? base58.decode(acc[d[3] === SOL ? 8 : 10]!) : new Uint8Array(32), cms = d.slice(94, 158);
        const leaves = state.push(readDigest(cms.slice(0, 32)), readDigest(cms.slice(32)));
        raw = concat(HEAD(2), P, leaves, d.slice(2, 4), d.slice(6, 22), to, d.slice(30, 94), cms, d.slice(158, 302), action === 2 ? d.slice(304) : new Uint8Array());
      } else if (d[0] === 12 && acc[6] === pool) {
        // How much the filler paid: a system program transfer directly inside this call.
        const pay = run.slice(n + 1).find((x) => keys[x.programIdIndex] === SYSTEM), o = order(acc[0]!);
        if (!pay) throw new Error("order filled without a payment");
        const amount = view(base58.decode(pay.data)).getBigUint64(4, true);
        raw = concat(HEAD(3), P, unhex(o.nf1), Uint8Array.of(o.terms.outKind), u64le(amount));
        if (o.terms.outKind === 1) {
          const cm = commitment(readDigest(o.terms.recipient), SOL, amount);
          raw = concat(raw, state.push(cm, ZERO), digestBytes(cm));
        }
      } else if (d[0] === 13 && acc[5] === pool) {
        const o = order(acc[0]!), cm = commitment(readDigest(o.terms.refundPartial), o.asset, o.terms.amountIn);
        raw = concat(HEAD(4), P, unhex(o.nf1), Uint8Array.of(o.asset), u64le(o.terms.amountIn), state.push(cm, ZERO), digestBytes(cm));
      } else continue;
      const e = decodeEvent(raw)!;
      state.track(e);
      out.push(e);
    }
  }
  return out;
}

/** Pool events from one transaction, in order. Changes state. Skips foreign pools of the same program. */
export function readTx(tx: RpcTx, program: string, pool: string, state: PoolState): SeenEvent[] {
  if (tx.meta.err) return [];
  const raw = eventsFromLogs(tx, program), P = base58.decode(pool);
  let events: PoolEvent[];
  if (raw) {
    events = raw.map(decodeEvent).filter((e): e is PoolEvent => !!e && equal(e.pool, P));
    events.forEach((e) => state.apply(e));
  } else events = eventsFromInstructions(tx, program, pool, state);
  return events.map((event) => ({ event, signature: tx.transaction.signatures[0]!, time: tx.blockTime ?? 0 }));
}
