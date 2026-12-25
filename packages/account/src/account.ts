import { PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { ZERO, digestBytes, hex, randomBytes, type Digest, P, view } from "./bytes.ts";
import { SealedStore, decode, encode, type Store } from "./codec.ts";
import { dropAddress, dropRho } from "./drops.ts";
import type { OrderTerms } from "./events.ts";
import { AccountKey, importKeyFile, type FreshWallet, type Scope } from "./keys.ts";
import { Scanner, emptyLedger, type Fact, type Ledger, type OwnNote } from "./ledger.ts";
import { NoteKind, SOL, commitment, deriveNote, encryptNote, nullifier, randomNoteNumber } from "./note.ts";
import type { MainWallet, Ports, QueuePlace } from "./ports.ts";
import { CLOSE_BATCH, DEPOSIT_UNITS, budgetIxs, depositIx, mintOf, networkFee, planSweep, splitDeposit, transaction, type PoolConfig, type SweepPlan } from "./solana.ts";
import { Action, type Statement, type Witness, type WitnessInput } from "./statement.ts";
import { ticketData, type Ticket } from "./tickets.ts";
import { DEPTH, Tree } from "./tree.ts";

/** Deposit and return: planned, signing, signed, done. */
export interface DepositOp {
  id: string;
  kind: "deposit" | "return";
  state: "planned" | "signing" | "signed" | "done" | "cancelled";
  asset: number;
  from: string;
  walletIndex?: number;
  /** null: the whole balance */
  want: bigint | null;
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
  kind: "issue" | "withdraw" | "convert" | "merge";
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
  plan?: { fee: bigint; relayer: string; dummies: [Digest, Digest]; ct1: Uint8Array; ct2: Uint8Array; change: bigint; order?: { terms: OrderTerms; refundCt: Uint8Array; outCt: Uint8Array } };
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
}
export class AccountError extends Error {
  readonly code: "backup-first" | "insufficient" | "too-small" | "not-cancellable" | "no-wallet" | "wrong-key" | "nothing-to-return" | "busy" | "bad-address" | "wallet-limit" | "no-ticket";
  constructor(code: AccountError["code"]) {
    super(code);
    this.code = code;
  }
}
const FINAL = new Set(["done", "refunded", "cancelled", "superseded"]);
export const isFinal = (o: Op) => FINAL.has(o.state);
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
  /** All SOL from an issued wallet back into the account. burn: mints whose dust the user agreed to burn. */
  sendBack(walletIndex: number, burn: string[] = []) {
    return this.#add(() => {
      const w = this.#s.ledger.wallets.find((x) => x.index === walletIndex);
      if (!w) throw new AccountError("no-wallet");
      if (this.#s.ops.some((o) => o.kind === "return" && o.walletIndex === walletIndex && !isFinal(o))) throw new AccountError("busy");
      return this.#depositOp({ kind: "return", asset: SOL, from: w.address, walletIndex, want: null, burn });
    });
  }
  /** A new wallet. Directly from SOL, from any other asset with a swap: the wallet always receives SOL. */
  issue(asset: number, amount: bigint, delay = 0, ticket?: Ticket) {
    return this.#add(() => {
      const index = Math.max(this.#s.nextWallet, ...this.#s.ledger.wallets.map((w) => w.index + 1));
      this.#s.nextWallet = index + 1;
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
      Object.assign(this.#op(id), { failures: 0, error: undefined });
      await this.#save();
    });
  }
  /** It can be cancelled while the relayer does not hold the proof and the deposit is not signed. */
  async cancel(id: string) {
    await this.#locked(async () => {
      const o = this.#op(id);
      if (isSpend(o) ? isFinal(o) || (o.submitted && o.state !== "waiting") : o.state !== "planned") throw new AccountError("not-cancellable");
      o.state = "cancelled";
      await this.#save({ ["proof/" + id]: null });
    });
  }
  /** The Now button: do not wait for the delay. Safe to repeat. Resolves once the choice is recorded in the account. */
  hurry(id: string): Promise<void> {
    const p = this.#hurrying.get(id) ?? this.#hurry(id).finally(() => this.#hurrying.delete(id));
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
      return this.#s.ops.some((o) => !isFinal(o));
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
  async #add(make: () => Op): Promise<string> {
    return this.#locked(async () => {
      const o = make();
      this.#s.ops.push(o);
      await this.#save();
      return o.id;
    });
  }
  #now = () => (this.#o.now ?? (() => Math.floor(Date.now() / 1000)))();
  #base = () => ({ id: hex(randomBytes(8)), failures: 0, createdAt: this.#now() });
  #depositOp(o: { kind: DepositOp["kind"]; asset: number; from: string; want: bigint | null; feeBps?: number; walletIndex?: number; burn?: string[] }): DepositOp {
    return { ...this.#base(), burn: [], ...o, state: "planned", number: randomNoteNumber() };
  }
  #spendOp(o: Pick<SpendOp, "kind" | "asset" | "amount" | "to" | "walletIndex" | "swap" | "ticket">, delay: number): SpendOp {
    if (o.kind !== "merge" && o.amount < (o.asset === SOL ? MIN_SOL_OUT : 1n)) throw new AccountError("too-small");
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
    const again = this.#s.ledger.dropCursor !== this.#s.ledger.cursor;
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
      if (f.type === "deposited" && !isSpend(o) && o.number === f.number) Object.assign(o, { state: "done", amount: f.amount, signature: f.signature, error: undefined });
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
      if (o.failures >= MAX_FAILURES) return;
      const fresh = o.walletIndex === undefined ? null : this.walletKey(o.walletIndex);
      if (!fresh && this.#main?.address !== o.from) return;
      const from = new PublicKey(o.from), micro = await chain.priority();
      if (fresh) await this.#sweepTokens(o, from, fresh, micro);
      const bps = this.#o.depositFeeBps ?? 0;
      // A fresh wallet always pays the regular fee: the tier service must not learn about it.
      const lower = !fresh && o.feeBps !== undefined && o.feeBps < bps;
      let amount: bigint, fee: bigint;
      if (o.want === null) {
        const left = (await chain.balance(o.from)) - networkFee(DEPOSIT_UNITS, micro);
        if (left <= 0n) throw new AccountError("nothing-to-return");
        ({ amount, fee } = splitDeposit(left, bps));
      } else {
        amount = o.want;
        fee = (amount * BigInt(lower ? o.feeBps! : bps) + 9_999n) / 10_000n;
      }
      const { partial } = deriveNote(this.#o.key, this.#scope, o.number);
      const ct = encryptNote(this.#cipher, { asset: o.asset, kind: NoteKind.deposit, tag: (o.walletIndex ?? -1) + 1, amount, number: o.number });
      const bh = await chain.blockhash();
      const tx = transaction(from, bh, [...budgetIxs(DEPOSIT_UNITS, micro), depositIx(this.#o.pool, { from, asset: o.asset, amount, fee, partial, ct, ...(lower && { feeSigner: new PublicKey(await this.#discount().signer()) }) })]);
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
        await this.#o.ports.relay.submit({ statement: o.statement!, proof, notBefore: o.notBefore, ...(o.statement!.action === Action.exit && o.asset !== SOL && { owner: o.to! }), ...(o.ticket && { ticket: { epoch: o.ticket.epoch, nonce: o.ticket.nonce, mac: o.ticket.mac } }) });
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
        else if (s.state === "rejected" && s.reason.startsWith("ticket")) Object.assign(o, { state: "cancelled", error: s.reason });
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
    const info = await this.#o.ports.relay.info();
    const fee = info.fee[o.asset] ?? 0n;
    const byIndex = (i: number) => this.#s.ledger.notes.find((n) => n.index === i)!;
    if (!o.submitted) {
      const taken = this.#reserved();
      for (const i of o.inputs) taken.delete(i);
      const free = this.#unspent(o.asset).filter((n) => !taken.has(n.index)).sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
      const need = o.amount + fee;
      const pick = o.kind === "merge" ? free.slice(-2) : selectNotes(free, need);
      if (!pick) {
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
    o.plan = {
      fee, relayer: info.relayer, change, order,
      dummies: [randomDigest(), randomDigest()],
      ct1: enc(NoteKind.change, change, o.outs[0], (o.walletIndex ?? -1) + 1, o.asset, o.ticket && ticketData(o.ticket.id)),
      ct2: enc(NoteKind.change, 0n, o.outs[1]),
    };
    o.state = "planned";
    return this.#save();
  }
  #secrets(n: OwnNote) {
    if (!n.drop) return this.#o.key.noteSecrets(this.#scope, n.number);
    const { sk, cipher } = this.#o.key.dropKeys(this.#scope);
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
    const action = o.kind === "merge" ? Action.transfer : o.swap ? Action.order : Action.exit;
    const recipient = action !== Action.exit ? new Uint8Array(32) : (o.asset === SOL ? new PublicKey(o.to!) : getAssociatedTokenAddressSync(mintOf(pool, o.asset), new PublicKey(o.to!), true)).toBytes();
    const statement: Statement = {
      program: pool.programId.toBytes(), pool: this.#scope.pool, cluster: this.#scope.cluster, params: ports.prover.params, action,
      asset: o.asset, amount: o.amount, fee: p.fee, recipient, relayer: new PublicKey(p.relayer).toBytes(),
      rootSeq: this.#s.ledger.rootSeq, root: this.#tree.root,
      nf1: nullifier(inputs[0].sk, inputs[0].index), nf2: nullifier(inputs[1].sk, inputs[1].index),
      cm1: commitment(outs[0]!, o.asset, p.change), cm2: commitment(outs[1]!, o.asset, 0n),
      ct1: p.ct1, ct2: p.ct2, ...(p.order && { order: p.order }),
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
