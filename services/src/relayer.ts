// Relayer. The rule: write down what we do, then do it. Only the network decides whether it went through: the nullifier is on chain or not.
// So the process can be killed at any point, and a double payment is impossible.
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";
import { base64, digestBytes, hex, cancelHash, equal, limitAddress, ordersOpen, readDigest, readLimit, targetsMatch, unhex, utf8, view, type RelayStatus } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { Rejected, checkChain, checkStatement, parseJob, parseTargets, paysForCoin, paysForOrder, type Job, type Rules } from "./check.ts";
import { errorText, fault, log, sleep, unix } from "./log.ts";
import type { OrdersDb } from "./orders-db.ts";
import type { RelayDb, Row } from "./relay-db.ts";
import { BUFFER_HEAD, CHUNK, TRANSACT_UNITS, closeBufferIx, createBufferIxs, deliver, legacyTx, limitIxs, nullifierAddress, takeIxs, transactIxs, v1Tx, writeBufferIx, type Signed } from "./tx.ts";

const MAX_STRIKES = 3;
/** What was paid for an order does not pay for a coin, and the other way round. */
const credit = (nf1: string, order: boolean) => (order ? "order/" : "") + nf1;
/** A root lives for 512 operations. A request whose root is about to leave the journal is sent early, not lost. */
const ROOTS = 512;
const ROOT_MARGIN = 96;
const MAX_MARGIN = 384;
/** Which requests are due because of the root, the oldest ones ahead. Every send itself moves the journal by one root,
 *  so a long queue starts earlier: the position in it adds a margin. */
export function agingRoots(waiting: { nf1: string; rootSeq: bigint }[], last: bigint): string[] {
  return [...waiting]
    .sort((a, b) => (a.rootSeq < b.rootSeq ? -1 : a.rootSeq > b.rootSeq ? 1 : a.nf1 < b.nf1 ? -1 : 1))
    .filter((j, i) => ROOTS - Number(last - j.rootSeq) <= Math.min(MAX_MARGIN, ROOT_MARGIN + 2 * i))
    .map((j) => j.nf1);
}

export interface RelayerOptions {
  chain: RpcChain;
  db: RelayDb;
  key: Keypair;
  rules: Rules;
  /** targets of dark orders, for the filler */
  orders?: OrdersDb;
  /** How many requests we keep in the queue. */
  maxQueue?: number;
  /** How many buffer rent deposits are locked at the same time. */
  parallel?: number;
  microLamports?: number;
  /** Do not go below this balance, lamports. */
  reserve?: bigint;
}
export class Relayer {
  readonly #o: Required<Omit<RelayerOptions, "orders">> & Pick<RelayerOptions, "orders">;
  #running = new Map<string, Promise<void>>();
  #retryAt = new Map<string, { at: number; n: number }>();
  #rentFloor?: bigint;
  /** The root of every waiting request: so as not to parse the whole request every second. */
  #roots = new Map<string, bigint>();
  #aging: string[] = [];
  #sweptAt = 0;
  #rootAt = 0;
  /** Turn of the requests whose time has come. In memory only and only while they wait: the database has no order of arrival. */
  #turns = new Map<string, number>();
  #turn = 0;
  /** seconds per operation, a moving average */
  #pace = 25;
  constructor(o: RelayerOptions) {
    this.#o = { maxQueue: 500, parallel: 2, microLamports: 0, reserve: 10_000_000n, ...o };
  }
  get address() {
    return this.#o.key.publicKey.toBase58();
  }
  info = () => ({ relayer: this.address, fee: Object.fromEntries(Object.entries(this.#o.rules.fees).map(([k, v]) => [k, String(v)])), params: this.#o.rules.params, maxDelay: this.#o.rules.maxDelay, ...(this.#o.rules.take !== undefined && { take: String(this.#o.rules.take) }), ...(this.#o.rules.order && this.#o.orders && { order: { fee: String(this.#o.rules.order.fee), min: String(this.#o.rules.order.min) } }) });

  status(nf1: string): RelayStatus {
    const r = this.#o.db.state(nf1);
    if (!r) return { state: "unknown" };
    if (r.state === "rejected") return { state: "rejected", reason: r.reason ?? "" };
    if (r.state !== "queued") return { state: "sent" };
    const place = this.#place(nf1);
    return { state: "queued", ...(place && { queue: place }) };
  }
  /** null: its time has not come yet. The running ones are ahead of everybody. */
  #place(nf1: string) {
    const turn = this.#turns.get(nf1);
    if (turn === undefined || this.#running.has(nf1)) return null;
    let ahead = 0;
    for (const [k, t] of this.#turns) if (k !== nf1 && (this.#running.has(k) || t < turn)) ahead++;
    return { ahead, wait: Math.ceil((this.#pace * (ahead + 1)) / this.#o.parallel / 5) * 5 };
  }
  /** Do not wait for the scheduled time. Whoever knows nf1 before it is on chain holds the request. */
  hurry(nf1: string): RelayStatus {
    this.#o.db.hurry(nf1, 0);
    return this.status(nf1);
  }
  /** Accepts a request. Rejected: cannot be fulfilled. Any other error is temporary, the client sends it again. */
  async submit(x: unknown): Promise<RelayStatus> {
    const { db, rules, chain } = this.#o, { notBefore: asked, ...job } = parseJob(x), now = unix();
    const nf1 = hex(digestBytes(job.statement.nf1)), nf2 = hex(digestBytes(job.statement.nf2));
    // We do not store a time in the past: it almost equals the request time.
    const notBefore = asked <= now ? 0 : asked;
    const have = db.state(nf1);
    if (have && have.state !== "queued" && have.state !== "rejected") return { state: "sent" };
    if (db.strikes([nf1, nf2]) >= MAX_STRIKES) throw new Rejected("too many failures");
    if (db.conflict(nf1, nf2)) throw new Rejected("note is busy");
    if (!have && db.active().length >= this.#o.maxQueue) throw new Error("the queue is full");
    checkStatement(rules, job, asked, now);
    const forOrder = paysForOrder(rules, job.statement);
    // Before the fee is spent: an order that cannot be placed must not cost anything.
    if (forOrder || job.targets) {
      if (!this.#o.orders || (!have && this.#o.orders.count >= rules.order!.max)) throw new Rejected("orders are full");
      const [p] = await chain.accounts([rules.pool.pool]);
      if (!ordersOpen(p!.data)) throw new Rejected("orders are off");
    }
    if (job.gas) await this.#paid(job.gas, nf1, !!job.targets);
    const v = await checkChain(chain, rules.pool, job, await this.#floor());
    if (v.spent[0]) return { state: "sent" };
    if (v.spent[1]) throw new Rejected("already spent");
    // While we asked the network, a request with the same note could have started.
    const again = db.state(nf1);
    if (again && again.state !== "queued" && again.state !== "rejected") return { state: "sent" };
    if (db.conflict(nf1, nf2)) throw new Rejected("note is busy");
    if (job.gas) {
      // The answer about the earlier use came before the wait for the network: two requests could have passed with one payment.
      const was = await this.#paid(job.gas, nf1, !!job.targets);
      if (!db.useCredit(credit(job.gas, !!job.targets), nf1, was)) throw new Rejected("gas");
    }
    if (paysForCoin(rules, job.statement)) db.credit(nf1, now);
    if (forOrder) db.credit(credit(nf1, true), now);
    // The filler knows the targets before the order is on chain.
    if (job.targets) this.#o.orders!.put(nf1, job.targets, Number(job.statement.limit!.deadline));
    const old = again?.state === "queued" ? db.get(nf1) : null;
    if (old?.job && hex(old.job.proof) === hex(job.proof)) db.hurry(nf1, notBefore);
    else {
      db.put(nf1, nf2, job, notBefore);
      this.#roots.delete(nf1);
    }
    fault("relayer:accepted");
    return { state: "queued" };
  }
  /** One paid issue, one coin. A request that failed for good and is not on chain gives the payment back. */
  async #paid(gas: string, nf1: string, order: boolean): Promise<string | null> {
    const { db } = this.#o, used = db.creditOf(credit(gas, order));
    // The issue may still be on its way here: the account sends the coin again.
    if (used === undefined) throw db.state(gas) || !(await this.#landed(gas)) ? new Error("the issue has not come yet") : new Rejected("gas");
    if (used === null || used === nf1) return used;
    const s = db.state(used)?.state;
    if ((s && s !== "rejected") || (await this.#landed(used))) throw new Rejected("gas");
    return used;
  }
  async #landed(nf1: string) {
    const { chain, rules: { pool } } = this.#o, [a] = await chain.accounts([nullifierAddress(pool, readDigest(unhex(nf1)))[0]]);
    return a?.owner === pool.programId.toBase58();
  }
  async #floor() {
    return (this.#rentFloor ??= BigInt(await this.#o.chain.rent(0)));
  }

  /** Targets the filler has lost. Only for an order that is really open, and only the true ones: they match the hashes on chain. */
  share = async (x: any) => {
    const { nf1, order, now } = await this.#limit(x, ["nf1", "targets"]), targets = parseTargets(x.targets);
    if (!order) return { state: "closed" };
    const open = order.parts.map((p, i) => (p.amount ? i : -1)).filter((i) => i >= 0);
    if (!targetsMatch(order, targets) || order.deadline < BigInt(now) || !open.length) throw new Rejected("order targets");
    this.#o.orders!.put(nf1, targets, Number(order.deadline));
    return { state: "open" };
  };
  /** The secret is written down, the filler returns the coins. */
  cancel = async (x: any) => {
    const { nf1, order } = await this.#limit(x, ["nf1", "secret"]);
    if (!order) return { state: "closed" };
    if (!(x.secret instanceof Uint8Array) || x.secret.length !== 32 || !equal(cancelHash(x.secret), order.cancel)) throw new Rejected("order secret");
    this.#o.orders!.cancel(nf1, x.secret, Number(order.deadline));
    return { state: "open" };
  };
  async #limit(x: any, keys: string[]) {
    const { chain, orders, rules: { pool } } = this.#o;
    if (!orders || !x || typeof x !== "object" || !Object.keys(x).every((k) => keys.includes(k)) || typeof x.nf1 !== "string" || !/^[0-9a-f]{64}$/.test(x.nf1)) throw new Rejected("format");
    const [a] = await chain.accounts([limitAddress(pool, unhex(x.nf1))[0]]);
    return { nf1: x.nf1 as string, order: readLimit(a, pool), now: unix() };
  }

  /** Relayer token accounts for fees in tokens. */
  async prepare() {
    const { chain, key, rules } = this.#o, me = key.publicKey;
    const atas = rules.pool.mints.map((mint) => ({ mint, ata: getAssociatedTokenAddressSync(mint, me) }));
    if (!atas.length) return;
    const have = await chain.accounts(atas.map((a) => a.ata)), missing = atas.filter((_, i) => !have[i]);
    if (missing.length) await deliver(chain, legacyTx(await chain.blockhash(), [key], missing.map((a) => createAssociatedTokenAccountIdempotentInstruction(me, a.ata, me, a.mint))));
  }

  /** One pass: starts everything that is due. Does not wait for the work to finish. */
  async step() {
    const { db, parallel } = this.#o, now = unix();
    db.purge(now);
    if (Date.now() - this.#sweptAt > 300_000) {
      this.#sweptAt = Date.now();
      await this.sweep().catch((e) => log("relayer", "rent deposits not checked", { error: errorText(e) }));
    }
    // A coin goes only after the issue that pays for it and brings SOL to the wallet.
    const all = db.active(), going = new Set(all.map((j) => j.nf1)), jobs = all.filter((j) => !j.gas || j.state !== "queued" || !going.has(j.gas));
    const alive = going;
    for (const k of this.#turns.keys()) if (!alive.has(k)) this.#turns.delete(k);
    const waiting = jobs.filter((j) => j.state === "queued" && j.notBefore > now);
    if (Date.now() - this.#rootAt > 20_000) {
      this.#rootAt = Date.now();
      // The node is silent: this does not stop requests whose time has come.
      await this.#age(waiting.map((j) => j.nf1)).catch((e) => log("relayer", "root age not checked", { error: errorText(e) }));
    }
    // Started ones go ahead: their rent deposit is already paid. Then those whose root is ageing, then by time.
    const rank = (j: (typeof jobs)[number]) => (j.state !== "queued" ? -1 : this.#aging.includes(j.nf1) ? this.#aging.indexOf(j.nf1) : jobs.length);
    jobs.sort((a, b) => rank(a) - rank(b));
    // First come, first served: otherwise with one deposit a large nf1 could wait forever.
    for (const j of jobs) if (!this.#turns.has(j.nf1) && (j.state !== "queued" || j.notBefore <= now || this.#aging.includes(j.nf1))) this.#turns.set(j.nf1, j.state !== "queued" ? -1 : ++this.#turn);
    jobs.sort((a, b) => rank(a) - rank(b) || (this.#turns.get(a.nf1) ?? Infinity) - (this.#turns.get(b.nf1) ?? Infinity) || 0);
    for (const j of jobs) {
      if (this.#running.size >= parallel) break;
      if (this.#running.has(j.nf1) || (this.#retryAt.get(j.nf1)?.at ?? 0) > Date.now()) continue;
      if (j.state === "queued" && j.notBefore > now && !this.#aging.includes(j.nf1)) continue;
      const started = Date.now();
      const p = this.#work(j.nf1)
        .then(() => {
          this.#retryAt.delete(j.nf1);
          this.#pace = this.#pace * 0.7 + Math.min(120, (Date.now() - started) / 1000) * 0.3;
        })
        .catch((e) => {
          const n = (this.#retryAt.get(j.nf1)?.n ?? 0) + 1;
          this.#retryAt.set(j.nf1, { n, at: Date.now() + Math.min(60_000, 1000 * 2 ** n) });
          log("relayer", "temporary error, will retry", { error: errorText(e) });
        })
        .finally(() => this.#running.delete(j.nf1));
      this.#running.set(j.nf1, p);
    }
  }
  idle = () => Promise.all(this.#running.values());
  async #age(waiting: string[]) {
    if (!waiting.length) {
      this.#roots.clear();
      this.#aging = [];
      return;
    }
    const [tree] = await this.#o.chain.accounts([this.#o.rules.pool.tree]), last = view(tree!.data).getBigUint64(48, true);
    this.#roots = new Map(waiting.map((nf1) => [nf1, this.#roots.get(nf1) ?? this.#o.db.get(nf1)!.job!.statement.rootSeq]));
    this.#aging = agingRoots([...this.#roots].map(([nf1, rootSeq]) => ({ nf1, rootSeq })), last);
  }

  async #work(nf1: string) {
    const { db } = this.#o;
    for (let r = db.get(nf1); r?.job && r.state !== "done" && r.state !== "rejected"; r = db.get(nf1)) {
      try {
        if (r.state === "queued") await this.#begin(r, r.job);
        else if (r.state === "uploading") await this.#upload(r, r.job);
        else await this.#confirm(r, r.job);
      } catch (e) {
        if (!(e instanceof Rejected)) throw e;
        await this.#reject(r, e.message);
      }
    }
  }
  /** Before the rent deposit everything is checked once more: it may have expired while waiting. */
  async #begin(r: Row, j: Job) {
    const { chain, rules, db, key, reserve } = this.#o;
    const v = await checkChain(chain, rules.pool, j, await this.#floor());
    if (v.spent[0]) return this.#done(r);
    if (v.spent[1]) throw new Rejected("already spent");
    if (j.gas && !(await this.#landed(j.gas))) throw new Rejected("gas");
    const t = j.statement.order?.terms;
    if (t && t.deadline <= BigInt(unix() + 60)) throw new Rejected("order deadline");
    if (t && t.deadline > BigInt(unix() + 3600)) throw new Error("too early for the order");
    const need = BigInt(await chain.rent(j.proof.length + BUFFER_HEAD)) + reserve;
    if ((await chain.balance(key.publicKey.toBase58())) < need) throw new Error("the relayer wallet is low on SOL: top it up");
    db.uploading(r.nf1, r.attempt + 1);
  }
  /** The buffer address is derived from the relayer key and the attempt number: after a restart we find the same one. */
  buffer = (nf1: string, attempt: number) => Keypair.fromSeed(hkdf(sha256, this.#o.key.secretKey.subarray(0, 32), utf8("zqash/relay/buffer/v1"), utf8(`${nf1}/${attempt}`), 32));

  async #upload(r: Row, j: Job) {
    const { chain, rules: { pool }, key, db, microLamports } = this.#o;
    const buf = this.buffer(r.nf1, r.attempt), space = j.proof.length + BUFFER_HEAD, program = pool.programId.toBase58();
    const parts = Array.from({ length: Math.ceil(j.proof.length / CHUNK) }, (_, i) => i * CHUNK);
    let bh: Awaited<ReturnType<typeof chain.blockhash>> | null = null, made = 0, txs = new Map<number, Signed>();
    for (;;) {
      const [a, n1] = await chain.accounts([buf.publicKey, nullifierAddress(pool, j.statement.nf1)[0]]);
      if (n1?.owner === program) return this.#done(r);
      if (!a) {
        const st = await deliver(chain, legacyTx(await chain.blockhash(), [key, buf], createBufferIxs(pool, key.publicKey, buf.publicKey, space, await chain.rent(space)), 20_000, microLamports));
        if (st === "failed") throw new Error("buffer not created");
        fault("relayer:buffer-created");
        continue;
      }
      if (a.owner !== program || a.data.length !== space) return db.uploading(r.nf1, r.attempt + 1);
      const body = a.data.subarray(BUFFER_HEAD);
      const left = parts.filter((at) => !same(body, j.proof, at, Math.min(at + CHUNK, j.proof.length)));
      if (!left.length) break;
      if (!bh || Date.now() - made > 45_000) {
        bh = await chain.blockhash();
        made = Date.now();
        txs = new Map(parts.map((at) => [at, v1Tx(bh!, key, [writeBufferIx(pool, key.publicKey, buf.publicKey, at, j.proof.subarray(at, at + CHUNK))], 20_000, microLamports)]));
      }
      const half = left.length >> 1;
      for (const [i, at] of left.entries()) {
        await chain.send(txs.get(at)!.raw, { skipPreflight: true });
        if (i === half) fault("relayer:half-uploaded");
      }
      await sleep(1200);
    }
    // A dry run is free: we do not send a transaction that is bound to fail.
    const mint = j.mint && new PublicKey(j.mint), t22 = mint && (await chain.accounts([mint]))[0]?.owner === TOKEN_2022_PROGRAM_ID.toBase58();
    const ixs = j.targets ? limitIxs(pool, key.publicKey, buf.publicKey, j.statement, mint as PublicKey) : mint ? takeIxs(pool, key.publicKey, buf.publicKey, j.statement, new PublicKey(j.owner!), mint, !!t22) : transactIxs(pool, key.publicKey, buf.publicKey, j.statement, j.owner ? new PublicKey(j.owner) : undefined);
    const t = legacyTx(await chain.blockhash(), [key], ixs, TRANSACT_UNITS, microLamports);
    const sim = (await chain.rpc.call("simulateTransaction", [base64(t.raw), { encoding: "base64", commitment: "confirmed", sigVerify: false }])).value;
    if (sim.err) {
      const code = sim.err?.InstructionError?.[1]?.Custom;
      // 1: we ourselves ran out of SOL or tokens, this can be fixed.
      if (code === undefined || code === 1) throw new Error("dry run: " + JSON.stringify(sim.err));
      if (code === 102) return this.#checkSpent(r, j);
      throw new Rejected(code === 101 ? "stale root" : j.targets && code === 107 ? "orders are off" : code === 208 ? "order deadline" : "program error " + code);
    }
    db.sent(r.nf1, t);
    fault("relayer:signed");
  }
  async #checkSpent(r: Row, j: Job) {
    const v = await checkChain(this.#o.chain, this.#o.rules.pool, j, await this.#floor());
    if (v.spent[0]) return this.#done(r);
    throw v.spent[1] ? new Rejected("already spent") : new Error("nodes disagree");
  }
  async #confirm(r: Row, j: Job) {
    const { chain, rules, db } = this.#o, t: Signed = { raw: r.tx!, signature: r.txSignature!, last: r.txLast! };
    const [n1] = await chain.accounts([nullifierAddress(rules.pool, j.statement.nf1)[0]]);
    if (n1?.owner === rules.pool.programId.toBase58()) return this.#done(r);
    await chain.send(t.raw, { skipPreflight: true });
    fault("relayer:sent");
    const s = await deliver(chain, t, { skipPreflight: true });
    if (s === "ok") {
      fault("relayer:landed");
      return this.#done(r);
    }
    if (s === "failed") return this.#checkSpent(r, j).catch((e) => { throw e instanceof Rejected ? e : new Rejected("transaction failed"); });
    // The signature expired, it can no longer land on chain. The buffer is in place: we sign again.
    db.uploading(r.nf1, r.attempt);
  }
  #done(r: Row) {
    const signature = r.txSignature;
    this.#o.db.finish(r.nf1, "done", null, unix());
    log("relayer", "operation is on chain", signature ? { signature } : {});
  }
  async #reject(r: Row, reason: string) {
    const { db } = this.#o;
    if (r.state !== "queued") db.strike([r.nf1, r.nf2], unix());
    db.finish(r.nf1, "rejected", reason, unix());
    if (r.job?.targets) this.#o.orders?.drop(r.nf1);
    log("relayer", "rejected", { reason });
    if (r.state !== "queued") this.#sweptAt = 0;
  }

  /** Returns the rent deposit of all buffers nobody needs any more, including those forgotten by past runs. */
  async sweep(): Promise<number> {
    const { chain, key, rules: { pool }, db } = this.#o;
    const list = await chain.rpc.call<{ pubkey: string }[]>("getProgramAccounts", [pool.programId.toBase58(), {
      commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 },
      filters: [{ memcmp: { offset: 0, bytes: base58.encode(utf8("ZQPROOF1")) } }, { memcmp: { offset: 8, bytes: this.address } }],
    }]);
    let n = 0;
    for (const { pubkey } of list) {
      const busy = db.active().some((j) => j.state !== "queued" && this.buffer(j.nf1, db.get(j.nf1)!.attempt).publicKey.toBase58() === pubkey);
      if (busy) continue;
      if ((await deliver(chain, legacyTx(await chain.blockhash(), [key], [closeBufferIx(pool, key.publicKey, new PublicKey(pubkey))]))) === "ok") n++;
    }
    if (n) log("relayer", "buffer rent deposit returned", { count: n });
    return n;
  }
}
const same = (a: Uint8Array, b: Uint8Array, from: number, to: number) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
  return true;
};
