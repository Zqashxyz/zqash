import { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { coinAccount } from "./bags.ts";
import { ZERO, digestBytes, equal, hex, type Digest } from "./bytes.ts";
import { dropRho } from "./drops.ts";
import type { ClosedEvent, DepositEvent, PoolEvent, SeenEvent, SoldEvent, TransactEvent } from "./events.ts";
import type { AccountKey, Scope } from "./keys.ts";
import { openLimit, proceedsNumber } from "./limits.ts";
import { NoteKind, SOL, commitment, decryptNote, deriveNote, nullifier, ownerOf, type NotePlain } from "./note.ts";
import { compress } from "./poseidon2.ts";
import { Action } from "./statement.ts";
import { readTicketId } from "./tickets.ts";
import { Tree } from "./tree.ts";
import { BAGS, FIRST_WIDE, ORDERS, SUPPLY, type CoinInfo } from "./wide.ts";

export interface OwnNote {
  number: bigint;
  asset: number;
  amount: bigint;
  index: number;
  nf: string;
  spent: boolean;
  /** Sent by somebody else to the drop address: its secrets are derived in another way. */
  drop?: true;
  /** It came to the second drop address, the one for hidden $ZQASH. */
  dark?: true;
}
export interface IssuedWallet {
  index: number;
  address: string;
  /** The pool has already sent money to it. */
  funded: boolean;
  /** The ticket it was issued with (tickets.ts). */
  ticket?: string;
}
export interface HistoryItem {
  /** hide and take: a coin from a fresh wallet and to a fresh wallet. topup: SOL for fees to a wallet that was issued before.
   *  placed, sold, unsold: a dark order, a part of it, what it returned */
  type: "deposit" | "return" | "issue" | "withdraw" | "convert" | "internal" | "drop" | "hide" | "take" | "topup" | "placed" | "sold" | "unsold";
  asset: number;
  amount: bigint;
  fee: bigint;
  /** where it came from or went to */
  address?: string;
  walletIndex?: number;
  signature: string;
  time: number;
  /** swap: how much SOL came out and how it ended */
  order?: { nf1: string; status: "open" | "settled" | "refunded"; amountOut?: bigint };
  /** sold: the SOL that came in */
  got?: bigint;
}
/** A dark order as the pool data tells it. The same on any device with the same key. */
export interface Limit {
  nf1: string;
  asset: number;
  amount: bigint;
  /** unix, seconds */
  deadline: number;
  number: bigint;
  /** what the whole order was worth when it was placed, lamports, 0: unknown */
  worth: bigint;
  parts: { amount: bigint; minOut: bigint; got?: bigint; signature?: string; time?: number }[];
  state: "open" | "sold" | "cancelled" | "expired";
  /** coins that came back unsold */
  back?: bigint;
  time: number;
  signature: string;
}
/** How well a coin hides: the public deposits of it, and how many of them are ours. */
export interface CoinCrowd extends CoinInfo {
  deposits: number;
  mine: number;
  /** different wallets of other people, no more than CROWD: beyond that the exact number changes nothing */
  others: string[];
  /** how much of the coin the vault holds now, counted from the same events. Absent: not known */
  held?: bigint;
}
export const CROWD = 100;
/** Everything the account learns from public pool data. The same on any device with the same key. */
export interface Ledger {
  /** how many pool events are processed */
  cursor: number;
  /** The same number, written only by code that knows about drops. Different: an older tab has read on without seeing them, and everything is read again. */
  dropCursor?: number;
  /** The same for coins (bags.ts). */
  coinCursor?: number;
  coins?: Record<number, CoinCrowd>;
  /** The same for what the vaults of the coins hold. */
  heldCursor?: number;
  /** Coins of every open dark order, by nf1: a sale does not say which coin it was. */
  selling?: Record<string, { asset: number; left: bigint }>;
  /** The same for dark orders. */
  limitCursor?: number;
  limits?: Limit[];
  /** The same for the second drop address. */
  darkCursor?: number;
  leaves: number;
  rootSeq: bigint;
  notes: OwnNote[];
  wallets: IssuedWallet[];
  history: HistoryItem[];
  orders: Record<string, { asset: number; refund: NotePlain | null; out: NotePlain | null }>;
}
export const emptyLedger = (): Ledger => ({ cursor: 0, dropCursor: 0, leaves: 0, rootSeq: 0n, notes: [], wallets: [], history: [], orders: {} });
export class SyncError extends Error {}
/** Wallets of other people that hid the coin, 0 when nothing in its vault belongs to others: whoever has left does not help to hide. Coins in our own open orders are ours. */
export function strangers(l: Ledger, asset: number): number {
  const c = l.coins?.[asset];
  if (!c || c.held === undefined) return c?.others.length ?? 0;
  const mine = l.notes.reduce((a, n) => (n.asset === asset && !n.spent ? a + n.amount : a), 0n), selling = (l.limits ?? []).reduce((a, o) => (o.asset === asset ? a + (l.selling?.[o.nf1]?.left ?? 0n) : a), 0n);
  return c.held > mine + selling ? c.others.length : 0;
}

/** What an event means for the account. Operations use it to see that their step went through. */
export type Fact =
  | { type: "deposited"; number: bigint; asset: number; amount: bigint; signature: string }
  | { type: "landed"; change: bigint | null; nf: string[]; signature: string }
  | { type: "settled"; nf1: string; amountOut: bigint; signature: string }
  | { type: "refunded"; nf1: string; signature: string };

export class Scanner {
  readonly #key: AccountKey;
  readonly #scope: Scope;
  readonly #cipher: Uint8Array;
  readonly #drops: { sk: Digest; cipher: Uint8Array; owner: Digest }[];
  constructor(key: AccountKey, scope: Scope) {
    this.#key = key;
    this.#scope = scope;
    this.#cipher = key.noteCipherKey(scope);
    this.#drops = (SUPPLY ? ([0, 1] as const) : ([0] as const)).map((n) => key.dropKeys(scope, n)).map((d) => ({ ...d, owner: ownerOf(d.sk) }));
  }

  /** Applies events in order. The root is compared after each one: incomplete or altered data does not pass. */
  apply(l: Ledger, tree: Tree, events: SeenEvent[]): Fact[] {
    const facts: Fact[] = [];
    for (const s of events) {
      const e = s.event;
      if (!equal(e.pool, this.#scope.pool)) throw new SyncError("event of another pool");
      this.#leaves(l, tree, e);
      this.#read(l, s, facts);
      l.dropCursor = ++l.cursor;
      if (BAGS) l.coinCursor = l.heldCursor = l.cursor;
      if (ORDERS) l.limitCursor = l.cursor;
      if (SUPPLY) l.darkCursor = l.cursor;
    }
    return facts;
  }
  #leaves(l: Ledger, tree: Tree, e: PoolEvent) {
    const at = e.type === "settled" ? e.leaf : e;
    if (!at) return;
    const pair: [Digest, Digest] = e.type === "transact" ? [e.cm1, e.cm2] : [e.type === "settled" ? e.leaf!.cm : e.cm, ZERO];
    if (at.index !== tree.size || at.rootSeq !== l.rootSeq + 1n) throw new SyncError("a pool event is missing");
    pair.forEach((x) => tree.append(x));
    if (String(tree.root) !== String(at.root)) throw new SyncError("tree root does not match");
    l.leaves = tree.size;
    l.rootSeq = at.rootSeq;
  }
  /** A note is ours only if it decrypted AND its commitment equals the leaf. */
  #add(l: Ledger, n: NotePlain | null, asset: number, amount: bigint, index: number, cm: Digest): boolean {
    if (!n) return false;
    const d = deriveNote(this.#key, this.#scope, n.number);
    if (String(commitment(d.partial, asset, amount)) !== String(cm)) return false;
    if (amount > 0n) l.notes.push({ number: n.number, asset, amount, index, nf: hex(digestBytes(nullifier(d.sk, index))), spent: false });
    return true;
  }
  #addDrop(l: Ledger, s: SeenEvent, e: DepositEvent) {
    const which = this.#drops.findIndex((d) => decryptNote(d.cipher, e.ct)), d = this.#drops[which], n = d && decryptNote(d.cipher, e.ct);
    if (!d || n?.kind !== NoteKind.drop || !e.amount) return;
    if (String(commitment(compress(d.owner, dropRho(d.cipher, n.number)), e.asset, e.amount)) !== String(e.cm)) return;
    l.notes.push({ number: n.number, asset: e.asset, amount: e.amount, index: e.index, nf: hex(digestBytes(nullifier(d.sk, e.index))), spent: false, drop: true, ...(which && { dark: true as const }) });
    l.history.push({ type: "drop", asset: e.asset, amount: e.amount, fee: e.fee, address: base58.encode(e.depositor), signature: s.signature, time: s.time });
  }
  #open = (ct: Uint8Array) => decryptNote(this.#cipher, ct);

  #crowd(l: Ledger, e: DepositEvent, address: string, mine: boolean) {
    if (e.asset < FIRST_WIDE || !e.coin) return;
    const c = ((l.coins ??= {})[e.asset] ??= { ...e.coin, deposits: 0, mine: 0, others: [] }), id = address.slice(0, 12);
    c.deposits++;
    if (mine) c.mine++;
    else if (c.others.length < CROWD && !c.others.includes(id)) c.others.push(id);
  }

  /** The coins of an order stay in the vault until a part is sold. */
  #vault(l: Ledger, e: PoolEvent) {
    const move = (asset: number, by: bigint) => { const c = l.coins?.[asset]; if (c) c.held = (c.held ?? 0n) + by; };
    if (e.type === "deposit") return move(e.asset, e.amount);
    if (e.type === "transact") return e.asset < FIRST_WIDE ? undefined : e.limit ? void ((l.selling ??= {})[hex(e.nf1)] = { asset: e.asset, left: e.amount }) : move(e.asset, -e.amount - e.fee);
    if (e.type !== "sold" && e.type !== "closed") return;
    const nf1 = hex(e.nf1), o = l.selling?.[nf1];
    if (!o) return;
    if (e.type === "sold") (move(o.asset, -e.amountIn), (o.left -= e.amountIn));
    if (e.type === "closed" || !o.left) delete l.selling![nf1];
  }

  #read(l: Ledger, s: SeenEvent, facts: Fact[]) {
    const e = s.event, meta = { signature: s.signature, time: s.time };
    if (e.type === "deposit") {
      const n = this.#open(e.ct), mine = this.#add(l, n, e.asset, e.amount, e.index, e.cm), address = base58.encode(e.depositor);
      if (BAGS) (this.#crowd(l, e, address, mine), this.#vault(l, e));
      if (!mine) return this.#addDrop(l, s, e);
      const w = l.wallets.find((x) => x.address === address);
      l.history.push({ type: BAGS && e.asset >= FIRST_WIDE ? "hide" : w ? "return" : "deposit", asset: e.asset, amount: e.amount, fee: e.fee, address, ...(w && { walletIndex: w.index }), ...meta });
      facts.push({ type: "deposited", number: n!.number, asset: e.asset, amount: e.amount, signature: s.signature });
      return;
    }
    if (BAGS) this.#vault(l, e);
    if (e.type === "transact") return this.#transact(l, e, meta, facts);
    if (ORDERS && (e.type === "sold" || e.type === "closed")) return this.#limit(l, e, meta);
    const nf1 = hex(e.nf1), o = l.orders[nf1];
    if (!o || e.type === "sold" || e.type === "closed") return;
    const h = l.history.find((x) => x.order?.nf1 === nf1);
    if (e.type === "settled") {
      if (e.leaf) this.#add(l, o.out, SOL, e.amountOut, e.leaf.index, e.leaf.cm);
      if (h) h.order = { nf1, status: "settled", amountOut: e.amountOut };
      const w = l.wallets.find((x) => x.index === h?.walletIndex);
      if (w) w.funded = true;
      facts.push({ type: "settled", nf1, amountOut: e.amountOut, signature: s.signature });
    } else {
      this.#add(l, o.refund, e.asset, e.amount, e.index, e.cm);
      if (h) h.order = { nf1, status: "refunded" };
      facts.push({ type: "refunded", nf1, signature: s.signature });
    }
    delete l.orders[nf1];
  }
  #limit(l: Ledger, e: SoldEvent | ClosedEvent, meta: { signature: string; time: number }) {
    const o = l.limits?.find((x) => x.nf1 === hex(e.nf1)), note = (number: bigint): NotePlain => ({ asset: 0, kind: 0, tag: 0, amount: 0n, number });
    if (!o) return;
    if (e.type === "sold") {
      this.#add(l, note(proceedsNumber(o.number, e.part)), SOL, e.amountOut, e.index, e.cm);
      Object.assign(o.parts[e.part]!, { got: e.amountOut, ...meta });
      if (o.parts.every((p) => p.got !== undefined)) o.state = "sold";
      l.history.push({ type: "sold", asset: o.asset, amount: e.amountIn, fee: 0n, got: e.amountOut, ...meta });
      return;
    }
    this.#add(l, note(o.number), e.asset, e.amount, e.index, e.cm);
    Object.assign(o, { state: e.cancelled ? "cancelled" : "expired", back: e.amount });
    l.history.push({ type: "unsold", asset: o.asset, amount: e.amount, fee: 0n, ...meta });
  }
  #transact(l: Ledger, e: TransactEvent, meta: { signature: string; time: number }, facts: Fact[]) {
    const nf = [hex(e.nf1), hex(e.nf2)];
    const spent = l.notes.filter((n) => nf.includes(n.nf));
    for (const n of spent) n.spent = true;
    const [a, b] = [this.#open(e.ct1), this.#open(e.ct2)];
    // The asset of a hidden transfer without a fee is publicly 0: we take it from the note itself.
    if (a) this.#add(l, a, e.asset || a.asset, a.amount, e.index, e.cm1);
    if (b) this.#add(l, b, e.asset || b.asset, b.amount, e.index + 1, e.cm2);
    if (!spent.length) return;
    facts.push({ type: "landed", change: a?.number ?? null, nf, signature: meta.signature });
    const asset = spent[0]!.asset;
    if (e.action === Action.transfer) {
      l.history.push({ type: "internal", asset, amount: 0n, fee: e.fee, ...meta });
      return;
    }
    if (ORDERS && e.limit) {
      const s = openLimit(this.#cipher, e.limit.sealed);
      if (s) (l.limits ??= []).push({ nf1: nf[0]!, asset: e.asset, amount: e.amount, deadline: Number(e.limit.deadline), number: s.number, worth: s.worth, parts: e.limit.parts.map((p, i) => ({ amount: p.amount, minOut: s.minOuts[i] ?? 0n })), state: "open", ...meta });
      l.history.push({ type: "placed", asset, amount: e.amount, fee: 0n, ...meta });
      return;
    }
    let to = e.order ? e.order.terms.recipient : e.recipient;
    const coin = BAGS && e.asset >= FIRST_WIDE ? e.coin : undefined;
    const toNote = e.order?.terms.outKind === 1;
    let walletIndex: number | undefined, again = false;
    if (a?.tag && !toNote) {
      const w = this.#key.wallet(this.#scope.cluster, a.tag - 1);
      // A coin comes to a token account of the wallet.
      if (BAGS && coin && coinAccount(coin, new PublicKey(w.address)).toBase58() === base58.encode(to)) to = base58.decode(w.address);
      if (w.address === base58.encode(to)) {
        walletIndex = w.index;
        const have = l.wallets.find((x) => x.index === w.index);
        if (have) (again = BAGS && have.funded && asset === SOL), (have.funded ||= !e.order);
        else l.wallets.push({ index: w.index, address: w.address, funded: !e.order, ...(a.data && { ticket: readTicketId(a.data) }) });
      }
    }
    const nf1 = nf[0]!;
    if (e.order) l.orders[nf1] = { asset: e.asset, refund: this.#open(e.order.refundCt), out: this.#open(e.order.outCt) };
    l.history.push({
      type: BAGS && coin ? "take" : toNote ? "convert" : walletIndex === undefined ? "withdraw" : BAGS && again ? "topup" : "issue",
      asset, amount: e.amount, fee: e.fee, ...meta,
      ...(!toNote && { address: base58.encode(to) }),
      ...(walletIndex !== undefined && { walletIndex }),
      ...(e.order && { order: { nf1, status: "open" as const } }),
    });
  }
}
