// From a node transaction to pool events. The main source: `Program data` lines inside a call of our program.
// The transaction log is truncated at 10 KB, and a foreign program can fill it on purpose. Then we build the event from the instruction data:
// otherwise one such transaction would stop the indexer for everyone.
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { base58 } from "@scure/base";
import {
  FIRST_WIDE, SOL, Tree, ZERO, commitment, concat, decodeEvent, digestBytes, equal, hex, readDigest, u64le, unbase64, unhex, view,
  type CoinInfo, type Digest, type LimitTerms, type OrderTerms, type PoolEvent, type SeenEvent,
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
  /** open dark orders by address */
  limits = new Map<string, { nf1: string; asset: number; terms: LimitTerms; left: bigint; taken: number }>();
  /** Coins added to the pool, in the order of their numbers. */
  coins: CoinInfo[] = [];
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
  /** Reading the same transaction again changes nothing. */
  addCoin(c: CoinInfo, number = this.coins.length + FIRST_WIDE) {
    const n = number - FIRST_WIDE, have = this.coins.findIndex((x) => equal(x.mint, c.mint));
    if (have >= 0 ? have !== n && number !== this.coins.length + FIRST_WIDE : n !== this.coins.length) throw new Error("gap in coins");
    if (have < 0) this.coins.push(c);
  }
  /** A deposit and an exit of a coin say which coin it is: the account reads nothing else. */
  named<T extends PoolEvent>(e: T): T {
    if (!("asset" in e) || e.asset < FIRST_WIDE) return e;
    const coin = this.coins[e.asset - FIRST_WIDE];
    if (!coin) throw new Error("unknown coin: an event is missing");
    return { ...e, coin };
  }
  track(e: PoolEvent) {
    if (e.type === "transact" && e.order) this.orders.set(this.#address(e.nf1), { nf1: hex(e.nf1), asset: e.asset, terms: e.order.terms });
    if (e.type === "settled" || e.type === "refunded") this.orders.delete(this.#address(e.nf1));
    if (e.type === "transact" && e.limit) this.limits.set(this.#address(e.nf1, "bag_order"), { nf1: hex(e.nf1), asset: e.asset, terms: e.limit, left: e.amount, taken: 0 });
    if (e.type === "sold") {
      const at = this.#address(e.nf1, "bag_order"), o = this.limits.get(at)!;
      if (!(o.left -= e.amountIn)) this.limits.delete(at);
    }
    if (e.type === "closed") this.limits.delete(this.#address(e.nf1, "bag_order"));
  }
  /** Adds two leaves, returns the event fields: index of the leading leaf, root number, root. */
  push(a: Digest, b: Digest): Uint8Array {
    const index = u64le(BigInt(this.tree.size));
    this.tree.append(a);
    this.tree.append(b);
    return concat(index, u64le(++this.rootSeq), digestBytes(this.tree.root));
  }
  #address = (nf1: Uint8Array, seed = "order") => PublicKey.findProgramAddressSync([Buffer.from(seed), nf1], this.#program)[0].toBase58();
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

/** Event 5: a coin is added. Only the indexer needs it, so it is not in the pool data: older tabs do not know such an event. */
function readAdded(d: Uint8Array): { pool: Uint8Array; number: number; coin: CoinInfo } | null {
  if (d.length !== 74 || d[0] !== 0x5a || d[1] !== 0x51 || d[2] !== 0x31 || d[3] !== 5) return null;
  return { pool: d.slice(4, 36), number: view(d).getUint32(36, true), coin: { decimals: d[40]!, t22: d[41] === 1, mint: d.slice(42) } };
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
  const limit = (address: string) => {
    const o = state.limits.get(address);
    if (!o) throw new Error("unknown order: an event is missing");
    return o;
  };
  for (const [i, top] of m.instructions.entries()) {
    const run = [top, ...(tx.meta.innerInstructions?.find((x) => x.index === i)?.instructions ?? [])];
    for (const [at, ix] of run.entries()) {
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
      } else if (d[0] === 16 && acc[0] === pool) {
        state.addCoin({ mint: base58.decode(acc[3]!), decimals: d[1]!, t22: acc[6] === TOKEN_2022_PROGRAM_ID.toBase58() });
        continue;
      } else if (d[0] === 17 && acc[0] === pool) {
        // The fee is not in the data: a transfer of SOL directly inside this call, or none.
        const mint = base58.decode(acc[6]!), n = state.coins.findIndex((c) => equal(c.mint, mint)), amount = d.slice(1, 9), number = new Uint8Array(4);
        if (n < 0) throw new Error("unknown coin: an event is missing");
        view(number).setUint32(0, FIRST_WIDE + n, true);
        const rest = run.slice(at + 1), end = rest.findIndex((x) => keys[x.programIdIndex] === program), pay = (end < 0 ? rest : rest.slice(0, end)).find((x) => keys[x.programIdIndex] === SYSTEM);
        const cm = commitment(readDigest(d.slice(9, 41)), FIRST_WIDE + n, view(amount).getBigUint64(0, true));
        raw = concat(HEAD(6), P, state.push(cm, ZERO), number, amount, pay ? base58.decode(pay.data).slice(4, 12) : u64le(0n), base58.decode(acc[2]!), digestBytes(cm), d.slice(41));
      } else if (d[0] === 18 && acc[0] === pool) {
        const cms = d.slice(97, 161), leaves = state.push(readDigest(cms.slice(0, 32)), readDigest(cms.slice(32)));
        raw = concat(HEAD(7), P, leaves, d.slice(2, 7), d.slice(9, 25), base58.decode(acc[11]!), d.slice(33, 97), cms, d.slice(161, 305));
      } else if (d[0] === 12 && acc[6] === pool) {
        // How much the filler paid: a system program transfer directly inside this call.
        const pay = run.slice(at + 1).find((x) => keys[x.programIdIndex] === SYSTEM), o = order(acc[0]!);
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
      } else if (d[0] === 19 && acc[0] === pool) {
        const cms = d.slice(89, 153), leaves = state.push(readDigest(cms.slice(0, 32)), readDigest(cms.slice(32)));
        raw = concat(HEAD(8), P, leaves, d.slice(2, 6), d.slice(9, 17), d.slice(25, 89), cms, d.slice(153));
      } else if (d[0] === 20 && acc[6] === pool) {
        limit(acc[0]!).taken = d[1]!;
        continue;
      } else if (d[0] === 21 && acc[5] === pool) {
        const pay = run.slice(at + 1).find((x) => keys[x.programIdIndex] === SYSTEM), o = limit(acc[0]!);
        if (!pay) throw new Error("order filled without a payment");
        const amount = base58.decode(pay.data).slice(4, 12), cm = commitment(readDigest(d.slice(9, 41)), SOL, view(amount).getBigUint64(0, true));
        raw = concat(HEAD(9), P, unhex(o.nf1), Uint8Array.of(o.taken), u64le(o.terms.parts[o.taken]!.amount), amount, d.slice(1, 9), state.push(cm, ZERO), digestBytes(cm));
      } else if (d[0] === 22 && acc[3] === pool) {
        const o = limit(acc[0]!), number = new Uint8Array(4), cm = commitment(readDigest(o.terms.refundPartial), o.asset, o.left);
        view(number).setUint32(0, o.asset, true);
        raw = concat(HEAD(10), P, unhex(o.nf1), Uint8Array.of(Number(d.length > 1)), number, u64le(o.left), state.push(cm, ZERO), digestBytes(cm));
      } else continue;
      const e = state.named(decodeEvent(raw)!);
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
    events = [];
    for (const d of raw) {
      const added = readAdded(d), e = decodeEvent(d);
      if (added && equal(added.pool, P)) state.addCoin(added.coin, added.number);
      if (!e || !equal(e.pool, P)) continue;
      state.apply(e);
      events.push(state.named(e));
    }
  } else events = eventsFromInstructions(tx, program, pool, state);
  return events.map((event) => ({ event, signature: tx.transaction.signatures[0]!, time: tx.blockTime ?? 0 }));
}
