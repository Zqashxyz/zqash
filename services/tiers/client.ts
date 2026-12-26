// Tiers for the site. The same address as the site: here only the main wallet of a user is known.
import { VersionedTransaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { base64, encode, unbase64, utf8, type Discount, type HoldProof, type Signed, type TicketIssuer, type TicketReturns } from "../../packages/account/src/index.ts";
import { decode } from "../../packages/account/src/codec.ts";
import type { RpcChain } from "../client/chain.ts";
import type { BuyQuote, BuyTx } from "./buy.ts";

export interface Terms {
  wallets: number;
  feeBps: number;
}
export interface SiteConfig {
  /** regular deposit fee */
  feeBps: number;
  paused: boolean;
  feeSigner: string;
  ticketKey: string;
  assets: { asset: number; minDeposit: string; room: string }[];
  flags: string[];
  /** beta: the same terms for everyone, there is no token */
  plan?: Terms;
  /** present only together with token */
  plans?: (Terms & { name: string; minUsd: number })[];
  token?: { ca: string; symbol: string; decimals: number; /** dollars per token, absent when nobody knows the price */ usd?: number };
}
export interface MyPlan extends Terms {
  name?: string;
  usd?: number;
  tokens?: string;
  next?: Terms & { name: string; minUsd: number };
}
export interface Signer {
  address: string;
  signMessage(m: Uint8Array): Promise<Uint8Array>;
}
export interface Buyer {
  address: string;
  sign(tx: VersionedTransaction): Promise<VersionedTransaction>;
}
export class TiersError extends Error {
  readonly code: number;
  constructor(code: number, reason: string) {
    super(reason);
    this.code = code;
  }
}
export type { BuyQuote, BuyTx };
const signInText = (site: string, wallet: string, time: number) => `${site} wants you to sign in.\n\nThis is free and moves no money.\n\nWallet: ${wallet}\nTime: ${new Date(time * 1000).toISOString()}`;

export class HttpTiers implements TicketIssuer, Discount {
  readonly #base: string;
  readonly #site: string;
  #session: { token: string; until: number; wallet: string } | null = null;
  #signer: string | null = null;
  constructor(base: string, site: string) {
    this.#base = base.replace(/\/$/, "");
    this.#site = site;
  }
  async #call<T>(path: string, body?: unknown): Promise<T> {
    const r = await fetch(this.#base + path, {
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }), credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(30_000),
      headers: { ...(body !== undefined && { "content-type": "application/json" }), ...(this.#session && { authorization: "Bearer " + this.#session.token }) },
    });
    const j = (await r.json().catch(() => ({}))) as any;
    if (!r.ok) {
      if (r.status === 401) this.#session = null;
      throw new TiersError(r.status, j.error ?? "HTTP " + r.status);
    }
    return j;
  }
  config = () => this.#call<SiteConfig>("/v1/config").then((c) => ((this.#signer = c.feeSigner), c));
  plan = (wallet: string) => this.#call<MyPlan>("/v1/plan", { wallet });

  // Sign-in: one message signature, then a week without windows.
  signedIn = (wallet: string) => this.#session?.wallet === wallet && this.#session.until > Date.now() / 1000 + 60;
  async signIn(w: Signer) {
    const time = Math.floor(Date.now() / 1000), signature = await w.signMessage(utf8(signInText(this.#site, w.address, time)));
    this.#session = { ...(await this.#call<{ token: string; until: number }>("/v1/session", { wallet: w.address, time, signature: base58.encode(signature) })), wallet: w.address };
    return this.session!;
  }
  /** Save and restore the pass between visits to the site. */
  get session() {
    return this.#session;
  }
  set session(s) {
    this.#session = s;
  }
  async grant(epoch: number, blinded: Uint8Array[]): Promise<Signed> {
    const r = await this.#call<{ evaluated: string[]; proof: string }>("/v1/tickets", { epoch, blinded: blinded.map(base64) });
    return { evaluated: r.evaluated.map(unbase64), proof: unbase64(r.proof) };
  }

  // The discount port of the account
  signer = async () => this.#signer ?? (await this.config()).feeSigner;
  sign = async (tx: Uint8Array, hold?: HoldProof) => unbase64((await this.#call<{ signature: string }>("/v1/deposit/sign", { tx: base64(tx), ...(hold && { hold }) })).signature);

  quote = (lamports: bigint, slippageBps = 100) => this.#call<BuyQuote>("/v1/buy/quote", { lamports: String(lamports), slippageBps });
  /** Buys and waits for confirmation. Returns the signature and the tier already in effect. */
  async buy(chain: RpcChain, w: Buyer, lamports: bigint, o: { slippageBps?: number; minOut?: string; onSigned?: (signature: string) => void } = {}): Promise<{ signature: string; plan: MyPlan }> {
    const had = BigInt((await this.plan(w.address)).tokens ?? 0);
    const b = await this.#call<BuyTx>("/v1/buy/tx", { wallet: w.address, lamports: String(lamports), slippageBps: o.slippageBps ?? 100 });
    // The rate got worse than shown: we do not open the wallet.
    if (o.minOut && BigInt(b.out) < BigInt(o.minOut)) throw new TiersError(409, "price moved");
    const tx = VersionedTransaction.deserialize(unbase64(b.tx));
    if (tx.message.staticAccountKeys[0]!.toBase58() !== w.address) throw new TiersError(502, "wrong transaction");
    const raw = (await w.sign(tx)).serialize(), signature = base58.encode(raw.subarray(1, 65));
    o.onSigned?.(signature);
    for (;;) {
      const expired = (await chain.blockHeight()) > b.lastValidBlockHeight;
      if (!expired) await chain.send(raw);
      const s = await chain.status(signature);
      if (s === "failed") throw new TiersError(400, "transaction failed");
      if (s === "ok") break;
      if (expired) throw new TiersError(400, "transaction expired");
      await new Promise((r) => setTimeout(r, 700));
    }
    // Nodes behind one address lag behind each other: we wait until the service sees the purchase too.
    for (let i = 0; ; i++) {
      const plan = await this.plan(w.address);
      if (BigInt(plan.tokens ?? 0) >= had + BigInt(b.minOut) || i >= 10) return { signature, plan };
      await new Promise((r) => setTimeout(r, 600));
    }
  }
}
/** A request for a new ticket goes to the relayer: no cookies and no pass. */
export class HttpTicketReturns implements TicketReturns {
  readonly #url: string;
  constructor(relay: string) {
    this.#url = relay.replace(/\/$/, "") + "/v1/ticket/return";
  }
  async giveBack(x: { epoch: number; wallet: string; blinded: Uint8Array; signature: Uint8Array }): Promise<Signed | null> {
    const r = await fetch(this.#url, { method: "POST", body: encode(x) as BodyInit, headers: { "content-type": "text/plain" }, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(30_000) });
    if (r.status === 400 || r.status === 404) return null;
    if (!r.ok) throw new Error(`relay: HTTP ${r.status}`);
    return decode<Signed>(utf8(await r.text()));
  }
}
