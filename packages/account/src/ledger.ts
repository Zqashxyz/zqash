import { base58 } from "@scure/base";
import { ZERO, digestBytes, equal, hex, type Digest } from "./bytes.ts";
import { dropRho } from "./drops.ts";
import type { DepositEvent, PoolEvent, SeenEvent, TransactEvent } from "./events.ts";
import type { AccountKey, Scope } from "./keys.ts";
import { NoteKind, SOL, commitment, decryptNote, deriveNote, nullifier, ownerOf, type NotePlain } from "./note.ts";
import { compress } from "./poseidon2.ts";
import { Action } from "./statement.ts";
import { readTicketId } from "./tickets.ts";
import { Tree } from "./tree.ts";

export interface OwnNote {
  number: bigint;
  asset: number;
  amount: bigint;
  index: number;
  nf: string;
  spent: boolean;
  /** Sent by somebody else to the drop address: its secrets are derived in another way. */
  drop?: true;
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
  type: "deposit" | "return" | "issue" | "withdraw" | "convert" | "internal" | "drop";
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
}
/** Everything the account learns from public pool data. The same on any device with the same key. */
export interface Ledger {
  /** how many pool events are processed */
  cursor: number;
  /** The same number, written only by code that knows about drops. Different: an older tab has read on without seeing them, and everything is read again. */
  dropCursor?: number;
  leaves: number;
  rootSeq: bigint;
  notes: OwnNote[];
  wallets: IssuedWallet[];
  history: HistoryItem[];
  orders: Record<string, { asset: number; refund: NotePlain | null; out: NotePlain | null }>;
}
export const emptyLedger = (): Ledger => ({ cursor: 0, dropCursor: 0, leaves: 0, rootSeq: 0n, notes: [], wallets: [], history: [], orders: {} });
export class SyncError extends Error {}

/** What an event means for the account. Operations use it to see that their step went through. */
export type Fact =
  | { type: "deposited"; number: bigint; amount: bigint; signature: string }
  | { type: "landed"; change: bigint | null; nf: string[]; signature: string }
  | { type: "settled"; nf1: string; amountOut: bigint; signature: string }
  | { type: "refunded"; nf1: string; signature: string };

export class Scanner {
  readonly #key: AccountKey;
  readonly #scope: Scope;
  readonly #cipher: Uint8Array;
  readonly #drop: { sk: Digest; cipher: Uint8Array; owner: Digest };
  constructor(key: AccountKey, scope: Scope) {
    this.#key = key;
    this.#scope = scope;
    this.#cipher = key.noteCipherKey(scope);
    const d = key.dropKeys(scope);
    this.#drop = { ...d, owner: ownerOf(d.sk) };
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
    const n = decryptNote(this.#drop.cipher, e.ct);
    if (n?.kind !== NoteKind.drop || !e.amount) return;
    if (String(commitment(compress(this.#drop.owner, dropRho(this.#drop.cipher, n.number)), e.asset, e.amount)) !== String(e.cm)) return;
    l.notes.push({ number: n.number, asset: e.asset, amount: e.amount, index: e.index, nf: hex(digestBytes(nullifier(this.#drop.sk, e.index))), spent: false, drop: true });
    l.history.push({ type: "drop", asset: e.asset, amount: e.amount, fee: e.fee, address: base58.encode(e.depositor), signature: s.signature, time: s.time });
  }
  #open = (ct: Uint8Array) => decryptNote(this.#cipher, ct);

  #read(l: Ledger, s: SeenEvent, facts: Fact[]) {
    const e = s.event, meta = { signature: s.signature, time: s.time };
    if (e.type === "deposit") {
      const n = this.#open(e.ct);
      if (!this.#add(l, n, e.asset, e.amount, e.index, e.cm)) return this.#addDrop(l, s, e);
      const address = base58.encode(e.depositor), w = l.wallets.find((x) => x.address === address);
      l.history.push({ type: w ? "return" : "deposit", asset: e.asset, amount: e.amount, fee: e.fee, address, ...(w && { walletIndex: w.index }), ...meta });
      facts.push({ type: "deposited", number: n!.number, amount: e.amount, signature: s.signature });
      return;
    }
    if (e.type === "transact") return this.#transact(l, e, meta, facts);
    const nf1 = hex(e.nf1), o = l.orders[nf1];
    if (!o) return;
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
    const to = e.order ? e.order.terms.recipient : e.recipient;
    const toNote = e.order?.terms.outKind === 1;
    let walletIndex: number | undefined;
    if (a?.tag && !toNote) {
      const w = this.#key.wallet(this.#scope.cluster, a.tag - 1);
      if (w.address === base58.encode(to)) {
        walletIndex = w.index;
        const have = l.wallets.find((x) => x.index === w.index);
        if (have) have.funded ||= !e.order;
        else l.wallets.push({ index: w.index, address: w.address, funded: !e.order, ...(a.data && { ticket: readTicketId(a.data) }) });
      }
    }
    const nf1 = nf[0]!;
    if (e.order) l.orders[nf1] = { asset: e.asset, refund: this.#open(e.order.refundCt), out: this.#open(e.order.outCt) };
    l.history.push({
      type: toNote ? "convert" : walletIndex === undefined ? "withdraw" : "issue",
      asset, amount: e.amount, fee: e.fee, ...meta,
      ...(!toNote && { address: base58.encode(to) }),
      ...(walletIndex !== undefined && { walletIndex }),
      ...(e.order && { order: { nf1, status: "open" as const } }),
    });
  }
}
