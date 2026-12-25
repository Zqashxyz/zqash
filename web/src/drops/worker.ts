// Drops inside the account worker. The server learns two things: the wallet that holds the token and the drop address of this account.
import { base58 } from "@scure/base";
import { SealedStore, decode, encode, utf8, type Account, type AccountKey, type PoolConfig, type Store } from "../../../packages/account/src/index.ts";
import { joinText } from "../../../services/drops/text.ts";
import { termsConfig } from "../token/config.ts";
import type { DropsMe, DropsView } from "./types.ts";

export class DropsDesk {
  readonly #sign: (wallet: string, m: Uint8Array) => Promise<Uint8Array>;
  #open: { account: Account; sealed: SealedStore } | null = null;
  /** wallet and its pass: shows the state and lets the wallet leave */
  #passes: Record<string, string> = {};
  constructor(sign: (wallet: string, m: Uint8Array) => Promise<Uint8Array>) {
    this.#sign = sign;
  }
  async open(key: AccountKey, account: Account, pool: PoolConfig, store: Store) {
    const scope = { cluster: pool.cluster, pool: pool.pool.toBytes() }, sealed = new SealedStore(store, key.storageKey(scope), key.storageName(scope)), b = await sealed.get("drops");
    this.#passes = b ? decode<Record<string, string>>(b) : {};
    this.#open = { account, sealed };
  }
  close() {
    this.#open = null;
    this.#passes = {};
  }
  async #call(path: string, body?: unknown): Promise<any> {
    const r = await fetch(`${self.location.origin}${termsConfig.api}/v1/drops${path}`, { ...(body !== undefined && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const j = (await r.json().catch(() => ({}))) as any;
    if (!r.ok) throw new Error(["holding", "excluded"].includes(j.error) ? "drops-" + j.error : r.status === 401 ? "drops-pass" : "HTTP " + r.status);
    return j;
  }
  #me = (j: any): DropsMe => ({ connected: j.connected, ...(j.since && { since: j.since }), ...(j.saved !== undefined && { saved: BigInt(j.saved) }) });
  async view(wallet: string | null): Promise<DropsView> {
    const pass = wallet && this.#passes[wallet], [j, me] = await Promise.all([this.#call(""), pass ? this.#call("/me", { wallet, pass }).then(this.#me, () => undefined) : undefined]);
    return {
      treasury: j.treasury, minHoldUsd: j.minHoldUsd, received: BigInt(j.received), receivedZec: BigInt(j.receivedZec), distributed: BigInt(j.distributed), payouts: j.payouts,
      income: j.income.map((x: any) => ({ ...x, amount: BigInt(x.amount) })), sent: j.sent.map((x: any) => ({ ...x, amount: BigInt(x.amount) })), ...(me && { me }),
    };
  }
  async join(wallet: string) {
    const { account, sealed } = this.#open!, address = account.dropAddress, { nonce, until } = await this.#call("/nonce", { wallet });
    if (typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce) || !Number.isInteger(until)) throw new Error("retrying");
    // The text is built here: the server can not slip in anything else to sign.
    const signature = base58.encode(await this.#sign(wallet, utf8(joinText({ site: termsConfig.site, wallet, address, nonce, until }))));
    const { pass } = await this.#call("/join", { wallet, address, nonce, signature });
    this.#passes = { ...this.#passes, [wallet]: pass };
    await sealed.put({ drops: encode(this.#passes) });
  }
  async leave(wallet: string) {
    await this.#call("/leave", { wallet, pass: this.#passes[wallet] });
  }
}
