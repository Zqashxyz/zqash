// Redeeming tickets at the relayer. The relayer sees a fresh wallet (it saw it anyway) and a ticket nobody can attribute.
// No ticket: the request goes as before. Withdrawing money never depends on tickets.
import { timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { digestBytes, epochAt, hex, returnMessage, ticketSuite, unhex, type PoolConfig, type Signed } from "../../packages/account/src/index.ts";
import { readDigest } from "../../packages/account/src/bytes.ts";
import type { RpcChain } from "../client/index.ts";
import { Rejected, parseJob } from "../src/check.ts";
import type { JobState } from "../src/relay-db.ts";
import type { Relayer } from "../src/relayer.ts";
import { nullifierAddress } from "../src/tx.ts";
import { openDb } from "./issuer.ts";
import type { TicketKey } from "./keys.ts";

const need = (ok: unknown, why: string) => {
  if (!ok) throw new Rejected(why);
};
const bytes = (x: unknown, n: number) => {
  need(x instanceof Uint8Array && x.length === n, "ticket");
  return x as Uint8Array;
};
interface Row {
  nonce: string;
  nf1: string;
  wallet: string;
  returned: string | null;
}
export interface GateOptions {
  path: string;
  key: TicketKey;
  chain: RpcChain;
  pool: PoolConfig;
  jobs: { state(nf1: string): { state: JobState } | undefined };
  now?: () => number;
}
export class TicketGate {
  readonly #o: GateOptions;
  readonly #db: DatabaseSync;
  /** Requests the relayer is accepting right now: they are not in the database yet. */
  #going = new Map<string, string>();
  constructor(o: GateOptions) {
    this.#o = o;
    this.#db = openDb(o.path, "CREATE TABLE IF NOT EXISTS tickets (nonce TEXT PRIMARY KEY, epoch INTEGER NOT NULL, nf1 TEXT NOT NULL, wallet TEXT NOT NULL, returned TEXT) WITHOUT ROWID");
  }
  #epoch = () => epochAt((this.#o.now ?? (() => Date.now() / 1000))());
  /** Only the network decides whether the operation went through: the nullifier is on chain or not. */
  async #landed(nf1: string) {
    const [a] = await this.#o.chain.accounts([nullifierAddress(this.#o.pool, readDigest(unhex(nf1)))[0]]);
    return a?.owner === this.#o.pool.programId.toBase58();
  }
  /** Binds the ticket to this request. The request was lost or rejected: the ticket is free again. */
  async #reserve(t: any, nf1: string, wallet: string) {
    need(t && typeof t === "object" && Object.keys(t).every((k) => ["epoch", "nonce", "mac"].includes(k)), "ticket");
    const nonce = bytes(t.nonce, 32), mac = bytes(t.mac, 64), epoch = this.#epoch(), id = hex(nonce);
    need(t.epoch === epoch, "ticket expired");
    need(timingSafeEqual(ticketSuite(epoch).evaluate(this.#o.key.secret, nonce), mac), "ticket");
    const holder = this.#going.get(id);
    need(!holder || holder === nf1, "ticket used");
    this.#going.set(id, nf1);
    try {
      const r = this.#db.prepare("SELECT * FROM tickets WHERE nonce = ?").get(id) as unknown as Row | undefined;
      if (r && r.nf1 !== nf1) {
        const s = this.#o.jobs.state(r.nf1)?.state;
        need((!s || s === "rejected") && !(await this.#landed(r.nf1)), "ticket used");
      }
      this.#db.prepare("DELETE FROM tickets WHERE epoch < ?").run(epoch);
      this.#db.prepare("INSERT OR REPLACE INTO tickets (nonce, epoch, nf1, wallet, returned) VALUES (?, ?, ?, ?, ?)").run(id, epoch, nf1, wallet, r?.nf1 === nf1 ? r.returned : null);
    } catch (e) {
      this.#going.delete(id);
      throw e;
    }
    return () => void this.#going.delete(id);
  }
  /** The same as the relayer, but a request may carry a ticket. */
  wrap(relayer: Pick<Relayer, "info" | "submit" | "status" | "hurry">) {
    return {
      info: () => relayer.info(),
      status: (nf1: string) => relayer.status(nf1),
      hurry: (nf1: string) => relayer.hurry(nf1),
      submit: async (x: any) => {
        if (!x || typeof x !== "object" || !("ticket" in x)) return relayer.submit(x);
        const { ticket, ...rest } = x, { statement: s } = parseJob(rest), to = s.action === 1 ? s.recipient : s.order?.terms.recipient;
        need(to && (s.action === 1 ? s.asset === 1 : s.order!.terms.outKind === 0), "ticket");
        const free = await this.#reserve(ticket, hex(digestBytes(s.nf1)), base58.encode(to!));
        try {
          return await relayer.submit(rest);
        } finally {
          free();
        }
      },
    };
  }
  /** A fresh wallet was issued with a ticket and is empty again: a new ticket instead of the redeemed one, also blindly. Once per ticket. */
  giveBack = async (x: any): Promise<Signed | null> => {
    need(x && typeof x === "object" && typeof x.wallet === "string" && x.wallet.length <= 44, "format");
    const blinded = bytes(x.blinded, 32), signature = bytes(x.signature, 64), epoch = this.#epoch(), mark = hex(blinded);
    need(x.epoch === epoch, "ticket expired");
    let owner: Uint8Array;
    try {
      owner = base58.decode(x.wallet);
    } catch {
      throw new Rejected("format");
    }
    need(owner.length === 32 && ed25519.verify(signature, returnMessage(epoch, blinded), owner), "signature");
    const rows = this.#db.prepare("SELECT * FROM tickets WHERE wallet = ? AND epoch = ?").all(x.wallet, epoch) as unknown as Row[];
    let r = rows.find((t) => t.returned === mark);
    if (!r) {
      for (const t of rows) if (!t.returned && (await this.#landed(t.nf1))) r = t;
      need(r, "ticket was not used for this wallet");
      // Our node may lag behind the node of the user: not an error, the account asks again in a few seconds.
      if ((await this.#o.chain.balance(x.wallet)) !== 0n) return null;
    }
    let out;
    try {
      out = ticketSuite(epoch).blindEvaluate(this.#o.key.secret, blinded);
    } catch {
      throw new Rejected("format");
    }
    // While we waited for the network, the same ticket could have come back with another request.
    const done = this.#db.prepare("UPDATE tickets SET returned = ?1 WHERE nonce = ?2 AND (returned IS NULL OR returned = ?1)").run(mark, r!.nonce);
    need(done.changes === 1, "ticket was already returned");
    return { evaluated: [out.evaluated], proof: out.proof };
  };
  close = () => this.#db.close();
}
