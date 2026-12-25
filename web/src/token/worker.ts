// The terms of the user inside the account worker: tier, tickets for active wallets, reduced fee, purchase.
// The tier service receives only the main wallet. We take tickets on deposit and purchase, not on issue:
// otherwise the issuance time would match the redemption time.
import { VersionedTransaction } from "@solana/web3.js";
import { SealedStore, TicketBook, decode, encode, type Account, type AccountKey, type PoolConfig, type Store, type Ticket } from "../../../packages/account/src/index.ts";
import type { RpcChain } from "../../../services/client/index.ts";
import { HttpTicketReturns, HttpTiers, type MyPlan, type SiteConfig } from "../../../services/tiers/client.ts";
import { termsConfig } from "./config.ts";
import type { TermsView } from "./types.ts";

interface Saved {
  session: HttpTiers["session"];
  limit: number;
}
export interface TermsPorts {
  chain: RpcChain;
  relay: string;
  signMessage(wallet: string, m: Uint8Array): Promise<Uint8Array>;
  signTx(wallet: string, tx: Uint8Array): Promise<Uint8Array>;
}
export class Terms {
  /** It is also the discount port of the account. */
  readonly tiers = new HttpTiers(self.location.origin + termsConfig.api, termsConfig.site);
  readonly #o: TermsPorts;
  readonly #returns: HttpTicketReturns;
  #config: SiteConfig | null = null;
  #plan: { wallet: string; plan: MyPlan } | null = null;
  #wallet: string | null = null;
  #open: { account: Account; book: TicketBook; sealed: SealedStore } | null = null;
  #limit: number | null = null;
  #active = 0;
  #warned = new Set<string>();
  #at = 0;
  constructor(o: TermsPorts) {
    this.#o = o;
    this.#returns = new HttpTicketReturns(o.relay);
  }
  async open(key: AccountKey, account: Account, pool: PoolConfig, store: Store, lock: <T>(n: string, f: () => Promise<T>) => Promise<T>) {
    const scope = { cluster: pool.cluster, pool: pool.pool.toBytes() }, sealed = new SealedStore(store, key.storageKey(scope), key.storageName(scope)), b = await sealed.get("terms");
    if (b) {
      const s = decode<Saved>(b);
      this.tiers.session = s.session;
      this.#limit = s.limit;
    }
    this.#open = { account, sealed, book: new TicketBook({ key, pool, store, publicKey: termsConfig.ticketKey, lock }) };
    this.#at = 0;
  }
  close() {
    this.#open = this.#plan = this.#limit = null;
    this.tiers.session = null;
    this.#warned.clear();
  }
  get view(): TermsView | undefined {
    const c = this.#config, base = c?.plan ?? c?.plans?.[0];
    if (!c || !base) return undefined;
    const mine = this.#mine;
    return { feeBps: c.feeBps, ...mine, wallets: this.#max, ...(mine && { wallet: this.#wallet! }), poolFeeBps: c.feeBps, paused: c.paused, active: this.#active, flags: c.flags, ...(c.plans && { plans: c.plans }), ...(c.token && { token: c.token }) };
  }
  get #mine() {
    return this.#plan && this.#plan.wallet === this.#wallet ? this.#plan.plan : undefined;
  }
  /** The wallet is not connected or the service is silent: the last known limit applies. */
  get #max() {
    return this.#mine?.wallets ?? this.#limit ?? (this.#config?.plan ?? this.#config?.plans?.[0])?.wallets ?? 1;
  }
  async setWallet(w: string | null) {
    this.#wallet = w;
    await this.refresh(true);
  }
  /** Once a minute or at once. The service is down: everything else on the site works. */
  async refresh(force = false) {
    if (!force && Date.now() - this.#at < 60_000) return;
    this.#at = Date.now();
    const w = this.#wallet;
    try {
      this.#config = await this.tiers.config();
      if (w) await this.#setPlan(w, await this.tiers.plan(w));
    } catch {
      this.#at = Date.now() - 45_000;
    }
  }
  async #setPlan(wallet: string, plan: MyPlan) {
    this.#plan = { wallet, plan };
    if (this.#limit === plan.wallets) return;
    this.#limit = plan.wallets;
    await this.#save();
  }
  #save = async () => {
    if (this.#open) await this.#open.sealed.put({ terms: encode({ session: this.tiers.session, limit: this.#limit ?? 1 } satisfies Saved) });
  };
  /** How many wallets are in use and new tickets instead of the returned ones. The account gives the balances, no extra node requests. */
  async sync(balances: ReadonlyMap<string, bigint>) {
    if (!this.#open) return;
    const { account, book } = this.#open;
    await book.recover(account, this.#returns, async (a) => balances.get(a) ?? 1n).catch(() => {});
    this.#active = (await book.status(account)).active;
  }
  /** The deposit fee. The service is silent: the regular one. */
  feeFor(from: string): number | undefined {
    return (this.#plan?.wallet === from ? this.#plan.plan.feeBps : undefined) ?? this.#config?.feeBps;
  }
  /** Collects the tickets of the tier. If all are there: no request and no window. */
  async prepare(wallet: string) {
    if (!this.#open) return;
    const { book } = this.#open;
    await this.#setPlan(wallet, await this.tiers.plan(wallet));
    const { wallets } = this.#plan!.plan;
    if (!(await book.missing(wallet, wallets))) return;
    if (!this.tiers.signedIn(wallet)) {
      await this.tiers.signIn({ address: wallet, signMessage: (m) => this.#o.signMessage(wallet, m) });
      await this.#save();
    }
    try {
      await book.collect(this.tiers, wallet, wallets);
    } catch (e) {
      throw e instanceof Error && e.message === "limit" ? new Error("tickets-elsewhere") : e;
    }
  }
  /** Before the deposit is signed. Another account already has the tickets of this wallet: we warn once, before the money leaves. Then the user decides: a withdrawal works without tickets. */
  async beforeDeposit(wallet: string) {
    try {
      await this.prepare(wallet);
    } catch (e) {
      if (!(e instanceof Error) || e.message !== "tickets-elsewhere" || !this.#open || this.#warned.has(wallet)) return;
      const { account, book } = this.#open, s = await book.status(account);
      if (s.tickets || s.active) return;
      this.#warned.add(wallet);
      throw e;
    }
  }
  async ticket(): Promise<Ticket> {
    const { account, book } = this.#open!;
    return book.take(account, this.#max);
  }
  async buy(lamports: bigint, minOut: string, wallet: string) {
    const r = await this.tiers.buy(this.#o.chain, { address: wallet, sign: async (t) => VersionedTransaction.deserialize(await this.#o.signTx(wallet, t.serialize())) }, lamports, { minOut });
    await this.#setPlan(wallet, r.plan);
    // Purchased. Declining the sign-in does not cancel the purchase: we collect the tickets on the next deposit.
    await this.prepare(wallet).catch(() => {});
    return r.signature;
  }
}
