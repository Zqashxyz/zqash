// Blind issuance of tickets. Knows the main wallet and how many tickets it got. Never sees the tickets themselves.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hex } from "../../packages/account/src/bytes.ts";
import { epochAt, ticketSuite, type Signed } from "../../packages/account/src/index.ts";
import { Refused } from "./cosign.ts";
import type { TicketKey } from "./keys.ts";

const OPTIONS = "PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;";
export function openDb(path: string, schema: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(OPTIONS + schema);
  return db;
}
export class TicketIssuerDesk {
  readonly #db: DatabaseSync;
  readonly #key: TicketKey;
  constructor(path: string, key: TicketKey) {
    this.#key = key;
    // There is no issuance time on purpose: next to the redemption time it would reveal the pair.
    this.#db = openDb(path, "CREATE TABLE IF NOT EXISTS grants (epoch INTEGER, wallet TEXT, blinded TEXT, PRIMARY KEY (epoch, wallet, blinded)) WITHOUT ROWID");
  }
  /** The same blinded tickets can be requested again (a new device): the answer is the same, the counter does not grow. */
  grant(wallet: string, limit: number, epoch: unknown, blinded: Uint8Array[], now: number): Signed {
    if (epoch !== epochAt(now)) throw new Refused("epoch");
    if (!blinded.length || blinded.length > 200 || blinded.some((b) => b.length !== 32)) throw new Refused("format");
    const have = new Set(this.#db.prepare("SELECT blinded FROM grants WHERE epoch = ? AND wallet = ?").all(epoch, wallet).map((r: any) => r.blinded as string));
    const fresh = [...new Set(blinded.map(hex))].filter((b) => !have.has(b));
    if (fresh.length && have.size + fresh.length > limit) throw new Refused("limit");
    let r;
    try {
      r = ticketSuite(epoch).blindEvaluateBatch(this.#key.secret, blinded);
    } catch {
      throw new Refused("format");
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare("DELETE FROM grants WHERE epoch < ?").run(epoch);
      for (const b of fresh) this.#db.prepare("INSERT INTO grants VALUES (?, ?, ?)").run(epoch, wallet, b);
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
    return { evaluated: r.evaluated, proof: r.proof };
  }
  close = () => this.#db.close();
}
