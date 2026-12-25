import { ORDERS, digestBytes, encode, hex, type Relay, type RelayInfo, type RelayStatus, type Statement, type Target } from "../../packages/account/src/index.ts";

export interface RelayJob {
  statement: Statement;
  proof: Uint8Array;
  notBefore: number;
  /** Token withdrawal: whose token account is in recipient, to create it if it does not exist yet. */
  owner?: string;
  /** a coin: its mint and nf1 of the issue that pays for it */
  mint?: string;
  gas?: string;
  /** a dark order: what the filler sells at */
  targets?: Target[];
}
/** The relayer over HTTP. No cookies and no headers that identify a user. */
export class HttpRelay implements Relay {
  readonly #base: string;
  /** The server does not store a rejection made before acceptance, so we remember it here. */
  readonly #refused = new Map<string, string>();
  readonly #feed: string;
  constructor(base: string, feed = base.replace(/\/$/, "") + "/feed") {
    this.#base = base.replace(/\/$/, "");
    this.#feed = feed;
  }
  async #call(path: string, body?: Uint8Array, keepalive = false) {
    const r = await fetch(this.#base + path, {
      method: body ? "POST" : "GET",
      ...(body && { body: body as BodyInit, headers: { "content-type": "text/plain" } }),
      credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", keepalive, signal: AbortSignal.timeout(30_000),
    });
    const j = (await r.json().catch(() => ({}))) as any;
    // 400: the request is invalid forever. The rest (429, 5xx) is temporary, the account retries by itself.
    if (!r.ok && r.status !== 400) throw new Error(`relay: HTTP ${r.status}`);
    return j;
  }
  async info(): Promise<RelayInfo & { params: number; maxDelay: number }> {
    const j = await this.#call("/v1/info");
    return { ...j, fee: Object.fromEntries(Object.entries(j.fee).map(([k, v]) => [k, BigInt(v as string)])), ...(j.take !== undefined && { take: BigInt(j.take) }), ...(j.order && { order: { fee: BigInt(j.order.fee), min: BigInt(j.order.min) } }) };
  }
  async submit(job: RelayJob) {
    const nf1 = hex(digestBytes(job.statement.nf1));
    this.#refused.delete(nf1);
    const j = await this.#call("/v1/submit", encode(job));
    if (j.state === "rejected") this.#refused.set(nf1, String(j.reason));
  }
  async status(nf1: string): Promise<RelayStatus> {
    const reason = this.#refused.get(nf1);
    if (reason !== undefined) return { state: "rejected", reason };
    return (await this.#call("/v1/status", encode({ nf1 }))) as RelayStatus;
  }
  /** keepalive: the browser finishes this request even if the tab closes. A whole proof is too large for that (64 KB). */
  async hurry(nf1: string): Promise<RelayStatus> {
    return (await this.#call("/v1/now", encode({ nf1 }), true)) as RelayStatus;
  }
  limits: Relay["limits"] = ORDERS ? {
    // Asked as one file for everyone: a question about one order would tell whose it is.
    watched: async () => {
      const r = await fetch(this.#feed + "/orders.json", { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`pool data: HTTP ${r.status}`);
      return (await r.json()) as string[];
    },
    share: async (nf1, targets) => void (await this.#call("/v1/order/share", encode({ nf1, targets }))),
    // The browser finishes it even if the tab closes.
    cancel: async (nf1, secret) => void (await this.#call("/v1/order/cancel", encode({ nf1, secret }), true)),
  } : undefined;
  /** The filler refunds an expired order by itself, there is nobody to ask. */
  async refund() {}
}
