// Targets of open dark orders: the relayer writes, the filler reads. The network decides everything else, so losing this file loses no money:
// the accounts give the targets again, a cancel is repeated, and after the deadline the coins return without any of it.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decode, encode, unhex, hex, type Target } from "../../packages/account/src/index.ts";

export interface Known {
  targets: Target[] | null;
  /** the owner has cancelled it */
  secret: Uint8Array | null;
}
export class OrdersDb {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    // Two processes, short writes. Erased targets do not stay in the file.
    this.#db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS orders (nf1 TEXT PRIMARY KEY, targets BLOB, secret TEXT, until INTEGER NOT NULL) WITHOUT ROWID`);
  }
  get(nf1: string): Known | null {
    const r = this.#db.prepare("SELECT targets, secret FROM orders WHERE nf1 = ?").get(nf1) as { targets: Uint8Array | null; secret: string | null } | undefined;
    return r ? { targets: r.targets && decode<Target[]>(r.targets), secret: r.secret === null ? null : unhex(r.secret) } : null;
  }
  put(nf1: string, targets: Target[], until: number) {
    this.#db.prepare("INSERT INTO orders (nf1, targets, until) VALUES (?1, ?2, ?3) ON CONFLICT(nf1) DO UPDATE SET targets = ?2, until = max(until, ?3)").run(nf1, encode(targets), until);
  }
  cancel(nf1: string, secret: Uint8Array, until: number) {
    this.#db.prepare("INSERT INTO orders (nf1, secret, until) VALUES (?1, ?2, ?3) ON CONFLICT(nf1) DO UPDATE SET secret = ?2").run(nf1, hex(secret), until);
  }
  drop(nf1: string) {
    this.#db.prepare("DELETE FROM orders WHERE nf1 = ?").run(nf1);
  }
  get count() {
    return Number((this.#db.prepare("SELECT count(*) AS n FROM orders").get() as { n: number }).n);
  }
  /** What should have ended long ago. */
  purge(now: number) {
    this.#db.prepare("DELETE FROM orders WHERE until < ?").run(now - 86_400);
  }
  close = () => this.#db.close();
}
