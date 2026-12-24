// Tickets for active wallets. The tier service signs them blindly (RFC 9497, POPRF, ristretto255), the relayer redeems them.
// The signer does not see the ticket, the redeemer does not know who got it. The blinding is derived from the account key with hashes: a quantum computer does not help to remove it.
// All ticket secrets are derived from the account key, so a new device gets the same tickets.
import { ed25519, ristretto255_oprf } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { AccountError, isFinal, type Account } from "./account.ts";
import { concat, hex, unhex, utf8, view } from "./bytes.ts";
import { SealedStore, decode, encode, type Store } from "./codec.ts";
import type { AccountKey, Scope } from "./keys.ts";
import type { PoolConfig } from "./solana.ts";

/** What the relayer sees. */
export interface SpentTicket {
  epoch: number;
  nonce: Uint8Array;
  mac: Uint8Array;
}
/** id never leaves the device: it carries a trace of the main wallet. */
export interface Ticket extends SpentTicket {
  id: string;
}
/** Ticket period. The longer it is, the more tickets each one hides among. */
export const TICKET_DAYS = 30;
export const epochAt = (unix: number) => Math.floor(unix / (TICKET_DAYS * 86_400));
export const ticketSuite = (epoch: number) => ristretto255_oprf.poprf(utf8(`zqash/ticket/v1/${epoch}`));
/** What a fresh wallet signs when it asks for a new ticket instead of a used one. */
export const returnMessage = (epoch: number, blinded: Uint8Array) => concat(utf8(`zqash/ticket/return/v1/${epoch}/`), blinded);

/** Ticket number: period, who asked (4 bytes of the main wallet hash, zeros for a returned one), slot. */
const makeId = (epoch: number, from: string, slot: number) => `${epoch}/${from}/${slot}`;
const RETURNED = "00000000";
const issuedTo = (wallet: string) => hex(sha256(utf8("zqash/ticket/wallet/" + wallet)).slice(0, 4));
const epochOf = (id: string) => Number(id.split("/")[0]);
export function ticketData(id: string): Uint8Array {
  const [epoch, from, slot] = id.split("/") as [string, string, string], b = new Uint8Array(8);
  view(b).setUint16(0, Number(epoch), true);
  view(b).setUint16(2, Number(slot), true);
  b.set(unhex(from), 4);
  return b;
}
export const readTicketId = (b: Uint8Array) => makeId(view(b).getUint16(0, true), hex(b.slice(4, 8)), view(b).getUint16(2, true));

export interface Signed {
  evaluated: Uint8Array[];
  proof: Uint8Array;
}
/** The tier service: knows the main wallet, never sees tickets. */
export interface TicketIssuer {
  grant(epoch: number, blinded: Uint8Array[]): Promise<Signed>;
}
/** The relayer: sees a fresh wallet it saw anyway and does not know whose it is. null: too early or not allowed. */
export interface TicketReturns {
  giveBack(x: { epoch: number; wallet: string; blinded: Uint8Array; signature: Uint8Array }): Promise<Signed | null>;
}
interface State {
  macs: Record<string, Uint8Array>;
  /** Fresh wallets that became empty by themselves, without a return to the account. */
  emptied: number[];
}
export interface TicketBookOptions {
  key: AccountKey;
  pool: PoolConfig;
  store: Store;
  /** Public ticket key, hex. Built into the site and the same for everyone: otherwise the server could mark users with different keys. */
  publicKey: string;
  lock?: <T>(name: string, f: () => Promise<T>) => Promise<T>;
  now?: () => number;
}
export class TicketBook {
  readonly #o: TicketBookOptions;
  readonly #scope: Scope;
  readonly #store: SealedStore;
  readonly #pub: Uint8Array;
  readonly #name: string;
  constructor(o: TicketBookOptions) {
    this.#o = o;
    this.#scope = { cluster: o.pool.cluster, pool: o.pool.pool.toBytes() };
    this.#name = o.key.storageName(this.#scope);
    this.#store = new SealedStore(o.store, o.key.storageKey(this.#scope), this.#name);
    this.#pub = unhex(o.publicKey);
  }
  epoch = () => epochAt((this.#o.now ?? (() => Date.now() / 1000))());

  /** Takes all tickets of the tier at once. Call it on sign-in and tier change, not on issue: otherwise the issuance time would match the redemption. */
  collect(issuer: TicketIssuer, wallet: string, limit: number): Promise<void> {
    return this.#change(async (s) => {
      const epoch = this.epoch(), from = issuedTo(wallet);
      const ids = Array.from({ length: limit }, (_, i) => makeId(epoch, from, i)).filter((id) => !s.macs[id]);
      if (ids.length) await this.#sign(s, epoch, ids, (b) => issuer.grant(epoch, b));
    });
  }
  /** How many tickets of this tier are not taken yet. 0: no need to sign in. */
  async missing(wallet: string, limit: number): Promise<number> {
    const s = await this.#load(), epoch = this.epoch(), from = issuedTo(wallet);
    return Array.from({ length: limit }, (_, i) => makeId(epoch, from, i)).filter((id) => !s.macs[id]).length;
  }
  /** New tickets for those whose wallets were returned or became empty. Balances are requested one by one so the node does not see the list. */
  recover(account: Account, returns: TicketReturns, balance: (address: string) => Promise<bigint>): Promise<void> {
    return this.#change(async (s) => {
      const epoch = this.epoch();
      for (const w of this.#open(account, s)) if (w.funded && (await balance(w.address)) === 0n) s.emptied.push(w.index);
      const open = new Set(this.#open(account, s).map((w) => w.index));
      for (const w of account.wallets) {
        const id = makeId(epoch, RETURNED, w.index);
        if (open.has(w.index) || !w.ticket || epochOf(w.ticket) !== epoch || s.macs[id] || w.index > 0xffff) continue;
        await this.#sign(s, epoch, [id], ([blinded]) => {
          const signature = ed25519.sign(returnMessage(epoch, blinded!), account.walletKey(w.index).secretKey.slice(0, 32));
          return returns.giveBack({ epoch, wallet: w.address, blinded: blinded!, signature });
        });
      }
    });
  }
  /** A ticket for a new wallet. wallet-limit: there are already as many active ones as the tier gives. */
  async take(account: Account, limit: number): Promise<Ticket> {
    const s = await this.#load(), epoch = this.epoch(), { active, free } = this.#count(account, s, epoch);
    if (active >= limit) throw new AccountError("wallet-limit");
    if (!free.length) throw new AccountError("no-ticket");
    const id = free[Math.floor(Math.random() * free.length)]!;
    return { id, epoch, nonce: this.#nonce(id), mac: s.macs[id]! };
  }
  async status(account: Account) {
    const { active, free } = this.#count(account, await this.#load(), this.epoch());
    return { active, tickets: free.length };
  }

  #count(account: Account, s: State, epoch: number) {
    const issues = account.operations.flatMap((o) => (o.kind === "issue" ? [o] : []));
    const used = new Set([...account.wallets.map((w) => w.ticket), ...issues.filter((o) => o.state !== "cancelled" || o.error?.startsWith("ticket")).map((o) => o.ticket?.id)]);
    const landed = new Set(account.wallets.map((w) => w.index));
    return {
      active: this.#open(account, s).length + issues.filter((o) => !isFinal(o) && !landed.has(o.walletIndex!)).length,
      free: Object.keys(s.macs).filter((id) => epochOf(id) === epoch && !used.has(id)),
    };
  }
  /** Wallets still in use. The order was refunded: the wallet never received money. */
  #open(account: Account, s: State) {
    const over = new Set(s.emptied);
    for (const h of account.history) if (h.walletIndex !== undefined && (h.type === "return" || h.order?.status === "refunded")) over.add(h.walletIndex);
    return account.wallets.filter((w) => !over.has(w.index));
  }
  #nonce = (id: string) => this.#o.key.ticketSecret(this.#scope, "nonce", id, 32);
  async #sign(s: State, epoch: number, ids: string[], ask: (blinded: Uint8Array[]) => Promise<Signed | null>) {
    const suite = ticketSuite(epoch);
    const items = ids.map((id) => {
      const input = this.#nonce(id);
      return { input, ...suite.blind(input, this.#pub, (n = 32) => this.#o.key.ticketSecret(this.#scope, "blind", id, n)) };
    });
    const r = await ask(items.map((i) => i.blinded));
    if (!r) return;
    if (r.evaluated.length !== items.length) throw new Error("tickets: wrong answer");
    // Here we also check that it was signed with the very key everyone has.
    const macs = suite.finalizeBatch(items.map((i, n) => ({ input: i.input, blind: i.blind, blinded: i.blinded, evaluated: r.evaluated[n]! })), r.proof, items[0]!.tweakedKey);
    ids.forEach((id, i) => (s.macs[id] = macs[i]!));
  }
  async #load(): Promise<State> {
    const b = await this.#store.get("tickets");
    return b ? decode<State>(b) : { macs: {}, emptied: [] };
  }
  #change(f: (s: State) => Promise<void>): Promise<void> {
    const run = async () => {
      const s = await this.#load(), epoch = this.epoch();
      for (const id of Object.keys(s.macs)) if (epochOf(id) < epoch) delete s.macs[id];
      try {
        await f(s);
      } finally {
        await this.#store.put({ tickets: encode(s) });
      }
    };
    return this.#o.lock ? this.#o.lock(this.#name + "/tickets", run) : run();
  }
}
