import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Store } from "../../packages/account/src/index.ts";

/** Account storage for our background operations. put is atomic: one SQLite transaction. */
export class SqliteStore implements Store {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB NOT NULL) WITHOUT ROWID");
  }
  async get(name: string) {
    const r = this.#db.prepare("SELECT v FROM kv WHERE k = ?").get(name) as { v: Uint8Array } | undefined;
    return r ? new Uint8Array(r.v) : null;
  }
  async put(entries: Record<string, Uint8Array | null>) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const [k, v] of Object.entries(entries)) v ? this.#db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?)").run(k, v) : this.#db.prepare("DELETE FROM kv WHERE k = ?").run(k);
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  close() {
    this.#db.close();
  }
}
