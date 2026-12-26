// Proof of holding (crates/hold): "I have at least so much of this coin hidden", without spending and without the nullifier.
// Our service checks it, Solana never sees it. Here: the statement, the tree of spent notes, what to prove for past snapshots.
import { sha256 } from "@noble/hashes/sha2.js";
import { P, ZERO, base64, concat, digestBytes, hex, randomBytes, readDigest, unbase64, utf8, view, type Digest } from "./bytes.ts";
import type { PoolEvent, SeenEvent } from "./events.ts";
import { nullifier, val } from "./note.ts";
import { compress } from "./poseidon2.ts";
import { DEPTH, Tree } from "./tree.ts";

/** One proof adds up no more notes than this. */
export const HOLD_NOTES = 4;
export const SPENT_DEPTH = 31;
const DOM_HOLD = 0x5a510004;
/** Tags of one purpose say nothing about tags of another one. */
export const HoldPurpose = { tickets: 1, drops: 2, fee: 3 } as const;
/** The same note gives the same tag for one purpose and period. It can not be matched with the spent mark of the note. */
export const holdTag = (sk: Digest, index: number, purpose: number, period: number) => compress(sk, [DOM_HOLD, index, purpose, period, 0, 0, 0, 0]);
/** What the proof is made for: without this very data it is worth nothing. */
export const holdContext = (what: string, ...parts: Uint8Array[]) => {
  const size = (n: number) => { const b = new Uint8Array(4); view(b).setUint32(0, n, true); return b; };
  return sha256(concat(...[utf8("zqash/hold/v1"), utf8(what), ...parts].flatMap((p) => [size(p.length), p])));
};
/** Tags for the reduced fee differ from wallet to wallet: two wallets of one person can not be connected by them. */
export const feePeriod = (wallet: string) => view(sha256(utf8("zqash/hold/fee/" + wallet))).getUint32(0, true) >>> 2;

const EMPTY: Digest[] = [ZERO], MARK: Digest = [1, 0, 0, 0, 0, 0, 0, 0];
for (let i = 0; i < SPENT_DEPTH; i++) EMPTY.push(compress(EMPTY[i]!, EMPTY[i]!));
/** A field element below 2^31 - P has a second 31-bit form. Both places are marked, otherwise a spent note could prove from the other one. */
export const spentPlaces = (first: number) => [first, first + P].filter((x) => x < 2 ** SPENT_DEPTH);
/** Which notes are spent: the place is the first element of the nullifier. Everybody builds the same tree from the public pool data. */
export class SpentTree {
  #levels: Map<number, Digest>[] = Array.from({ length: SPENT_DEPTH + 1 }, () => new Map());
  #at = (l: number, i: number) => this.#levels[l]!.get(i) ?? EMPTY[l]!;
  add(nf: Uint8Array) {
    for (let i of spentPlaces(view(nf).getUint32(0, true) % P)) {
      if (this.#levels[0]!.has(i)) continue;
      this.#levels[0]!.set(i, MARK);
      for (let l = 0; l < SPENT_DEPTH; l++) {
        i = Math.floor(i / 2);
        this.#levels[l + 1]!.set(i, compress(this.#at(l, 2 * i), this.#at(l, 2 * i + 1)));
      }
    }
  }
  get root() {
    return this.#at(SPENT_DEPTH, 0);
  }
  path = (place: number): Digest[] => Array.from({ length: SPENT_DEPTH }, (_, l) => this.#at(l, Math.floor(place / 2 ** l) ^ 1));
}
const leavesOf = (e: PoolEvent): { index: number; rootSeq: bigint; root: Digest; pair: [Digest, Digest] } | null => {
  if (e.type === "transact") return { ...e, pair: [e.cm1, e.cm2] };
  if (e.type === "settled") return e.leaf ? { ...e.leaf, pair: [e.leaf.cm, ZERO] } : null;
  return { ...e, pair: [e.cm, ZERO] };
};
const spends = (e: PoolEvent) => (e.type === "transact" ? [e.nf1, e.nf2] : []);

/** The pool after some number of events. */
export interface PoolPoint {
  root: Digest;
  spent: Digest;
  rootSeq: bigint;
  leaves: number;
  /** unix seconds of the last event in it */
  time: number;
}
/** Both roots after every event of the pool. */
export class PoolMirror {
  readonly tree = new Tree();
  readonly spent = new SpentTree();
  readonly points: PoolPoint[] = [{ root: this.tree.root, spent: this.spent.root, rootSeq: 0n, leaves: 0, time: 0 }];
  get count() {
    return this.points.length - 1;
  }
  apply(events: SeenEvent[]) {
    for (const { event: e, time } of events) {
      const at = leavesOf(e), last = this.points.at(-1)!;
      if (at) {
        if (at.index !== this.tree.size || at.rootSeq !== last.rootSeq + 1n) throw new Error("a pool event is missing");
        at.pair.forEach((x) => this.tree.append(x));
        if (String(this.tree.root) !== String(at.root)) throw new Error("tree root does not match");
      }
      spends(e).forEach((nf) => this.spent.add(nf));
      this.points.push({ root: this.tree.root, spent: this.spent.root, rootSeq: at?.rootSeq ?? last.rootSeq, leaves: this.tree.size, time });
    }
  }
}

/** What travels to the service. */
export interface HoldProof {
  /** how many pool events: the notes are in the tree there */
  at: number;
  /** and they are not spent here, count >= at */
  count: number;
  least: string;
  tags: string[];
  proof: string;
}
export interface HoldStatement {
  root: Digest;
  spent: Digest;
  asset: number;
  purpose: number;
  period: number;
  least: bigint;
  tags: Digest[];
  context: Uint8Array;
}
/** Public values of the circuit, `publics` in crates/hold/src/air.rs. */
export function holdPublics(s: HoldStatement): number[] {
  if (s.tags.length !== HOLD_NOTES || s.context.length !== 32) throw new Error("hold: bad statement");
  return [...s.root, ...s.spent, s.asset, s.purpose, s.period, ...val(0, s.least).slice(1, 5), ...s.tags.flat(), ...Array.from({ length: 16 }, (_, i) => view(s.context).getUint16(2 * i, true))];
}
/** A note of the account with its secrets. Never leaves the worker. */
export interface HeldNote {
  sk: Digest;
  rho: Digest;
  amount: bigint;
  index: number;
}
export interface HoldJob {
  publics: number[];
  notes: { sk: Uint8Array; rho: Uint8Array; amount: bigint; index: number; path: Uint8Array[]; spent: Uint8Array[] }[];
}
const randomDigest = (): Digest => { const v = view(randomBytes(64)); return Array.from({ length: 8 }, (_, i) => Number(v.getBigUint64(i * 8, true) % BigInt(P))); };
/** The witness and the statement. `events`: the pool from the very beginning. The empty lanes are random: the service does not see how many notes there are. */
export function holdJob(o: { events: SeenEvent[]; at: number; count: number; notes: HeldNote[]; asset: number; purpose: number; period: number; least: bigint; context: Uint8Array }): { job: HoldJob; tags: string[] } {
  if (!o.notes.length || o.notes.length > HOLD_NOTES || o.at > o.count || o.count > o.events.length) throw new Error("hold: bad request");
  const tree = new Tree(), spent = new SpentTree();
  o.events.slice(0, o.count).forEach(({ event: e }, i) => {
    if (i < o.at) leavesOf(e)?.pair.forEach((x) => tree.append(x));
    spends(e).forEach((nf) => spent.add(nf));
  });
  const list = [...o.notes, ...Array.from({ length: HOLD_NOTES - o.notes.length }, (): HeldNote => ({ sk: randomDigest(), rho: randomDigest(), amount: 0n, index: 0 }))];
  const tags = list.map((n) => holdTag(n.sk, n.index, o.purpose, o.period));
  const notes = list.map((n) => ({
    sk: digestBytes(n.sk), rho: digestBytes(n.rho), amount: n.amount, index: n.index,
    path: (n.amount ? tree.path(n.index) : Array.from({ length: DEPTH }, () => ZERO)).map(digestBytes), spent: spent.path(nullifier(n.sk, n.index)[0]!).map(digestBytes),
  }));
  return { job: { publics: holdPublics({ ...o, root: tree.root, spent: spent.root, tags }), notes }, tags: tags.map((t) => base64(digestBytes(t))) };
}
/** The other side: null if it is not even well formed. */
export function readHold(x: any): { at: number; count: number; least: bigint; tags: Digest[]; proof: Uint8Array } | null {
  try {
    const { at, count, least, tags, proof } = x;
    if (![at, count].every((n) => Number.isSafeInteger(n) && n >= 0) || at > count || typeof least !== "string" || !/^[1-9]\d{0,18}$/.test(least) || !Array.isArray(tags) || tags.length !== HOLD_NOTES || typeof proof !== "string") return null;
    const list = tags.map((t: string) => readDigest(unbase64(t)));
    // One note in two lanes would count twice.
    if (new Set(list.map(String)).size !== HOLD_NOTES) return null;
    return { at, count, least: BigInt(least), tags: list, proof: unbase64(proof) };
  } catch {
    return null;
  }
}

// Steps: the service learns a step, not the amount.
const STEPS = [80n, 60n, 40n, 30n, 20n, 15n, 10n];
/** 1, 1.5, 2, 3, 4, 6, 8 and so on by tens, rounded down. */
export function holdStep(amount: bigint): bigint {
  if (amount < 10n) return 0n;
  const ten = 10n ** BigInt(String(amount).length - 2);
  return STEPS.find((s) => s * ten <= amount)! * ten;
}
/** The amount a tier needs: three digits, the same for everybody. 3% below, so that a small move of the price between the browser and the service decides nothing. */
export function holdNeed(minUsd: number, usd: number, decimals: number): bigint {
  const n = BigInt(Math.floor(((minUsd * 0.97) / usd) * 10 ** decimals)), ten = 10n ** BigInt(Math.max(0, String(n).length - 3));
  return n - (n % ten);
}
const byAmount = (a: HeldNote, b: HeldNote) => (a.amount === b.amount ? a.index - b.index : a.amount > b.amount ? -1 : 1);
/** The largest ones, as many as fit into a proof. */
export const topNotes = (notes: HeldNote[]) => [...notes].sort(byAmount).slice(0, HOLD_NOTES);
export const sumOf = (notes: HeldNote[]) => notes.reduce((a, n) => a + n.amount, 0n);

export interface Snapshot {
  id: number;
  /** pool events at that moment */
  count: number;
  period: number;
}
export interface SnapshotClaim {
  first: Snapshot;
  last: Snapshot;
  notes: HeldNote[];
  least: bigint;
}
/** What to prove about the past: one proof for as many snapshots in a row as the same notes lay there. The notes may be spent since. */
export function snapshotClaims(notes: HeldNote[], events: SeenEvent[], snaps: Snapshot[]): SnapshotClaim[] {
  const leaves = [0], spentAt = new Map<string, number>(), out: SnapshotClaim[] = [];
  events.forEach(({ event: e }, i) => {
    leaves.push(leaves.at(-1)! + (leavesOf(e) ? 2 : 0));
    spends(e).forEach((nf) => spentAt.set(hex(nf), i + 1));
  });
  const all = notes.map((n) => ({ n, gone: spentAt.get(hex(digestBytes(nullifier(n.sk, n.index)))) ?? Infinity }));
  for (const s of [...snaps].sort((a, b) => a.id - b.id)) {
    if (s.count > events.length) continue;
    const top = topNotes(all.filter((x) => x.n.index < leaves[s.count]! && x.gone > s.count).map((x) => x.n)), least = holdStep(sumOf(top)), last = out.at(-1);
    if (!least) continue;
    if (last && last.last.period === s.period && String(last.notes.map((n) => n.index)) === String(top.map((n) => n.index))) last.last = s;
    else out.push({ first: s, last: s, notes: top, least });
  }
  return out;
}
