import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decode, encode } from "../../packages/account/src/index.ts";
import type { Job } from "./check.ts";

export type JobState = "queued" | "uploading" | "sent" | "done" | "rejected";
export interface Row {
  nf1: string;
  nf2: string;
  state: JobState;
  reason: string | null;
  /** unix; 0: as soon as possible. The request time is not stored anywhere. */
  notBefore: number;
  /** buffer number: a new number gives a new address */
  attempt: number;
  job: Job | null;
  tx: Uint8Array | null;
  txSignature: string | null;
  txLast: number | null;
}
const HOUR = 3600;
/** The record deadline is rounded up to the hour so that it does not reveal the request time. */
const keepUntil = (now: number, hours: number) => (Math.ceil(now / HOUR) + hours) * HOUR;

/** Relayer queue. No client address, no request time, no order of arrival (WITHOUT ROWID, random key).
 *  As soon as the operation is on chain or rejected, the proof and all fields are erased (secure_delete), only nf1 and the result stay. */
export class RelayDb {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    // EXCLUSIVE: a second relayer with the same queue does not start.
    // TRUNCATE, not DELETE: together with EXCLUSIVE the DELETE mode leaves erased requests in the -journal file.
    this.#db.exec(`
      PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS jobs (
        nf1 TEXT PRIMARY KEY, nf2 TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, not_before INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
        job BLOB, tx BLOB, tx_signature TEXT, tx_last INTEGER, expires INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS credits (gas TEXT PRIMARY KEY, used TEXT, expires INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS strikes (nf TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID;`);
    // Which issue pays for this request (coins only). A table from an earlier version does not have it.
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'gas'").get()) this.#db.exec("ALTER TABLE jobs ADD COLUMN gas TEXT");
  }
  #row = (r: any): Row => ({
    nf1: r.nf1, nf2: r.nf2, state: r.state, reason: r.reason, notBefore: r.not_before, attempt: r.attempt,
    job: r.job && decode<Job>(r.job), tx: r.tx && new Uint8Array(r.tx), txSignature: r.tx_signature, txLast: r.tx_last,
  });
  get(nf1: string): Row | null {
    const r = this.#db.prepare("SELECT * FROM jobs WHERE nf1 = ?").get(nf1);
    return r ? this.#row(r) : null;
  }
  state(nf1: string) {
    return this.#db.prepare("SELECT state, reason FROM jobs WHERE nf1 = ?").get(nf1) as { state: JobState; reason: string | null } | undefined;
  }
  active(): { nf1: string; state: JobState; notBefore: number; gas: string | null }[] {
    return this.#db.prepare("SELECT nf1, state, not_before AS notBefore, gas FROM jobs WHERE state IN ('queued','uploading','sent') ORDER BY not_before, nf1").all() as any;
  }
  /** The same note is already taken by another request. */
  conflict(nf1: string, nf2: string): boolean {
    return !!this.#db.prepare("SELECT 1 FROM jobs WHERE state IN ('queued','uploading','sent') AND nf1 <> ?1 AND (nf1 IN (?1, ?2) OR nf2 IN (?1, ?2))").get(nf1, nf2);
  }
  put(nf1: string, nf2: string, job: Job, notBefore: number) {
    const attempt = Number((this.#db.prepare("SELECT attempt FROM jobs WHERE nf1 = ?").get(nf1) as any)?.attempt ?? 0);
    this.#db.prepare("INSERT OR REPLACE INTO jobs (nf1, nf2, state, not_before, attempt, job, gas) VALUES (?, ?, 'queued', ?, ?, ?, ?)").run(nf1, nf2, notBefore, attempt, encode(job), job.gas ?? null);
  }
  /** An issue with the larger fee: it pays for one coin. Kept for a month: the coin may be sent later. */
  credit(gas: string, now: number) {
    this.#db.prepare("INSERT OR IGNORE INTO credits (gas, expires) VALUES (?, ?)").run(gas, keepUntil(now, 24 * 30));
  }
  /** undefined: nobody paid. null: paid and not used yet. Otherwise nf1 of the coin request it went for. */
  creditOf(gas: string): string | null | undefined {
    return (this.#db.prepare("SELECT used FROM credits WHERE gas = ?").get(gas) as { used: string | null } | undefined)?.used;
  }
  /** false: somebody was faster. */
  useCredit(gas: string, nf1: string, was: string | null): boolean {
    return this.#db.prepare("UPDATE credits SET used = ? WHERE gas = ? AND used IS ?").run(nf1, gas, was).changes === 1;
  }
  hurry(nf1: string, notBefore: number) {
    this.#db.prepare("UPDATE jobs SET not_before = min(not_before, ?) WHERE nf1 = ? AND state = 'queued'").run(notBefore, nf1);
  }
  uploading(nf1: string, attempt: number) {
    this.#db.prepare("UPDATE jobs SET state = 'uploading', attempt = ?, tx = NULL, tx_signature = NULL, tx_last = NULL WHERE nf1 = ?").run(attempt, nf1);
  }
  sent(nf1: string, t: { raw: Uint8Array; signature: string; last: number }) {
    this.#db.prepare("UPDATE jobs SET state = 'sent', tx = ?, tx_signature = ?, tx_last = ? WHERE nf1 = ?").run(t.raw, t.signature, t.last, nf1);
  }
  finish(nf1: string, state: "done" | "rejected", reason: string | null, now: number) {
    this.#db.prepare("UPDATE jobs SET state = ?, reason = ?, nf2 = '', not_before = 0, gas = NULL, job = NULL, tx = NULL, tx_signature = NULL, tx_last = NULL, expires = ? WHERE nf1 = ?").run(state, reason, keepUntil(now, 24), nf1);
  }
  /** How many times this note has already cost us fees for nothing. */
  strikes(nfs: string[]): number {
    return Math.max(0, ...nfs.map((n) => Number((this.#db.prepare("SELECT n FROM strikes WHERE nf = ?").get(n) as any)?.n ?? 0)));
  }
  strike(nfs: string[], now: number) {
    for (const n of nfs) this.#db.prepare("INSERT INTO strikes VALUES (?, 1, ?) ON CONFLICT(nf) DO UPDATE SET n = n + 1").run(n, keepUntil(now, 24));
  }
  purge(now: number) {
    this.#db.prepare("DELETE FROM jobs WHERE expires < ?").run(now);
    this.#db.prepare("DELETE FROM strikes WHERE expires < ?").run(now);
    this.#db.prepare("DELETE FROM credits WHERE expires < ?").run(now);
  }
  close() {
    this.#db.close();
  }
}
