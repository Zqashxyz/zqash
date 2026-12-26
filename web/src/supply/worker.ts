// Dark Supply inside the account worker: what hidden tokens give and the proofs for it. A proof says "at least so much is hidden here" and nothing else:
// no wallet, no notes, no exact amount. The requests go without the pass of the main wallet.
import { AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { FIRST_WIDE, HoldPurpose, TICKET_DAYS, base64, coins, epochAt, feePeriod, holdContext, holdNeed, snapshotClaims, sumOf, topNotes, u64le, unbase64, utf8, type Account, type HeldNote, type HoldProof, type SeenEvent, type Snapshot, type holdJob } from "../../../packages/account/src/index.ts";
import type { HttpFeed, RpcChain } from "../../../services/client/index.ts";
import wasmUrl from "../../../crates/hold-wasm/js/zqash_hold.wasm?url";
import { FLAG as DROPS } from "../drops/types.ts";
import { termsConfig } from "../token/config.ts";
import type { Terms } from "../token/worker.ts";
import { FLAG, PENDING, type SupplyView, type TierInfo } from "./types.ts";

type Ask = Parameters<typeof holdJob>[0];
const now = () => Math.floor(Date.now() / 1000);
let compiled: Promise<WebAssembly.Module> | undefined;
const wasm = () => (compiled ??= WebAssembly.compileStreaming(fetch(wasmUrl)).catch((e) => ((compiled = undefined), Promise.reject(e))));
async function make(ask: Ask): Promise<HoldProof> {
  const module = await wasm(), w = new Worker(new URL("../worker/hold.worker.ts", import.meta.url), { type: "module" });
  try {
    const r = await new Promise<{ proof: Uint8Array; tags: string[] }>((ok, no) => {
      w.onmessage = (e) => (e.data.proof ? ok(e.data) : no(new Error(e.data.error)));
      w.onerror = () => no(new Error("prover"));
      w.postMessage({ module, ask });
    });
    return { at: ask.at, count: ask.count, least: String(ask.least), tags: r.tags, proof: base64(r.proof) };
  } finally {
    w.terminate();
  }
}

export class SupplyDesk {
  readonly #o: { chain: RpcChain; feed: HttpFeed; terms: Terms; changed(): void };
  #account: Account | null = null;
  /** The pool from the beginning: the proof needs both of its trees. The same file for everyone. */
  #events: SeenEvent[] = [];
  #all: SupplyView["all"];
  #allAt = 0;
  #ticketsAt = 0;
  #dropsAt = 0;
  #drops: SupplyView["drops"];
  #ready = -1;
  #proving = 0;
  #fee: { from: string; at: number; proof: Promise<HoldProof> } | null = null;
  #busy = false;
  constructor(o: { chain: RpcChain; feed: HttpFeed; terms: Terms; changed(): void }) {
    this.#o = o;
  }
  open(a: Account) {
    this.close();
    this.#account = a;
  }
  close() {
    this.#account = this.#fee = null;
    this.#drops = undefined;
    this.#ticketsAt = this.#dropsAt = 0;
    this.#ready = -1;
  }
  get #token() {
    const v = this.#o.terms.base;
    return v?.token && v.plans && v.flags.includes(FLAG) ? { ...v.token, plans: v.plans, flags: v.flags } : null;
  }
  #number(ca: string): number | null {
    const e = this.#account && Object.entries(coins.known(this.#account)).find(([, c]) => base58.encode(c.mint) === ca);
    return e ? Number(e[0]) : null;
  }
  #notes = (asset: number): (HeldNote & { spent: boolean })[] => (this.#account ? coins.notes(this.#account, asset) : []);
  #tier(notes: HeldNote[]): (TierInfo & { need: bigint }) | undefined {
    const t = this.#token, sum = sumOf(topNotes(notes));
    if (!t?.usd || !sum) return undefined;
    return t.plans.filter((p) => p.minUsd > 0).map((p) => ({ ...p, need: holdNeed(p.minUsd, t.usd!, t.decimals) })).filter((p) => p.need > 0n && p.need <= sum).sort((a, b) => b.minUsd - a.minUsd)[0];
  }
  #mine() {
    const t = this.#token, asset = t && this.#number(t.ca);
    return t && asset !== null && asset !== undefined && asset >= FIRST_WIDE ? { t, asset, notes: this.#notes(asset).filter((n) => !n.spent) } : null;
  }
  /** What the hidden tokens give right now. Our service sees the proof, the limit of wallets holds by the tickets. */
  get plan(): TierInfo | undefined {
    const m = this.#mine();
    return m ? this.#tier(m.notes) : undefined;
  }
  /** Always, also before this account has any of it and when the update is off: without its decimals an amount on the screen would mean another amount. */
  labels(): Record<number, { mint: string; symbol: string; name: string; decimals: number }> {
    const t = this.#o.terms.base?.token, label = t && { mint: t.ca, symbol: t.symbol, name: t.symbol, decimals: t.decimals };
    return label ? { [PENDING]: label, [this.#number(label.mint) ?? PENDING]: label } : {};
  }
  get view(): SupplyView | undefined {
    const t = this.#token, m = this.#mine();
    if (!t) return undefined;
    const notes = m?.notes ?? [], hidden = sumOf(notes), tier = this.#tier(notes), up = t.usd ? t.plans.filter((p) => p.minUsd > (tier?.minUsd ?? 0)).sort((a, b) => a.minUsd - b.minUsd)[0] : undefined;
    const epoch = epochAt(now()), old = this.#tier(this.#before(notes, epoch)), need = up && holdNeed(up.minUsd, t.usd!, t.decimals);
    return {
      asset: m?.asset ?? PENDING, hidden, nextPeriod: (epoch + 1) * TICKET_DAYS * 86_400, ...(tier && this.#o.terms.have >= tier.wallets && { kept: true }), ...(tier && { tier: plain(tier) }), ...(up && need !== undefined && { next: { ...plain(up), more: need > hidden ? need - hidden : 0n } }),
      ...(tier && this.#events.length > 0 && (old?.wallets ?? 0) < tier.wallets && { ticketsFrom: (epoch + 1) * TICKET_DAYS * 86_400 }), ...(this.#proving > 0 && { proving: true }),
      ...(this.#drops && t.flags.includes(DROPS) && { drops: this.#drops }), ...(this.#all && { all: this.#all }),
    };
  }
  #before(notes: HeldNote[], epoch: number): HeldNote[] {
    const start = epoch * TICKET_DAYS * 86_400, at = this.#count(start);
    let leaves = 0;
    for (const { event: e } of this.#events.slice(0, at)) if ("index" in e) leaves = e.index + 2;
      else if (e.type === "settled" && e.leaf) leaves = e.leaf.index + 2;
    return notes.filter((n) => n.index < leaves);
  }
  /** How many events the pool had at that moment. */
  #count(time: number) {
    const i = this.#events.findIndex((e) => e.time > time);
    return i < 0 ? this.#events.length : i;
  }
  async #sync() {
    const next = await this.#o.feed.events(this.#events.length);
    if (next.length) this.#events = [...this.#events, ...next];
  }
  async #prove(ask: Omit<Ask, "events">): Promise<HoldProof> {
    this.#proving++;
    this.#o.changed();
    try {
      return await make({ ...ask, events: this.#events.slice(0, ask.count) });
    } finally {
      this.#proving--;
      this.#o.changed();
    }
  }
  /** By timer. Everything here can wait: the service is silent, the rest of the account works. */
  async refresh() {
    const t = this.#token;
    if (!t || !this.#account || this.#busy) return;
    this.#busy = true;
    try {
      if (Date.now() - this.#allAt > 60_000) {
        this.#allAt = Date.now();
        await this.#call("/v1/supply").then((s) => void (this.#all = { hidden: BigInt(s.hidden), supply: BigInt(s.supply), vault: s.vault }), () => {});
      }
      const m = this.#mine();
      if (!m || (!m.notes.length && !this.#notes(m.asset).length)) return;
      if (Date.now() - this.#ticketsAt > 60_000) {
        this.#ticketsAt = Date.now();
        // A failure is not repeated at once: every try is a proof.
        await this.#tickets(m.asset, m.notes).catch(() => void (this.#ticketsAt = Date.now() + 240_000));
      }
      if (t.flags.includes(DROPS) && Date.now() - this.#dropsAt > 600_000) {
        this.#dropsAt = Date.now();
        await this.#claim(m.asset).catch(() => void (this.#dropsAt = Date.now() - 480_000));
      }
    } finally {
      this.#busy = false;
    }
  }
  /** After hiding or spending: look again soon. */
  touch() {
    this.#ticketsAt = this.#dropsAt = this.#allAt = 0;
  }
  async #tickets(asset: number, notes: HeldNote[]) {
    await this.#sync();
    const epoch = epochAt(now()), old = this.#before(notes, epoch), tier = this.#tier(old);
    if (!tier || this.#ready === epoch * 1000 + tier.wallets) return;
    await this.#o.terms.collectHidden(tier.wallets, async (n, blinded) => {
      const hold = await this.#prove({ at: this.#count(n * TICKET_DAYS * 86_400), count: this.#events.length, notes: topNotes(old), asset, purpose: HoldPurpose.tickets, period: n, least: tier.need, context: holdContext("tickets", u64le(BigInt(n)), ...blinded) });
      const r = await this.#call("/v1/hidden/tickets", { epoch: n, blinded: blinded.map(base64), hold });
      return { evaluated: r.evaluated.map(unbase64), proof: unbase64(r.proof) };
    });
    this.#ready = epoch * 1000 + tier.wallets;
  }
  // The reduced fee
  /** Made while the user looks at the wallet window: the transaction does not wait for it. */
  #feeProof(from: string): Promise<HoldProof> {
    if (this.#fee?.from === from && Date.now() - this.#fee.at < 60_000) return this.#fee.proof;
    const proof = (async () => {
      await this.#sync();
      const m = this.#mine(), tier = m && this.#tier(m.notes);
      if (!tier) throw new Error("discount is not available");
      return this.#prove({ at: this.#events.length, count: this.#events.length, notes: topNotes(m.notes), asset: m.asset, purpose: HoldPurpose.fee, period: feePeriod(from), least: tier.need, context: holdContext("fee", utf8(from)) });
    })();
    proof.catch(() => (this.#fee = null));
    this.#fee = { from, at: Date.now(), proof };
    return proof;
  }
  prepareFee(from: string) {
    const p = this.plan;
    if (p && p.feeBps < this.#o.terms.openFee(from)) void this.#feeProof(from).catch(() => {});
  }
  /** The discount port of the account: with a proof when the wallet alone has a higher fee. */
  readonly discount = {
    signer: () => this.#o.terms.tiers.signer(),
    sign: async (tx: Uint8Array) => {
      const from = Transaction.from(tx).feePayer!.toBase58(), p = this.plan;
      return this.#o.terms.tiers.sign(tx, p && p.feeBps < this.#o.terms.openFee(from) ? await this.#feeProof(from) : undefined);
    },
  };

  // Drops
  /** Without the pass of the main wallet: these requests do not name it. */
  async #call(path: string, body?: unknown): Promise<any> {
    const r = await fetch(`${self.location.origin}${termsConfig.api}${path}`, { ...(body !== undefined && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  /** Proves every snapshot since the last drop, also those taken while this browser was closed. */
  async #claim(asset: number) {
    const address = this.#account!.darkDropAddress, { snaps } = (await this.#call("/v1/drops/snaps")) as { snaps: Snapshot[] };
    let { counted } = (await this.#call("/v1/drops/hidden/me", { address })) as { counted: number[] };
    this.#drops = { of: snaps.length, counted: counted.length };
    await this.#sync();
    for (const c of snapshotClaims(this.#notes(asset), this.#events, snaps)) {
      const ids = snaps.filter((s) => s.id >= c.first.id && s.id <= c.last.id).map((s) => s.id);
      if (ids.every((id) => counted.includes(id))) continue;
      const hold = await this.#prove({ at: c.first.count, count: c.last.count, notes: c.notes, asset, purpose: HoldPurpose.drops, period: c.first.period, least: c.least, context: holdContext("drops", utf8(address), u64le(BigInt(c.first.id)), u64le(BigInt(c.last.id))) });
      ({ counted } = await this.#call("/v1/drops/hidden/claim", { address, first: c.first.id, last: c.last.id, hold }));
      this.#drops = { of: snaps.length, counted: counted.length };
      this.#o.changed();
    }
  }

  // Hiding
  /** The node of the user is asked, not our server. */
  async balance(wallet: string): Promise<bigint> {
    const t = this.#token, chain = this.#o.chain;
    if (!t) return 0n;
    const mint = new PublicKey(t.ca), [m] = await chain.accounts([mint]);
    const [a] = await chain.accounts([getAssociatedTokenAddressSync(mint, new PublicKey(wallet), true, new PublicKey(m!.owner))]);
    return a ? AccountLayout.decode(a.data).amount : 0n;
  }
  get ca() {
    return this.#token?.ca;
  }
}
const plain = ({ name, minUsd, wallets, feeBps }: TierInfo): TierInfo => ({ name, minUsd, wallets, feeBps });
