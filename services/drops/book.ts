// The books of the drops: who takes part, snapshots, what is owed and what is sent. One SQLite file, only this service opens it.
// It knows which holder gets money at which drop address. Once a payout is final the link between the two is erased: only the sum and the transaction stay.
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "../tiers/issuer.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS holders (wallet TEXT PRIMARY KEY, address TEXT NOT NULL, since INTEGER NOT NULL, active INTEGER NOT NULL, owed INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, wallet TEXT NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS snaps (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, usd REAL NOT NULL, run INTEGER);
CREATE TABLE IF NOT EXISTS amounts (snap INTEGER NOT NULL, wallet TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (snap, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, state TEXT NOT NULL, lamports INTEGER NOT NULL, zec INTEGER NOT NULL, expected INTEGER NOT NULL, min INTEGER, before INTEGER, got INTEGER, raw BLOB, sig TEXT, last INTEGER, attempts INTEGER NOT NULL DEFAULT 0, retry INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS shares (run INTEGER NOT NULL, wallet TEXT NOT NULL, weight TEXT NOT NULL, PRIMARY KEY (run, wallet)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS payouts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, state TEXT NOT NULL, wallet TEXT, address TEXT, amount INTEGER NOT NULL, fee INTEGER NOT NULL, number TEXT, ct BLOB, since INTEGER, raw BLOB, sig TEXT, last INTEGER, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS income (sig TEXT NOT NULL, asset INTEGER NOT NULL, at INTEGER NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (sig, asset)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS points (snap INTEGER PRIMARY KEY, count INTEGER NOT NULL, period INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dark (snap INTEGER NOT NULL, tag TEXT NOT NULL, address TEXT NOT NULL, PRIMARY KEY (snap, tag)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
`;
export interface Holder {
  wallet: string;
  address: string;
  since: number;
  active: boolean;
  /** units of ZEC that wait for the next payout */
  owed: bigint;
}
export interface Snap {
  id: number;
  at: number;
  /** dollars per whole token */
  usd: number;
}
export interface Run {
  id: number;
  at: number;
  /** goes to the swap, 0: there is no swap in this drop */
  lamports: bigint;
  /** ZEC that came to the treasury as it is and is shared out without a swap */
  zec: bigint;
  expected: bigint;
  min: bigint | null;
  before: bigint | null;
  raw: Uint8Array | null;
  sig: string | null;
  last: number;
  attempts: number;
  retry: number;
}
export interface Payout {
  id: number;
  wallet: string;
  address: string;
  amount: bigint;
  fee: bigint;
  number: bigint;
  ct: Uint8Array;
  /** how many pool events there were when it was created: we look for it only after them */
  since: number;
  raw: Uint8Array | null;
  sig: string | null;
  last: number;
  attempts: number;
}
/** Holders of hidden tokens have no wallet here, only a drop address. A wallet is never this long. */
export const isDark = (wallet: string) => wallet.length > 44;
/** The pool at the moment of a snapshot: hidden tokens are proved for this very state. */
export interface SnapPoint {
  id: number;
  count: number;
  period: number;
}
const DAY = 86_400, big = (x: unknown) => BigInt(x as number), bytes = (x: unknown) => (x ? new Uint8Array(x as Uint8Array) : null);

export class Book {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    this.#db = openDb(path, SCHEMA);
  }
  /** Everything inside is written together or not at all. */
  atomic<T>(f: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const r = f();
      this.#db.exec("COMMIT");
      return r;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  #all = (sql: string, ...a: any[]) => this.#db.prepare(sql).all(...a) as any[];
  #one = (sql: string, ...a: any[]) => this.#db.prepare(sql).get(...a) as any;
  #run = (sql: string, ...a: any[]) => this.#db.prepare(sql).run(...a);
  close = () => this.#db.close();

  get(k: string): string | undefined {
    return this.#one("SELECT v FROM kv WHERE k = ?", k)?.v;
  }
  set = (k: string, v: string) => void this.#run("INSERT OR REPLACE INTO kv VALUES (?, ?)", k, v);

  // Sign-up
  addNonce(nonce: string, wallet: string, until: number, now: number) {
    this.#run("DELETE FROM nonces WHERE until < ?", now);
    this.#run("INSERT INTO nonces VALUES (?, ?, ?)", nonce, wallet, until);
  }
  nonces = () => this.#one("SELECT count(*) n FROM nonces").n as number;
  /** Once only: a second use finds nothing. */
  takeNonce(nonce: string, wallet: string, now: number): number | null {
    const r = this.#one("DELETE FROM nonces WHERE nonce = ? AND wallet = ? RETURNING until", nonce, wallet);
    return r && r.until >= now ? (r.until as number) : null;
  }
  holder(wallet: string): Holder | undefined {
    return this.#all("SELECT * FROM holders WHERE wallet = ?", wallet).map(holderOf)[0];
  }
  holders = (): Holder[] => this.#all("SELECT * FROM holders ORDER BY wallet").map(holderOf);
  /** What was saved up for the wallet goes to the new address: the wallet has just signed for it. */
  join = (wallet: string, address: string, now: number) => void this.#run("INSERT INTO holders VALUES (?1, ?2, ?3, 1, 0) ON CONFLICT (wallet) DO UPDATE SET address = ?2, active = 1", wallet, address, now);
  leave(wallet: string) {
    this.atomic(() => {
      this.#run("UPDATE holders SET active = 0 WHERE wallet = ?", wallet);
      this.#run("DELETE FROM amounts WHERE wallet = ? AND snap IN (SELECT id FROM snaps WHERE run IS NULL)", wallet);
      this.#forget();
    });
  }
  /** Somebody who left and is owed nothing leaves no trace. */
  #forget = () => void this.#run("DELETE FROM holders WHERE (active = 0 OR (length(wallet) > 44 AND wallet NOT IN (SELECT a.wallet FROM amounts a JOIN snaps s ON s.id = a.snap WHERE s.run IS NULL))) AND owed = 0 AND wallet NOT IN (SELECT wallet FROM payouts WHERE state = 'open') AND wallet NOT IN (SELECT wallet FROM shares)");

  // Snapshots
  addSnap(at: number, usd: number, amounts: Map<string, bigint>, point?: { count: number; period: number }) {
    this.atomic(() => {
      const id = this.#run("INSERT INTO snaps (at, usd) VALUES (?, ?)", at, usd).lastInsertRowid;
      if (point) this.#run("INSERT INTO points VALUES (?, ?, ?)", id, point.count, point.period);
      for (const t of ["dark", "points"]) this.#run(`DELETE FROM ${t} WHERE snap IN (SELECT id FROM snaps WHERE at < ?1 OR run IS NOT NULL)`, at - 30 * DAY);
      for (const [w, a] of amounts) if (a > 0n) this.#run("INSERT INTO amounts VALUES (?, ?, ?)", id, w, a);
      // Old ones are not needed for anything.
      this.#run("DELETE FROM amounts WHERE snap IN (SELECT id FROM snaps WHERE at < ?1 OR run IS NOT NULL)", at - 30 * DAY);
      this.#run("DELETE FROM snaps WHERE at < ?", at - 30 * DAY);
    });
  }
  /** Taken after the last drop. */
  freshSnaps = (): Snap[] => this.#all("SELECT id, at, usd FROM snaps WHERE run IS NULL ORDER BY id");
  amounts = (): { snap: number; wallet: string; amount: bigint }[] => this.#all("SELECT a.* FROM amounts a JOIN snaps s ON s.id = a.snap WHERE s.run IS NULL").map((r) => ({ ...r, amount: big(r.amount) }));

  // Hidden tokens
  /** Snapshots since the last drop that hidden tokens can still be proved for. */
  points = (): SnapPoint[] => this.#all("SELECT p.snap id, p.count, p.period FROM points p JOIN snaps s ON s.id = p.snap WHERE s.run IS NULL ORDER BY p.snap").map((r) => ({ ...r }));
  /**
   * A checked proof: the notes behind these tags lay hidden at every snapshot from `first` to `last`. false: one of the notes is already counted for somebody else.
   * A second proof of the same address does not add up with the first one, the larger of the two stays.
   */
  claim(address: string, first: number, last: number, tags: string[], least: bigint, now: number): boolean {
    return this.atomic(() => {
      const snaps = this.points().filter((p) => p.id >= first && p.id <= last);
      for (const s of snaps) for (const t of tags) if (this.#one("SELECT 1 x FROM dark WHERE snap = ? AND tag = ? AND address <> ?", s.id, t, address)) return false;
      this.join(address, address, now);
      for (const s of snaps) {
        for (const t of tags) this.#run("INSERT OR IGNORE INTO dark VALUES (?, ?, ?)", s.id, t, address);
        this.#run("INSERT INTO amounts VALUES (?1, ?2, ?3) ON CONFLICT (snap, wallet) DO UPDATE SET amount = max(amount, ?3)", s.id, address, least);
      }
      return true;
    });
  }
  counted = (address: string): number[] => this.#all("SELECT a.snap FROM amounts a JOIN snaps s ON s.id = a.snap WHERE s.run IS NULL AND a.wallet = ? ORDER BY a.snap", address).map((r) => r.snap as number);

  // Swap
  startRun(at: number, lamports: bigint, zec: bigint, expected: bigint, weights: Map<string, bigint>, snaps: number[]) {
    this.atomic(() => {
      const id = this.#run("INSERT INTO runs (at, state, lamports, zec, expected) VALUES (?, 'open', ?, ?, ?)", at, lamports, zec, expected).lastInsertRowid;
      for (const [w, v] of weights) this.#run("INSERT INTO shares VALUES (?, ?, ?)", id, w, String(v));
      for (const s of snaps) this.#run("UPDATE snaps SET run = ? WHERE id = ?", id, s);
    });
  }
  openRun(): Run | undefined {
    return this.#all("SELECT * FROM runs WHERE state = 'open'").map((r) => ({ ...r, lamports: big(r.lamports), zec: big(r.zec), expected: big(r.expected), min: r.min === null ? null : big(r.min), before: r.before === null ? null : big(r.before), raw: bytes(r.raw) }))[0];
  }
  signRun = (id: number, x: { raw: Uint8Array; sig: string; last: number; min: bigint; before: bigint }) => void this.#run("UPDATE runs SET raw = ?, sig = ?, last = ?, min = ?, before = ?, attempts = attempts + 1 WHERE id = ?", x.raw, x.sig, x.last, x.min, x.before, id);
  /** It certainly did not go through: the next attempt later. */
  unsignRun = (id: number, retry: number) => void this.#run("UPDATE runs SET raw = NULL, sig = NULL, last = NULL, retry = ? WHERE id = ?", retry, id);
  /** Nothing was spent: the snapshots count for the next drop. */
  cancelRun(id: number) {
    this.atomic(() => {
      if (this.#run("DELETE FROM runs WHERE id = ? AND state = 'open' AND raw IS NULL", id).changes !== 1) throw new Error("the run can not be cancelled");
      this.#run("DELETE FROM shares WHERE run = ?", id);
      this.#run("UPDATE snaps SET run = NULL WHERE run = ?", id);
    });
  }
  /** The swap is final or there was none: everybody gets a share of what the swap brought and of the ZEC set aside. Together with closing the run, so it cannot happen twice. */
  creditRun(id: number, got: bigint, zec: bigint) {
    this.atomic(() => {
      if (this.#run("UPDATE runs SET state = 'done', got = ?, zec = ?, raw = NULL WHERE id = ? AND state = 'open'", got, zec, id).changes !== 1) throw new Error("the run is already closed");
      const list = this.#all("SELECT wallet, weight FROM shares WHERE run = ?", id), sum = list.reduce((a, x) => a + BigInt(x.weight), 0n);
      for (const x of list) this.#run("UPDATE holders SET owed = owed + ? WHERE wallet = ?", ((got + zec) * BigInt(x.weight)) / sum, x.wallet);
      this.#run("DELETE FROM shares WHERE run = ?", id);
      this.#forget();
    });
  }
  runs = (n: number) => this.#all("SELECT id, at, lamports, zec, got, sig FROM runs WHERE state = 'done' ORDER BY id DESC LIMIT ?", n).map((r) => ({ id: r.id as number, at: r.at as number, lamports: big(r.lamports), zec: big(r.zec), got: big(r.got), sig: r.sig as string | null }));
  /** Lamports per unit of ZEC in the last swap. 0: there was none. */
  rate(): number {
    const r = this.#one("SELECT lamports, got FROM runs WHERE state = 'done' AND got > 0 ORDER BY id DESC LIMIT 1");
    return r ? Number(r.lamports) / Number(r.got) : 0;
  }
  doneRuns = () => this.#one("SELECT count(*) n FROM runs WHERE state = 'done'").n as number;
  swappedSince = (at: number) => big(this.#one("SELECT coalesce(sum(lamports), 0) n FROM runs WHERE at > ?", at).n);
  zecSince = (at: number) => big(this.#one("SELECT coalesce(sum(zec), 0) n FROM runs WHERE at > ?", at).n);

  // Payouts
  /** The sum leaves what is owed in the same moment the payout appears. */
  addPayout(p: { at: number; wallet: string; address: string; amount: bigint; fee: bigint; number: bigint; ct: Uint8Array; since: number }) {
    this.atomic(() => {
      if (this.#run("UPDATE holders SET owed = owed - ?1 WHERE wallet = ?2 AND owed >= ?1", p.amount + p.fee, p.wallet).changes !== 1) throw new Error("payout is larger than what is owed");
      this.#run("INSERT INTO payouts (at, state, wallet, address, amount, fee, number, ct, since) VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)", p.at, p.wallet, p.address, p.amount, p.fee, String(p.number), p.ct, p.since);
    });
  }
  openPayout(): Payout | undefined {
    return this.#all("SELECT * FROM payouts WHERE state = 'open'").map((r) => ({ ...r, amount: big(r.amount), fee: big(r.fee), number: BigInt(r.number), ct: bytes(r.ct)!, raw: bytes(r.raw) }))[0];
  }
  signPayout = (id: number, x: { raw: Uint8Array; sig: string; last: number }) => void this.#run("UPDATE payouts SET raw = ?, sig = ?, last = ?, attempts = attempts + 1 WHERE id = ?", x.raw, x.sig, x.last, id);
  unsignPayout = (id: number) => void this.#run("UPDATE payouts SET raw = NULL, sig = NULL, last = NULL WHERE id = ?", id);
  /** Final. The holder and the address are erased from the line: what is left is what the chain shows to everyone. */
  donePayout(id: number, sig: string, at: number) {
    this.atomic(() => {
      this.#run("UPDATE payouts SET state = 'done', sig = ?, at = ?, wallet = NULL, address = NULL, number = NULL, ct = NULL, raw = NULL, since = NULL, last = NULL WHERE id = ?", sig, at, id);
      this.#forget();
    });
  }
  /** It certainly did not go through and will not be repeated: the money is owed again. */
  voidPayout(p: Payout) {
    this.atomic(() => {
      this.#run("DELETE FROM payouts WHERE id = ?", p.id);
      this.#run("UPDATE holders SET owed = owed + ? WHERE wallet = ?", p.amount + p.fee, p.wallet);
    });
  }
  payouts = (n: number) => this.#all("SELECT at, amount, sig FROM payouts WHERE state = 'done' ORDER BY id DESC LIMIT ?", n).map((r) => ({ at: r.at as number, amount: big(r.amount), sig: r.sig as string }));
  paidSince = (at: number) => this.#one("SELECT count(*) n FROM payouts WHERE state = 'done' AND at > ?", at).n as number;

  // Income and totals
  addIncome = (sig: string, asset: number, at: number, amount: bigint) => void this.#run("INSERT OR IGNORE INTO income VALUES (?, ?, ?, ?)", sig, asset, at, amount);
  income = (n: number) => this.#all("SELECT * FROM income ORDER BY at DESC LIMIT ?", n).map((r) => ({ at: r.at as number, asset: r.asset as number, amount: big(r.amount), sig: r.sig as string }));
  totals = () => {
    const i = (asset: number) => big(this.#one("SELECT coalesce(sum(amount), 0) n FROM income WHERE asset = ?", asset).n), p = this.#one("SELECT coalesce(sum(amount), 0) n, count(*) c FROM payouts WHERE state = 'done'");
    return { received: i(1), receivedZec: i(2), distributed: big(p.n), payouts: p.c as number };
  };
  owed = () => big(this.#one("SELECT coalesce(sum(owed), 0) n FROM holders").n);
}
const holderOf = (r: any): Holder => ({ ...r, active: r.active === 1, owed: big(r.owed) });
