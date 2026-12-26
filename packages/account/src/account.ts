import { PublicKey, Transaction } from "@solana/web3.js";
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { ZERO, digestBytes, hex, randomBytes, type Digest, P, view } from "./bytes.ts";
import { BAG_SPACE, HIDE_UNITS, addBagIx, bagAddress, bagRules, coinAccount, hideIx, plainCoin, readBag } from "./bags.ts";
import { SealedStore, decode, encode, type Store } from "./codec.ts";
import { dropAddress, dropRho } from "./drops.ts";
import type { LimitTerms, OrderTerms } from "./events.ts";
import { AccountKey, cancelSecret, importKeyFile, type FreshWallet, type Scope } from "./keys.ts";
import { Scanner, emptyLedger, strangers, type CoinCrowd, type Fact, type Ledger, type Limit, type OwnNote } from "./ledger.ts";
import { MAX_ORDER_LIFE, MAX_PARTS, limitTargets, makeLimit, type LimitPart, type LimitSecret } from "./limits.ts";
import { NoteKind, SOL, commitment, deriveNote, encryptNote, nullifier, randomNoteNumber } from "./note.ts";
import type { MainWallet, Ports, QueuePlace } from "./ports.ts";
import { CLOSE_BATCH, DEPOSIT_UNITS, budgetIxs, depositIx, mintOf, networkFee, planSweep, splitDeposit, transaction, type PoolConfig, type SweepPlan } from "./solana.ts";
import { Action, type Statement, type Witness, type WitnessInput } from "./statement.ts";
import { ticketData, type Ticket } from "./tickets.ts";
import { DEPTH, Tree } from "./tree.ts";
import type { HeldNote } from "./hold.ts";
import { BAGS, FIRST_WIDE, ORDERS, SUPPLY } from "./wide.ts";

/** Deposit and return: planned, signing, signed, done. */
export interface DepositOp {
  id: string;
  /** hide: a coin from a fresh wallet */
  kind: "deposit" | "return" | "hide";
  state: "planned" | "signing" | "signed" | "done" | "cancelled";
  asset: number;
  from: string;
  walletIndex?: number;
  /** null: the whole balance */
  want: bigint | null;
  /** a coin: its number is known only after it is in the pool */
  mint?: string;
  /** operations that must end before this one */
  after?: string[];
  /** the operation that brings SOL for the fees to the wallet */
  topup?: string;
  /** The tier fee the user saw. Absent: the regular pool fee. */
  feeBps?: number;
  /** one note number for all attempts: this is how we recognize our deposit in the pool */
  number: bigint;
  burn: string[];
  tx?: { raw?: Uint8Array; signature?: string; lastValidBlockHeight: number };
  amount?: bigint;
  kept?: { mint: string; amount: bigint }[];
  failures: number;
  error?: string;
  createdAt: number;
  signature?: string;
}
/** Issue, withdrawal, swap inside the account and merging of notes:
 *  waiting, planned, proved, sent, [ordered], done. A swap may end as refunded: the money is back in the account. */
export interface SpendOp {
  id: string;
  /** take: a coin to a fresh wallet, always next to an issue that brings SOL there and pays the relayer for both. topup: SOL for fees.
   *  limit: a dark order, always next to a fee: a hidden transfer that pays for it. */
  kind: "issue" | "withdraw" | "convert" | "merge" | "take" | "topup" | "limit" | "fee";
  state: "waiting" | "planned" | "proved" | "sent" | "ordered" | "done" | "refunded" | "cancelled" | "superseded";
  asset: number;
  amount: bigint;
  /** recipient address; convert and merge have none */
  to?: string;
  walletIndex?: number;
  /** with a swap to SOL */
  swap: boolean;
  notBefore: number;
  /** Output note numbers are assigned once. The leading one tells us our operation in the pool. */
  outs: [bigint, bigint];
  refundNumber: bigint;
  proceedsNumber: bigint;
  /** Given to a relayer at least once: the proof may still land, the inputs do not change any more. */
  submitted: boolean;
  inputs: number[];
  ticket?: Ticket;
  /** limit: what to sell and for how long, seconds */
  limit?: { parts: LimitPart[]; secret: LimitSecret; life: number };
  /** issue: the coin that goes to the same wallet */
  pays?: string;
  /** take: the issue that pays for it */
  gas?: string;
  plan?: { fee: bigint; relayer: string; dummies: [Digest, Digest]; ct1: Uint8Array; ct2: Uint8Array; change: bigint; order?: { terms: OrderTerms; refundCt: Uint8Array; outCt: Uint8Array }; limit?: LimitTerms };
  statement?: Statement;
  nf1?: string;
  /** place in the relayer queue at the last look */
  queue?: QueuePlace;
  failures: number;
  error?: string;
  createdAt: number;
  signature?: string;
  amountOut?: bigint;
}
export type Op = DepositOp | SpendOp;
interface State {
  version: 1;
  backedUp: boolean;
  /** Wallet numbers taken on this device. */
  nextWallet: number;
  ledger: Ledger;
  ops: Op[];
  /** dark orders the user has cancelled, until the pool shows it */
  cancelling?: string[];
}
export class AccountError extends Error {
  readonly code: "backup-first" | "insufficient" | "too-small" | "not-cancellable" | "no-wallet" | "wrong-key" | "nothing-to-return" | "busy" | "bad-address" | "wallet-limit" | "no-ticket" | "no-gas" | "coin" | "coins-off" | "orders-off" | "order-terms" | "low-sol" | "low-token";
  constructor(code: AccountError["code"]) {
    super(code);
    this.code = code;
  }
}
const FINAL = new Set(["done", "refunded", "cancelled", "superseded"]);
export const isFinal = (o: Op) => FINAL.has(o.state);
/** SOL that comes together with a coin: enough to sell it. */
export const TAKE_GAS = 10_000_000n;
/** SOL sent to a wallet that has a coin and nothing for the fees. */
const TOPUP = 5_000_000n;
/** Less than this the pool does not take in. */
const MIN_SOL_IN = 1_000_000n;
export interface CoinHolding extends Omit<CoinCrowd, "others" | "held"> {
  asset: number;
  total: bigint;
  available: bigint;
  /** One operation spends two notes, coins are not merged: no more than this at once. */
  max: bigint;
  /** different wallets of other people that hid this coin, up to CROWD. 0 when they have taken all of it out */
  others: number;
}
const isSpend = (o: Op): o is SpendOp => "outs" in o;
/** Order deadline counted from the scheduled issue time. The program does not accept more than an hour. */
const ORDER_LIFETIME = 900;
const REFUND_GRACE = 15;
/** An empty Solana address does not accept less (rent). With a margin for localnet. */
export const MIN_SOL_OUT = 1_000_000n;
/** After this many rejections we wait for the user so as not to burn fees. */
const MAX_FAILURES = 3;

export interface AccountOptions {
  key: AccountKey;
  pool: PoolConfig;
  store: Store;
  ports: Ports;
  lock?: <T>(name: string, f: () => Promise<T>) => Promise<T>;
  /** unix, seconds */
  now?: () => number;
  /** pool deposit fee, in hundredths of a percent */
  depositFeeBps?: number;
}

/** Coins in the account. Apart from the class: a site built without them does not even have these names. */
export let coins: {
  /** Every coin of the pool by its number. */
  known(a: Account): Readonly<Record<number, CoinCrowd>>;
  /** The same number as `others` in the list, for a coin that is not in the account too. */
  strangers(a: Account, asset: number): number;
  /** Coins in the account and how well each of them hides. */
  list(a: Account): CoinHolding[];
  /** A coin to a new wallet, with SOL for selling it there. Two requests to the relayer, both can be left with it: the tab may close. Returns the issue. */
  takeOut(a: Account, asset: number, amount: bigint, delay?: number, ticket?: Ticket): Promise<string>;
  /** A coin from the main wallet straight into the account. The wallet, the coin and the amount are public. */
  hideFrom(a: Account, mint: string, amount: bigint, from: string): Promise<string>;
  /** Every note of a coin that was ever here, with its secrets: for proofs of holding (hold.ts). */
  notes(a: Account, asset: number): (HeldNote & { spent: boolean })[];
};
export interface LimitView extends Limit {
  /** Cancel was chosen, the pool does not show it yet. */
  cancelling: boolean;
}
/** Dark orders, in the same way. */
export let limits: {
  /** Every order of this account, the newest ahead. */
  list(a: Account): LimitView[];
  /** Sells hidden coins at a price. The tab may close as soon as the relayer has it. worth: what they are worth now. */
  place(a: Account, asset: number, parts: LimitPart[], life: number, worth: bigint): Promise<string>;
  /** Safe to repeat. What was sold before the cancel stays sold. */
  cancel(a: Account, nf1: string): Promise<void>;
};
/**
 * The account. One rule for all operations: write down what we are about to do, then do it.
 * Only the public pool data decides whether a step went through, so any step can be repeated:
 * the nullifier does not let a spend through twice, a deposit is recognized by its note number.
 */
export class Account {
  readonly #o: AccountOptions;
  readonly #scope: Scope;
  readonly #store: SealedStore;
  readonly #scanner: Scanner;
  readonly #cipher: Uint8Array;
  readonly #name: string;
  #s!: State;
  #tree = new Tree();
  #main: MainWallet | null = null;
  #hurrying = new Map<string, Promise<void>>();

  static {
    if (BAGS) coins = {
      known: (a) => a.#s.ledger.coins ?? {},
      strangers: (a, asset) => strangers(a.#s.ledger, asset),
      list(a) {
        const taken = a.#reserved();
        return Object.entries(a.#s.ledger.coins ?? {}).flatMap(([k, { held: _, ...c }]) => {
          const asset = Number(k), b = a.balance(asset);
          if (!b.total) return [];
          const free = a.#unspent(asset).filter((n) => !taken.has(n.index)).map((n) => n.amount).sort((x, y) => (x < y ? 1 : -1));
          return [{ ...c, asset, ...b, max: (free[0] ?? 0n) + (free[1] ?? 0n), others: strangers(a.#s.ledger, asset) }];
        });
      },
      hideFrom: (a, mint, amount, from) => a.#add(() => {
        if (!a.#s.backedUp) throw new AccountError("backup-first");
        if (amount <= 0n) throw new AccountError("too-small");
        return a.#depositOp({ kind: "hide", asset: 0, from, want: amount, mint });
      }),
      notes: (a, asset) => a.#s.ledger.notes.filter((n) => n.asset === asset).map((n) => ({ ...a.#secrets(n), amount: n.amount, index: n.index, spent: n.spent })),
      async takeOut(a, asset, amount, delay = 0, ticket) {
        const { take } = await a.#o.ports.relay.info();
        if (take === undefined) throw new AccountError("coins-off");
        return a.#add(() => {
          const coin = coins.list(a).find((c) => c.asset === asset);
          // The earlier one has not chosen its notes yet: together they could want more than there is, and SOL would go out without a coin.
          if (!coin || amount > coin.max || a.#s.ops.some((o) => (o.kind === "take" || (ORDERS && o.kind === "limit")) && o.asset === asset && !isFinal(o) && !o.inputs.length)) throw new AccountError("insufficient");
          if (a.balance(SOL).available < TAKE_GAS + take) throw new AccountError("no-gas");
          const walletIndex = a.#newWallet(), to = a.walletKey(walletIndex).address;
          const issue = a.#spendOp({ kind: "issue", asset: SOL, amount: TAKE_GAS, to, walletIndex, swap: false, ...(ticket && { ticket }) }, delay);
          const out = a.#spendOp({ kind: "take", asset, amount, to, walletIndex, swap: false }, delay);
          out.gas = issue.id;
          issue.pays = out.id;
          return [issue, out];
        }, 0);
      },
    };
  }
  static {
    if (ORDERS) limits = {
      list: (a) => (a.#s.ledger.limits ?? []).map((o) => ({ ...o, cancelling: o.state === "open" && !!a.#s.cancelling?.includes(o.nf1) })).reverse(),
      async place(a, asset, parts, life, worth) {
        const { order } = await a.#o.ports.relay.info(), amount = parts.reduce((x, p) => x + p.amount, 0n);
        if (!order) throw new AccountError("orders-off");
        if (!parts.length || parts.length > MAX_PARTS || parts.some((p) => p.amount <= 0n || p.minOut < order.min) || life < 600 || life > MAX_ORDER_LIFE) throw new AccountError("order-terms");
        return a.#add(() => {
          const coin = coins.list(a).find((c) => c.asset === asset);
          if (!coin || amount > coin.max || a.#s.ops.some((o) => (o.kind === "take" || o.kind === "limit") && o.asset === asset && !isFinal(o) && !(o as SpendOp).inputs.length)) throw new AccountError("insufficient");
          if (a.balance(SOL).available < order.fee) throw new AccountError("no-gas");
          const pay = a.#spendOp({ kind: "fee", asset: SOL, amount: 0n, swap: false }, 0), sell = a.#spendOp({ kind: "limit", asset, amount, swap: false }, 0);
          sell.limit = { parts, life, secret: { number: randomNoteNumber(), minOuts: parts.map((p) => p.minOut), worth } };
          sell.gas = pay.id;
          pay.pays = sell.id;
          return [pay, sell];
        }, 0);
      },
      async cancel(a, nf1) {
        const o = a.#s.ledger.limits?.find((x) => x.nf1 === nf1);
        if (o?.state !== "open") throw new AccountError("not-cancellable");
        // Before the lock: a step may hold it for a long time, and the user may close the tab right after the click.
        const sent = a.#sendCancel(o);
        await a.#locked(async () => {
          a.#s.cancelling = [...new Set([...(a.#s.cancelling ?? []), nf1])];
          await a.#save();
        });
        await sent;
      },
    };
  }
  #sharedAt = 0;
  #sendCancel(o: Limit) {
    return this.#o.ports.relay.limits?.cancel(o.nf1, cancelSecret(this.#o.key, this.#scope, o.number)).catch((e) => { if (e?.name === "Crash") throw e; });
  }
  /** Cancels go again until the pool shows them, and lost targets are given to the filler once more. */
  async #tend() {
    const open = this.#s.ledger.limits?.filter((o) => o.state === "open") ?? [], port = this.#o.ports.relay.limits, going = this.#s.cancelling?.filter((x) => open.some((o) => o.nf1 === x)) ?? [];
    if (going.length !== (this.#s.cancelling?.length ?? 0)) {
      this.#s.cancelling = going;
      await this.#save();
    }
    if (!open.length || !port) return;
    for (const o of open) if (going.includes(o.nf1)) await this.#sendCancel(o);
    if (this.#now() - this.#sharedAt < 60) return;
    this.#sharedAt = this.#now();
    const known = await port.watched();
    for (const o of open) if (!known.includes(o.nf1) && !going.includes(o.nf1) && this.#now() - o.time > 90) await port.share(o.nf1, limitTargets(this.#o.key, this.#scope, { number: o.number, minOuts: o.parts.map((p) => p.minOut), worth: o.worth }));
  }
  private constructor(o: AccountOptions) {
    this.#o = o;
    this.#scope = { cluster: o.pool.cluster, pool: o.pool.pool.toBytes() };
    this.#name = o.key.storageName(this.#scope);
    this.#store = new SealedStore(o.store, o.key.storageKey(this.#scope), this.#name);
    this.#scanner = new Scanner(o.key, this.#scope);
    this.#cipher = o.key.noteCipherKey(this.#scope);
  }
  /** restored: the key came from a file, so the user already has a copy. */
  static async open(o: AccountOptions, restored = false): Promise<Account> {
    const a = new Account(o);
    await a.#locked(async () => {
      if (restored && !a.#s.backedUp) {
        a.#s.backedUp = true;
        await a.#save();
      }
    });
    return a;
  }

  // Reading
  get backedUp() {
    return this.#s.backedUp;
  }
  get history() {
    return [...this.#s.ledger.history].reverse();
  }
  get wallets() {
    return this.#s.ledger.wallets.map((w) => ({ ...w }));
  }
  get operations(): readonly Op[] {
    return this.#s.ops;
  }
  /** total: everything in the account. available: not taken by running operations. */
  balance(asset: number) {
    const sum = (n: OwnNote[]) => n.reduce((a, x) => a + x.amount, 0n);
    const mine = this.#unspent(asset);
    return { total: sum(mine), available: sum(mine.filter((n) => !this.#reserved().has(n.index))) };
  }
  /** Where others can send money into this account (drops.ts). */
  get dropAddress(): string {
    return dropAddress(this.#o.key, this.#scope);
  }
  /** The address for drops of hidden $ZQASH. Whoever has both can not tell that they are of one account. */
  get darkDropAddress(): string {
    return dropAddress(this.#o.key, this.#scope, 1);
  }
  walletKey(index: number): FreshWallet {
    return this.#o.key.wallet(this.#scope.cluster, index);
  }

  // Commands: they only record an intention, tick carries it out
  /** The user picked the saved file: check that it is the key of this very account. */
  async confirmBackup(file: string, password?: string) {
    if (importKeyFile(file, password).toString() !== this.#o.key.toString()) throw new AccountError("wrong-key");
    await this.#locked(async () => {
      this.#s.backedUp = true;
      await this.#save();
    });
  }
  /** feeBps: the tier fee. Below the regular one it needs a signature from the discount port, without it the operation does not start. */
  deposit(asset: number, amount: bigint, from: string, feeBps?: number) {
    return this.#add(() => {
      if (!this.#s.backedUp) throw new AccountError("backup-first");
      if (amount <= 0n) throw new AccountError("too-small");
      return this.#depositOp({ kind: "deposit", asset, from, want: amount, ...(feeBps !== undefined && { feeBps }) });
    });
  }
  /** All SOL from an issued wallet back into the account. burn: mints whose dust the user agreed to burn. hide: coins that go into the account unsold, before the SOL. */
  sendBack(walletIndex: number, burn: string[] = [], hide: string[] = []) {
    return this.#add(() => {
      const w = this.#s.ledger.wallets.find((x) => x.index === walletIndex);
      if (!w) throw new AccountError("no-wallet");
      if (this.#s.ops.some((o) => o.kind === "return" && o.walletIndex === walletIndex && !isFinal(o))) throw new AccountError("busy");
      const list = BAGS ? hide.map((mint) => this.#depositOp({ kind: "hide", asset: 0, from: w.address, walletIndex, want: null, mint })) : [];
      return [...list, this.#depositOp({ kind: "return", asset: SOL, from: w.address, walletIndex, want: null, burn, ...(list.length && { after: list.map((c) => c.id) }) })];
    });
  }
  /** A new wallet. Directly from SOL, from any other asset with a swap: the wallet always receives SOL. */
  issue(asset: number, amount: bigint, delay = 0, ticket?: Ticket) {
    return this.#add(() => {
      const index = this.#newWallet();
      return this.#spendOp({ kind: "issue", asset, amount, to: this.walletKey(index).address, walletIndex: index, swap: asset !== SOL, ...(ticket && { ticket }) }, delay);
    });
  }
  /** swap: withdraw ZEC in the form of SOL. */
  withdraw(asset: number, amount: bigint, to: string, o: { swap?: boolean; delay?: number } = {}) {
    return this.#add(() => {
      try {
        new PublicKey(to);
      } catch {
        throw new AccountError("bad-address");
      }
      return this.#spendOp({ kind: "withdraw", asset, amount, to, swap: asset !== SOL && !!o.swap }, o.delay ?? 0);
    });
  }
  /** ZEC to SOL inside the account. */
  convert(asset: number, amount: bigint) {
    return this.#add(() => this.#spendOp({ kind: "convert", asset, amount, swap: true }, 0));
  }
  /** No more than this can be withdrawn at once: every merge of notes also costs a relayer fee. */
  async maxSpend(asset: number): Promise<bigint> {
    const fee = (await this.#o.ports.relay.info()).fee[asset] ?? 0n;
    const taken = this.#reserved();
    const a = this.#unspent(asset).filter((n) => !taken.has(n.index) && n.amount > fee).map((n) => n.amount);
    const v = a.reduce((x, y) => x + y, 0n) - fee * BigInt(Math.max(1, a.length - 1));
    return v > 0n ? v : 0n;
  }
  /** Try again an operation that stopped after several network rejections. */
  async retry(id: string) {
    await this.#locked(async () => {
      for (const o of this.#pair(id)) Object.assign(o, { failures: 0, error: undefined });
      await this.#save();
    });
  }
  /** It can be cancelled while the relayer does not hold the proof and the deposit is not signed. */
  async cancel(id: string) {
    await this.#locked(async () => {
      const live = this.#pair(id).filter((x) => !isFinal(x));
      if (!live.length || live.some((o) => (isSpend(o) ? o.submitted && o.state !== "waiting" : o.state !== "planned"))) throw new AccountError("not-cancellable");
      for (const o of live) o.state = "cancelled";
      await this.#save(Object.fromEntries(live.map((o) => ["proof/" + o.id, null])));
    });
  }
  /** The Now button: do not wait for the delay. Safe to repeat. Resolves once the choice is recorded in the account. */
  hurry(id: string): Promise<void> {
    const p = this.#hurrying.get(id) ?? Promise.all((this.#s.ops.some((x) => x.id === id) ? this.#pair(id) : []).map((x) => this.#hurry(x.id))).then(() => {}).finally(() => this.#hurrying.delete(id));
    this.#hurrying.set(id, p);
    return p;
  }
  /** Now was chosen and the relayer has not confirmed it yet. */
  hurrying = (id: string) => this.#hurrying.has(id);
  async #hurry(id: string) {
    const waits = (o: Op | undefined): o is SpendOp => !!o && isSpend(o) && !isFinal(o) && o.state !== "ordered" && o.notBefore > 0;
    const o = this.#s.ops.find((x) => x.id === id);
    if (!waits(o)) return;
    // Before the lock: a step that waits for a slow relayer may hold it for a long time. The short request leaves at once.
    const s = o.submitted && o.statement ? await this.#o.ports.relay.hurry(hex(digestBytes(o.statement.nf1))).catch((e) => { if (e?.name === "Crash") throw e; }) : undefined;
    const heard = s?.state === "queued" || s?.state === "sent";
    await this.#locked(async () => {
      const o = this.#s.ops.find((x) => x.id === id);
      if (!waits(o)) return;
      o.notBefore = 0;
      // The relayer did not confirm: the whole request goes again. By nf1 it is the same request, not a second one.
      if (o.state === "sent" && !heard) o.state = "proved";
      await this.#save();
    });
  }

  /**
   * Moves all operations as far as possible and returns whether unfinished ones remain.
   * Call it on open and then by timer. main is needed only for deposits from the main wallet.
   */
  async tick(main: MainWallet | null = null): Promise<boolean> {
    return this.#locked(async () => {
      this.#main = main;
      await this.#sync();
      for (let i = 0; i < this.#s.ops.length; i++) {
        const o = this.#s.ops[i]!;
        for (let guard = 0; !isFinal(o) && guard < 12; guard++) {
          const was = o.state;
          try {
            await (isSpend(o) ? this.#spend(o) : this.#fund(o));
          } catch (e) {
            if (!(e instanceof Error) || e.name === "Crash") throw e;
            o.error = e.message;
            if (!isSpend(o)) o.failures++;
            await this.#save();
            break;
          }
          if (o.state === was) break;
        }
      }
      if (ORDERS) await this.#tend().catch((e) => { if (e?.name === "Crash") throw e; });
      return this.#s.ops.some((o) => !isFinal(o)) || (ORDERS && !!this.#s.cancelling?.length);
    });
  }

  // State
  #locked<T>(f: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.#load();
      return f();
    };
    return this.#o.lock ? this.#o.lock(this.#name, run) : run();
  }
  async #load() {
    const b = await this.#store.get("state");
    const s: State = b ? decode<State>(b) : { version: 1, backedUp: false, nextWallet: 0, ledger: emptyLedger(), ops: [] };
    // Leaves are written together with the state. The in-memory tree is reused if it is from the same point.
    if (this.#tree.size !== s.ledger.leaves) {
      const l = await this.#store.get("leaves");
      this.#tree = l ? Tree.fromBytes(l, s.ledger.leaves) : new Tree();
      if (this.#tree.size !== s.ledger.leaves) throw new Error("storage is damaged: restore the account from the key file");
    }
    this.#s = s;
  }
  #save(extra: Record<string, Uint8Array | null> = {}) {
    return this.#store.put({ state: encode(this.#s), ...extra });
  }
  #op(id: string): Op {
    const o = this.#s.ops.find((x) => x.id === id);
    if (!o) throw new Error("no such operation");
    return o;
  }
  /** An operation and the one that goes along with it: the user sees them as one. */
  #pair(id: string): Op[] {
    const o = this.#op(id), others = isSpend(o) ? (o.pays ?? o.gas ?? []) : (o.after ?? []);
    return [o, ...[others].flat().map((x) => this.#op(x))];
  }
  /** Several operations are recorded together or not at all. Returns the id of one of them, by default of the last. */
  async #add(make: () => Op | Op[], which = -1): Promise<string> {
    return this.#locked(async () => {
      const list = [make()].flat();
      this.#s.ops.push(...list);
      await this.#save();
      return list.at(which)!.id;
    });
  }
  #newWallet() {
    const index = Math.max(this.#s.nextWallet, ...this.#s.ledger.wallets.map((w) => w.index + 1));
    this.#s.nextWallet = index + 1;
    return index;
  }
  #now = () => (this.#o.now ?? (() => Math.floor(Date.now() / 1000)))();
  #base = () => ({ id: hex(randomBytes(8)), failures: 0, createdAt: this.#now() });
  #depositOp(o: { kind: DepositOp["kind"]; asset: number; from: string; want: bigint | null; feeBps?: number; walletIndex?: number; burn?: string[]; mint?: string; after?: string[] }): DepositOp {
    return { ...this.#base(), burn: [], ...o, state: "planned", number: randomNoteNumber() };
  }
  #spendOp(o: Pick<SpendOp, "kind" | "asset" | "amount" | "to" | "walletIndex" | "swap" | "ticket">, delay: number): SpendOp {
    if (o.kind !== "merge" && !(ORDERS && o.kind === "fee") && o.amount < (o.asset === SOL ? MIN_SOL_OUT : 1n)) throw new AccountError("too-small");
    if (o.kind !== "merge" && this.balance(o.asset).available < o.amount) throw new AccountError("insufficient");
    return {
      ...this.#base(), ...o, state: "waiting", submitted: false, inputs: [], notBefore: delay > 0 ? this.#now() + delay : 0,
      outs: [randomNoteNumber(), randomNoteNumber()], refundNumber: randomNoteNumber(), proceedsNumber: randomNoteNumber(),
    };
  }
  #unspent = (asset: number) => this.#s.ledger.notes.filter((n) => !n.spent && n.asset === asset);
  #reserved = () => new Set(this.#s.ops.flatMap((o) => (isSpend(o) && !isFinal(o) ? o.inputs : [])));

  async #sync() {
    // An older version of the site read a part of the events and could not see drops in them: we read everything once more.
    // The same about coins and dark orders.
    const again = this.#s.ledger.dropCursor !== this.#s.ledger.cursor || (BAGS && (this.#s.ledger.coinCursor !== this.#s.ledger.cursor || this.#s.ledger.heldCursor !== this.#s.ledger.cursor) && this.#s.ledger.cursor > 0) || (ORDERS && this.#s.ledger.limitCursor !== this.#s.ledger.cursor && this.#s.ledger.cursor > 0) || (SUPPLY && this.#s.ledger.darkCursor !== this.#s.ledger.cursor && this.#s.ledger.cursor > 0);
    const events = await this.#o.ports.feed.events(again ? 0 : this.#s.ledger.cursor);
    if (!events.length || (again && events.length < this.#s.ledger.cursor)) return;
    let facts: Fact[];
    try {
      if (again) [this.#s.ledger, this.#tree] = [emptyLedger(), new Tree()];
      facts = this.#scanner.apply(this.#s.ledger, this.#tree, events);
    } catch (e) {
      // The data did not match: drop the half that was applied and go back to the saved state.
      this.#tree = new Tree();
      await this.#load();
      throw e;
    }
    for (const f of facts) this.#settleFact(f);
    // The input of the operation was spent by another operation (a second device). Not sent yet: pick other notes.
    for (const o of this.#s.ops) {
      if (!isSpend(o) || isFinal(o) || o.state === "ordered" || !o.inputs.length) continue;
      if (!o.inputs.some((i) => this.#s.ledger.notes.find((n) => n.index === i)?.spent)) continue;
      if (o.submitted) o.state = "superseded";
      else Object.assign(o, { state: "waiting", inputs: [], plan: undefined, statement: undefined });
    }
    await this.#save({ leaves: this.#tree.toBytes() });
  }
  /** The only place where an operation is declared complete. */
  #settleFact(f: Fact) {
    for (const o of this.#s.ops) {
      if (f.type === "deposited" && !isSpend(o) && o.number === f.number) Object.assign(o, { state: "done", asset: f.asset, amount: f.amount, signature: f.signature, error: undefined });
      if (!isSpend(o)) continue;
      if (f.type === "landed" && f.change === o.outs[0]) Object.assign(o, { state: o.swap ? "ordered" : "done", nf1: f.nf[0], signature: f.signature, error: undefined });
      if (f.type === "settled" && f.nf1 === o.nf1) Object.assign(o, { state: "done", signature: f.signature, amountOut: f.amountOut });
      if (f.type === "refunded" && f.nf1 === o.nf1) Object.assign(o, { state: "refunded", signature: f.signature });
    }
  }

  // Deposit and return
  async #fund(o: DepositOp) {
    const { chain } = this.#o.ports;
    if (o.state === "planned") {
      if (o.failures >= MAX_FAILURES || o.after?.some((id) => this.#s.ops.some((x) => x.id === id && !isFinal(x)))) return;
      const fresh = o.walletIndex === undefined ? null : this.walletKey(o.walletIndex);
      if (!fresh && this.#main?.address !== o.from) return;
      const from = new PublicKey(o.from), micro = await chain.priority();
      const coin = BAGS && o.mint ? await this.#hide(o, from, micro) : undefined;
      if (coin === null) return;
      if (fresh && !coin) await this.#sweepTokens(o, from, fresh, micro);
      const bps = this.#o.depositFeeBps ?? 0;
      // A fresh wallet always pays the regular fee: the tier service must not learn about it.
      const lower = !fresh && o.feeBps !== undefined && o.feeBps < bps;
      let amount: bigint, fee = 0n;
      if (coin) amount = coin.amount;
      else if (o.want === null) {
        const left = (await chain.balance(o.from)) - networkFee(DEPOSIT_UNITS, micro);
        // The coins are in, and too little SOL is left to go after them.
        if (o.after && left < MIN_SOL_IN * 2n) {
          Object.assign(o, { state: "done", amount: 0n, error: undefined });
          return this.#save();
        }
        if (left <= 0n) throw new AccountError("nothing-to-return");
        ({ amount, fee } = splitDeposit(left, bps));
      } else {
        amount = o.want;
        fee = (amount * BigInt(lower ? o.feeBps! : bps) + 9_999n) / 10_000n;
      }
      const { partial } = deriveNote(this.#o.key, this.#scope, o.number);
      const ct = encryptNote(this.#cipher, { asset: o.asset, kind: NoteKind.deposit, tag: (o.walletIndex ?? -1) + 1, amount, number: o.number });
      const bh = await chain.blockhash();
      const tx = transaction(from, bh, coin ? [...budgetIxs(HIDE_UNITS, micro), ...coin.ixs(partial, ct)] : [...budgetIxs(DEPOSIT_UNITS, micro), depositIx(this.#o.pool, { from, asset: o.asset, amount, fee, partial, ct, ...(lower && { feeSigner: new PublicKey(await this.#discount().signer()) }) })]);
      if (lower) await this.#cosign(tx);
      // Before the wallet window: the wallet may send the transaction itself, and the tab may close before the answer.
      Object.assign(o, { state: "signing", amount, tx: { lastValidBlockHeight: bh.lastValidBlockHeight }, error: undefined });
      await this.#save();
      let signed: Transaction;
      if (fresh) {
        tx.partialSign({ publicKey: from, secretKey: fresh.secretKey });
        signed = tx;
      } else {
        try {
          signed = await this.#main!.sign(tx);
        } catch (e) {
          if (e instanceof Error && e.name === "Crash") throw e;
          // Declined in the wallet window: no signature, the operation can be started again or cancelled.
          o.state = "planned";
          o.tx = undefined;
          throw e;
        }
      }
      o.tx = { raw: new Uint8Array(signed.serialize()), signature: base58.encode(signed.signature!), lastValidBlockHeight: bh.lastValidBlockHeight };
      o.state = "signed";
      await this.#save();
    }
    if (o.state !== "signing" && o.state !== "signed") return;
    // We look at the deadline BEFORE sending and before the status: once it is past, no new confirmations can appear.
    const expired = (await chain.blockHeight()) > o.tx!.lastValidBlockHeight;
    if (o.tx!.raw && !expired) await chain.send(o.tx!.raw);
    const status = o.tx!.signature ? await chain.status(o.tx!.signature) : "unknown";
    if (status === "ok") return this.#sync();
    if (status === "failed" || expired) {
      await this.#sync();
      if (isFinal(o)) return;
      if (status === "failed") o.failures++;
      Object.assign(o, { state: "planned", tx: undefined, error: status === "failed" ? "transaction failed" : undefined });
      await this.#save();
    }
  }
  /** What a coin deposit consists of. null: not now, SOL for the fees is on its way. */
  async #hide(o: DepositOp, from: PublicKey, micro: number) {
    const { ports: { chain, relay }, pool } = this.#o, mint = new PublicKey(o.mint!);
    if (o.topup) {
      const t = this.#s.ops.find((x) => x.id === o.topup);
      if (t && !isFinal(t)) return null;
      if (t?.state !== "done") o.topup = undefined;
    }
    const [p, record, m] = await chain.accounts([pool.pool, bagAddress(pool, mint), mint].map(String));
    const rules = bagRules(p!.data), coin = plainCoin(m, mint), added = readBag(record, pool);
    if (!coin) throw new AccountError("coin");
    if (!rules.open) throw new AccountError("coins-off");
    // Public nodes do not list the tokens of a wallet, and the history of a main wallet can be long: its usual account is asked for by the address.
    const usual = o.walletIndex === undefined ? coinAccount(coin, from) : null, [known] = usual ? await chain.accounts([usual.toBase58()]) : [];
    const mine = (usual && known ? [{ address: usual, data: known.data }] : await chain.tokenAccounts(o.from)).map((a) => ({ a, d: AccountLayout.decode(a.data) })).filter((x) => x.d.mint.equals(mint) && x.d.owner.equals(from)).sort((x, y) => (x.d.amount < y.d.amount ? 1 : -1))[0];
    if (!mine?.d.amount) throw new AccountError("nothing-to-return");
    const rent = async (bytes: number) => BigInt(await chain.rent(bytes)), keep = await rent(0);
    const need = rules.fee + networkFee(HIDE_UNITS, micro) + keep + (added ? 0n : (await rent(BAG_SPACE[0])) + (await rent(BAG_SPACE[1])));
    if ((await chain.balance(o.from)) < need) {
      // The main wallet pays for itself: SOL from the hidden balance would connect the two.
      if (o.walletIndex === undefined) throw new AccountError("low-sol");
      // The node may not show the top-up yet.
      if (o.topup) return null;
      const amount = need + MIN_SOL_IN > TOPUP ? need + MIN_SOL_IN : TOPUP;
      if (this.balance(SOL).available < amount + ((await relay.info()).fee[SOL] ?? 0n)) throw new AccountError("no-gas");
      const t = this.#spendOp({ kind: "topup", asset: SOL, amount, to: o.from, walletIndex: o.walletIndex, swap: false }, 0);
      o.topup = t.id;
      this.#s.ops.push(t);
      await this.#save();
      return null;
    }
    const amount = o.want ?? mine.d.amount;
    if (amount > mine.d.amount) throw new AccountError("low-token");
    return { amount, ixs: (partial: Digest, ct: Uint8Array) => [...(added ? [] : [addBagIx(pool, coin, from)]), hideIx(pool, { from, source: mine.a.address, coin, amount, partial, ct })] };
  }
  #discount() {
    const d = this.#o.ports.discount;
    if (!d) throw new Error("discount is not available");
    return d;
  }
  async #cosign(tx: Transaction) {
    const d = this.#discount(), signer = new PublicKey(await d.signer());
    const signature = await d.sign(new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })));
    if (signature.length !== 64 || !ed25519.verify(signature, new Uint8Array(tx.serializeMessage()), signer.toBytes())) throw new Error("discount signature is not valid");
    tx.addSignature(signer, Buffer.from(signature));
  }
  /** Closes empty token accounts and wSOL. Safe to repeat: every time we look at what is left. */
  async #sweepTokens(o: DepositOp, owner: PublicKey, w: FreshWallet, micro: number) {
    const { chain } = this.#o.ports;
    const skip = new Set<string>();
    for (;;) {
      const plan: SweepPlan = planSweep(owner, await chain.tokenAccounts(o.from), o.burn.map((x) => new PublicKey(x)));
      o.kept = plan.keep.filter((k) => k.amount > 0n).map((k) => ({ mint: k.mint.toBase58(), amount: k.amount }));
      const batch = plan.close.filter((c) => !skip.has(c.address.toBase58())).slice(0, CLOSE_BATCH);
      if (!batch.length) return;
      const units = 40_000 * batch.length;
      if ((await chain.balance(o.from)) < networkFee(units, micro)) return;
      const bh = await chain.blockhash();
      const tx = transaction(owner, bh, [...budgetIxs(units, micro), ...batch.flatMap((c) => c.ixs)]);
      tx.partialSign({ publicKey: owner, secretKey: w.secretKey });
      const status = await this.#confirm(tx, bh.lastValidBlockHeight);
      // Not closed: the rent stays there, but this does not hold the SOL.
      if (status !== "ok") for (const c of batch) skip.add(c.address.toBase58());
    }
  }
  async #confirm(tx: Transaction, last: number) {
    const { chain } = this.#o.ports, raw = new Uint8Array(tx.serialize()), sig = base58.encode(tx.signature!);
    for (;;) {
      const expired = (await chain.blockHeight()) > last;
      if (!expired) await chain.send(raw).catch((e) => { if (e?.name === "Crash") throw e; });
      const s = await chain.status(sig);
      if (s !== "unknown" || expired) return s;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // Spends
  async #spend(o: SpendOp) {
    switch (o.state) {
      case "waiting":
        return this.#plan(o);
      case "planned":
        return this.#prove(o);
      case "proved": {
        const proof = await this.#store.get("proof/" + o.id);
        if (!proof) {
          o.state = "planned";
          return this.#save();
        }
        if (!o.submitted) {
          o.submitted = true;
          await this.#save();
        }
        await this.#o.ports.relay.submit({ statement: o.statement!, proof, notBefore: o.notBefore, ...(o.statement!.action === Action.exit && o.asset !== SOL && { owner: o.to! }), ...(BAGS && o.gas && this.#gas(o)), ...(o.ticket && { ticket: { epoch: o.ticket.epoch, nonce: o.ticket.nonce, mac: o.ticket.mac } }) });
        o.state = "sent";
        o.error = undefined;
        return this.#save();
      }
      case "sent": {
        await this.#sync();
        if ((o.state as string) !== "sent") return;
        const s = await this.#o.ports.relay.status(hex(digestBytes(o.statement!.nf1)));
        if (s.state === "unknown") o.state = "proved";
        // The ticket was not accepted: the request did not start, the money is in place. Without a cancel the account would send the same ticket forever.
        else if (s.state === "rejected" && (s.reason.startsWith("ticket") || (BAGS && (s.reason === "gas" || (ORDERS && (o.kind === "limit" || o.kind === "fee") && s.reason.startsWith("order")))))) Object.assign(o, { state: "cancelled", error: s.reason });
        else if (s.state === "rejected") Object.assign(o, { state: "waiting", failures: o.failures + 1, error: s.reason });
        else {
          if (s.queue?.ahead === o.queue?.ahead && s.queue?.wait === o.queue?.wait) return;
          o.queue = s.queue;
        }
        return this.#save();
      }
      case "ordered": {
        await this.#sync();
        if ((o.state as string) === "ordered" && this.#now() > Number(o.plan!.order!.terms.deadline) + REFUND_GRACE) await this.#o.ports.relay.refund(o.nf1!);
        return;
      }
    }
  }
  /** Two input notes. If two are not enough we merge the largest ones, this is a normal operation inside the account. */
  async #plan(o: SpendOp) {
    if (BAGS && o.gas) {
      const g = this.#op(o.gas) as SpendOp;
      // Nobody will pay for the coin: it stays in the account.
      if (!o.submitted && (g.state === "cancelled" || g.state === "superseded")) {
        o.state = "cancelled";
        return this.#save();
      }
      if (!g.submitted || !g.statement) return;
    }
    const info = await this.#o.ports.relay.info();
    if (BAGS && o.kind === "issue" && o.pays && info.take === undefined) throw new AccountError("coins-off");
    if (ORDERS && o.kind === "fee" && !info.order) throw new AccountError("orders-off");
    const fee = BAGS && o.gas ? 0n : ORDERS && o.kind === "fee" ? info.order!.fee : BAGS && o.pays ? info.take! : (info.fee[o.asset] ?? 0n);
    const byIndex = (i: number) => this.#s.ledger.notes.find((n) => n.index === i)!;
    if (!o.submitted) {
      const taken = this.#reserved();
      for (const i of o.inputs) taken.delete(i);
      const free = this.#unspent(o.asset).filter((n) => !taken.has(n.index)).sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
      const need = o.amount + fee;
      const pick = o.kind === "merge" ? free.slice(-2) : selectNotes(free, need);
      if (!pick) {
        // Hidden merging of coins would cost the relayer and pay it nothing.
        if (BAGS && o.gas) throw new AccountError("insufficient");
        const others = this.#s.ops.some((x) => x !== o && isSpend(x) && !isFinal(x) && x.asset === o.asset);
        if (free.reduce((a, n) => a + n.amount, 0n) < need) {
          if (!others) throw new AccountError("insufficient");
          return;
        }
        if (!this.#s.ops.some((x) => x.kind === "merge" && x.asset === o.asset && !isFinal(x))) {
          this.#s.ops.push(this.#spendOp({ kind: "merge", asset: o.asset, amount: 0n, swap: false }, 0));
          await this.#save();
        }
        return;
      }
      if (o.kind === "merge" && pick.length < 2) {
        o.state = "cancelled";
        return this.#save();
      }
      o.inputs = pick.map((n) => n.index);
    }
    const change = o.inputs.reduce((a, i) => a + byIndex(i).amount, 0n) - o.amount - fee;
    if (change < 0n) throw new AccountError("insufficient");
    const enc = (kind: number, amount: bigint, number: bigint, tag = 0, asset = o.asset, data?: Uint8Array) => encryptNote(this.#cipher, { asset, kind, tag, amount, number, ...(data && { data }) });
    let order;
    if (o.swap) {
      const at = Math.max(this.#now(), o.notBefore);
      const note = (n: bigint) => digestBytes(deriveNote(this.#o.key, this.#scope, n).partial);
      const terms: OrderTerms = {
        outKind: o.kind === "convert" ? 1 : 0,
        amountIn: o.amount,
        minOut: await this.#o.ports.quotes.minOut(o.amount, at - this.#now()),
        deadline: BigInt(at + ORDER_LIFETIME),
        recipient: o.kind === "convert" ? note(o.proceedsNumber) : new PublicKey(o.to!).toBytes(),
        refundPartial: note(o.refundNumber),
      };
      order = { terms, refundCt: enc(NoteKind.refund, o.amount, o.refundNumber), outCt: enc(NoteKind.proceeds, 0n, o.proceedsNumber, 0, SOL) };
    }
    const limit = ORDERS && o.limit ? makeLimit(this.#o.key, this.#scope, o.limit.parts, o.limit.secret, BigInt(this.#now() + o.limit.life)) : undefined;
    o.plan = {
      fee, relayer: info.relayer, change, order, ...(limit && { limit }),
      dummies: [randomDigest(), randomDigest()],
      ct1: enc(NoteKind.change, change, o.outs[0], (o.walletIndex ?? -1) + 1, o.asset, o.ticket && ticketData(o.ticket.id)),
      ct2: enc(NoteKind.change, 0n, o.outs[1]),
    };
    o.state = "planned";
    return this.#save();
  }
  #gas(o: SpendOp) {
    return { mint: base58.encode(this.#coin(o.asset).mint), gas: hex(digestBytes((this.#op(o.gas!) as SpendOp).statement!.nf1)), ...(ORDERS && o.limit && { targets: limitTargets(this.#o.key, this.#scope, o.limit.secret) }) };
  }
  #coin(asset: number) {
    const c = this.#s.ledger.coins?.[asset];
    if (!c) throw new Error("unknown coin");
    return c;
  }
  #secrets(n: OwnNote) {
    if (!n.drop) return this.#o.key.noteSecrets(this.#scope, n.number);
    const { sk, cipher } = this.#o.key.dropKeys(this.#scope, n.dark ? 1 : 0);
    return { sk, rho: dropRho(cipher, n.number) };
  }
  async #prove(o: SpendOp) {
    const { pool, ports, key } = this.#o, p = o.plan!;
    const fakes = p.dummies.map((sk): WitnessInput => ({ sk, rho: sk, amount: 0n, index: 0, path: Array.from({ length: DEPTH }, () => ZERO) }));
    const real = o.inputs.map((i): WitnessInput => {
      const n = this.#s.ledger.notes.find((x) => x.index === i)!;
      return { ...this.#secrets(n), amount: n.amount, index: i, path: this.#tree.path(i) };
    });
    const inputs = [real[0]!, real[1] ?? fakes[0]!] as [WitnessInput, WitnessInput];
    const outs = o.outs.map((n) => deriveNote(key, this.#scope, n).partial);
    const w: Witness = { asset: o.asset, inputs, outputs: [{ partial: outs[0]!, amount: p.change }, { partial: outs[1]!, amount: 0n }] };
    const action = o.kind === "merge" || (ORDERS && o.kind === "fee") ? Action.transfer : ORDERS && o.limit ? Action.limit : o.swap ? Action.order : Action.exit;
    const recipient = action !== Action.exit ? new Uint8Array(32) : (o.asset === SOL ? new PublicKey(o.to!) : BAGS && o.asset >= FIRST_WIDE ? coinAccount(this.#coin(o.asset), new PublicKey(o.to!)) : getAssociatedTokenAddressSync(mintOf(pool, o.asset), new PublicKey(o.to!), true)).toBytes();
    const statement: Statement = {
      program: pool.programId.toBytes(), pool: this.#scope.pool, cluster: this.#scope.cluster, params: ports.prover.params, action,
      asset: o.asset, amount: o.amount, fee: p.fee, recipient, relayer: new PublicKey(p.relayer).toBytes(),
      rootSeq: this.#s.ledger.rootSeq, root: this.#tree.root,
      nf1: nullifier(inputs[0].sk, inputs[0].index), nf2: nullifier(inputs[1].sk, inputs[1].index),
      cm1: commitment(outs[0]!, o.asset, p.change), cm2: commitment(outs[1]!, o.asset, 0n),
      ct1: p.ct1, ct2: p.ct2, ...(p.order && { order: p.order }), ...(ORDERS && p.limit && { limit: p.limit }),
    };
    const proof = await ports.prover.prove(w, statement);
    Object.assign(o, { statement, state: "proved", error: undefined });
    return this.#save({ ["proof/" + o.id]: proof });
  }
}

/** One note if it is enough (the smallest suitable), otherwise the pair with the smallest excess. null: two are not enough. */
export function selectNotes(sorted: OwnNote[], need: bigint): OwnNote[] | null {
  const one = sorted.find((n) => n.amount >= need);
  if (one) return [one];
  let best: OwnNote[] | null = null, sum = 0n;
  for (let i = 0, j = sorted.length - 1; i < j; ) {
    const s = sorted[i]!.amount + sorted[j]!.amount;
    if (s < need) i++;
    else {
      if (!best || s < sum) [best, sum] = [[sorted[i]!, sorted[j]!], s];
      j--;
    }
  }
  return best;
}
const randomDigest = (): Digest => {
  const v = view(randomBytes(64));
  return Array.from({ length: 8 }, (_, i) => Number(v.getBigUint64(i * 8, true) % BigInt(P)));
};
