// GUM as this browser sees it. Orders, prices and positions go straight to GUM. Three calls that GUM does not take from other sites go through our server (services/perps).
import { PublicKey } from "@solana/web3.js";
import { units } from "../../../packages/swap/src/perps/gum.ts";
import type { PerpMarket, PerpPosition } from "./types.ts";

export const GUM = { api: "https://api.gum.ag/app/v1", socket: "wss://api.gum.ag/perps/ws" };
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PROGRAM = new PublicKey("jtxQHH3ysuWRETjaynai3jowPztq2LBJApVFcEv4Wmg");
/** The trading account of a wallet, the first one. We count the address ourselves: an address from an answer could be somebody else's. */
export const accountOf = (owner: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode("cross_margin"), new PublicKey(owner).toBytes(), Uint8Array.of(0)], PROGRAM)[0].toBase58();

/** sure: the request was refused and did nothing. Otherwise nobody knows, and only the balance can tell. */
export class ApiError extends Error {
  readonly status: number;
  readonly sure: boolean;
  constructor(status: number, code: string) {
    super("gum: " + code);
    this.status = status;
    this.sure = status >= 400 && status < 500 && status !== 408;
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export interface Withdrawal {
  transaction: string;
  message: string;
}
export interface Position extends PerpPosition {
  symbol: string;
}
/** Everything the desk needs from outside. A test puts its own one here. */
export interface GumPort {
  /** GUM said "too many requests" and the call waits for its turn. */
  onBusy?: () => void;
  gate(): Promise<{ open: boolean }>;
  markets(): Promise<PerpMarket[]>;
  /** millionths of a dollar */
  balances(owner: string): Promise<{ balance: bigint; trading: bigint }>;
  depositAddress(owner: string): Promise<string>;
  account(owner: string): Promise<string>;
  build(way: "in" | "out", owner: string, account: string, amount: bigint): Promise<string>;
  send(way: "in" | "out", owner: string, tx: string): Promise<void>;
  withdrawQuote(owner: string, amount: string): Promise<Withdrawal>;
  withdraw(tx: string, signature: string): Promise<string>;
  withdrawal(id: string): Promise<"wait" | "done" | "failed">;
  line(account: string): LinePort;
}
export type Outcome = "filled" | "nothing" | "refused";
export interface LinePort {
  position(): Promise<Position | null>;
  quote(symbol: string): Promise<{ bid: number; ask: number }>;
  blockhash(): Promise<string>;
  place(owner: string, action: object, id: string): Promise<void>;
  outcome(id: string): Outcome | undefined;
  close(): void;
}

export class Gum implements GumPort {
  readonly #server: string;
  onBusy?: () => void;
  constructor(server: string) {
    this.#server = server;
  }
  /** Reads and quotes are repeated after a 429: GUM counts all visitors together. A call that moves money is sent once. */
  async #call<T>(url: string, body?: unknown, once = false): Promise<T> {
    for (let i = 0; ; i++) {
      let r: Response;
      try {
        r = await fetch(url, { ...(body !== undefined && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(30_000) });
      } catch {
        throw new ApiError(0, "HTTP no answer");
      }
      const j: any = await r.json().catch(() => null);
      if (r.ok && j) return j;
      if (r.status === 429 && !once && i < 6) {
        // Prices are asked by the form too, they say nothing about a step.
        if (!url.endsWith("/markets")) this.onBusy?.();
        await sleep(Math.min(20, Number(r.headers.get("ratelimit-reset")) || 4) * 1000 + Math.random() * 1500);
        continue;
      }
      throw new ApiError(r.ok ? 0 : r.status, String(j?.error?.code ?? j?.error ?? "HTTP " + r.status).slice(0, 60));
    }
  }
  gate = () => this.#call<{ open: boolean }>(this.#server + "/gate");
  markets = () => this.#call<PerpMarket[]>(this.#server + "/markets");
  async balances(owner: string) {
    const r = await this.#call<{ usd: string; perpsUsd: string }>(`${GUM.api}/balances/${owner}`);
    return { balance: units(r.usd, 6), trading: r.perpsUsd.startsWith("-") ? 0n : units(r.perpsUsd, 6) };
  }
  async depositAddress(owner: string) {
    const r = await this.#call<{ account: string; chains: { chainId: number; depositAddress: string; status: string; dollarToken: { address: string } }[] }>(`${GUM.api}/deposit-addresses/${owner}`), c = r.chains.find((x) => x.chainId === 900);
    if (r.account !== owner || c?.status !== "healthy" || c.dollarToken.address !== USDC) throw new ApiError(503, "deposits are off");
    return new PublicKey(c.depositAddress).toBase58();
  }
  account = async (owner: string) => (await this.#call<{ account: string }>(this.#server + "/account", { owner })).account;
  build = async (way: "in" | "out", owner: string, account: string, amount: bigint) => (await this.#call<{ tx: string }>(`${this.#server}/${way}/build`, { owner, account, amount: String(amount) })).tx;
  send = async (way: "in" | "out", owner: string, tx: string) => void (await this.#call(`${this.#server}/${way}/send`, { owner, tx }, true));
  withdrawQuote = (owner: string, amount: string) => this.#call<Withdrawal>(GUM.api + "/withdraw/quote", { address: owner, chainId: 900, token: "USD", amount, destination: owner });
  withdraw = async (transaction: string, signature: string) => (await this.#call<{ id: string }>(GUM.api + "/withdraw", { transaction, signature }, true)).id;
  async withdrawal(id: string) {
    const r = await this.#call<{ final: boolean; status: string }>(`${GUM.api}/withdraw/${encodeURIComponent(id)}`);
    return !r.final ? "wait" : r.status === "completed" ? "done" : "failed";
  }
  line = (account: string) => new Line(account);
}

/** One socket for one trading account: a shared one would tell GUM that two fresh wallets belong together. */
export class Line implements LinePort {
  readonly #account: string;
  #ws: WebSocket | null = null;
  #open: Promise<void> | null = null;
  #since = 0;
  #position: { at: number; p: Position | null } | null = null;
  #hash: { at: number; value: string } | null = null;
  #books = new Map<string, { at: number; bid: number; ask: number }>();
  #orders = new Map<string, Outcome>();
  #asks = new Map<string, { ok(): void; no(e: Error): void }>();
  constructor(account: string) {
    this.#account = account;
  }
  #send = (x: object) => this.#ws!.send(JSON.stringify(x));
  #listen = (type: string, x: object = {}) => this.#send({ method: "subscribe", subscription: { type, ...x } });
  async #ready() {
    if (this.#ws && this.#ws.readyState > 1) this.close();
    this.#open ??= new Promise<void>((ok, no) => {
      const w = (this.#ws = new WebSocket(GUM.socket)), t = setTimeout(() => (no(new ApiError(0, "HTTP socket")), w.close()), 15_000);
      w.onopen = () => {
        clearTimeout(t);
        this.#since = Date.now();
        this.#listen("blockhash");
        this.#listen("tradingAccountEvents", { pubkey: this.#account });
        this.#listen("positions", { pubkey: this.#account });
        ok();
      };
      w.onmessage = (e) => this.#take(JSON.parse(String(e.data)));
      w.onclose = w.onerror = () => {
        clearTimeout(t);
        no(new ApiError(0, "HTTP socket"));
        if (this.#ws === w) this.close();
      };
    });
    try {
      await this.#open;
    } catch (e) {
      this.close();
      throw e;
    }
  }
  #take(m: { type: string; data: any }) {
    const d = m.data, now = Date.now();
    if (m.type === "blockhash") this.#hash = { at: now, value: d.blockhash };
    else if (m.type === "orderbook" && d.bids[0] && d.asks[0]) this.#books.set(d.symbol, { at: now, bid: d.bids[0][0], ask: d.asks[0][0] });
    else if (m.type === "positions") for (const x of Array.isArray(d) ? d : d.positions ?? [d]) this.#seen(x, now);
    else if (m.type === "request") {
      const a = this.#asks.get(d.id);
      this.#asks.delete(d.id);
      d.success ? a?.ok() : a?.no(new ApiError(400, "refused"));
    } else if (m.type === "tradingAccountEvents" || d?.action) {
      const e = d?.data ?? d, id = String(e?.clientOrderId ?? "");
      if (!id || id === "0") return;
      if (e.action === "Fill") this.#orders.set(id, "filled");
      else if ((e.action === "Cancel" || e.action === "Error") && this.#orders.get(id) !== "filled") this.#orders.set(id, e.action === "Error" ? "refused" : "nothing");
    }
  }
  #seen(x: any, at: number) {
    if (!x || x.isolated || typeof x.size !== "string") return;
    const old = this.#position?.p;
    if (Number(x.size) === 0) {
      if (!old || old.symbol === x.symbol) this.#position = { at, p: null };
      return;
    }
    this.#position = { at, p: { symbol: x.symbol, long: x.side === "Bid", size: x.size, entry: Number(x.avgEntryPrice), mark: Number(x.markPrice), pnl: Number(x.unrealizedPnl), liq: x.liquidationPrice ? Number(x.liquidationPrice) : null, funding: Number(x.totalFunding ?? 0) } };
  }
  /** GUM sends a position every two seconds while there is one. Silence of a living line for eight seconds: there is none. */
  async position() {
    await this.#ready();
    for (;;) {
      const now = Date.now(), p = this.#position, from = Math.max(this.#since, p?.p ? p.at : 0);
      if (p?.p && now - p.at < 5000) return p.p;
      if (now - from >= 8000) {
        if (!this.#hash || now - this.#hash.at > 3000) throw (this.close(), new ApiError(0, "HTTP silent socket"));
        return null;
      }
      if (p && !p.p && now - p.at < 5000) return null;
      await sleep(250);
      if (!this.#ws) throw new ApiError(0, "HTTP socket");
    }
  }
  async quote(symbol: string) {
    await this.#ready();
    this.#books.delete(symbol);
    const s = { symbol, depth: 5, updateMs: 500 };
    this.#listen("orderbook", s);
    try {
      return await this.#until(() => this.#books.get(symbol));
    } finally {
      if (this.#ws?.readyState === 1) this.#send({ method: "unsubscribe", subscription: { type: "orderbook", ...s } });
    }
  }
  async blockhash() {
    await this.#ready();
    return this.#until(() => (this.#hash && Date.now() - this.#hash.at < 3000 ? this.#hash.value : undefined));
  }
  async #until<T>(f: () => T | undefined): Promise<T> {
    for (let i = 0; i < 100; i++) {
      const x = f();
      if (x !== undefined) return x;
      if (!this.#ws) break;
      await sleep(100);
    }
    throw new ApiError(0, "HTTP socket");
  }
  async place(owner: string, action: object, id: string) {
    await this.#ready();
    await new Promise<void>((ok, no) => {
      const t = setTimeout(() => (this.#asks.delete(id), no(new ApiError(0, "HTTP no answer"))), 15_000);
      this.#asks.set(id, { ok: () => (clearTimeout(t), ok()), no: (e) => (clearTimeout(t), no(e)) });
      this.#send({ method: "post", id, payload: { pubkey: owner, action: { method: "place", ...action } } });
    });
  }
  outcome = (id: string) => this.#orders.get(id);
  close() {
    const w = this.#ws;
    this.#ws = this.#open = this.#hash = null;
    this.#position = null;
    for (const a of this.#asks.values()) a.no(new ApiError(0, "HTTP socket"));
    this.#asks.clear();
    if (w && w.readyState < 2) w.close();
  }
}
