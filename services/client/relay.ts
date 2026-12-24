import { digestBytes, encode, hex, type Relay, type RelayInfo, type RelayStatus, type Statement } from "../../packages/account/src/index.ts";

export interface RelayJob {
  statement: Statement;
  proof: Uint8Array;
  notBefore: number;
  /** Token withdrawal: whose token account is in recipient, to create it if it does not exist yet. */
  owner?: string;
}
/** The relayer over HTTP. No cookies and no headers that identify a user. */
export class HttpRelay implements Relay {
  readonly #base: string;
  /** The server does not store a rejection made before acceptance, so we remember it here. */
  readonly #refused = new Map<string, string>();
  constructor(base: string) {
    this.#base = base.replace(/\/$/, "");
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
    return { ...j, fee: Object.fromEntries(Object.entries(j.fee).map(([k, v]) => [k, BigInt(v as string)])) };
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
  /** The filler refunds an expired order by itself, there is nobody to ask. */
  async refund() {}
}
