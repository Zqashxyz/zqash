// What the drops need from the network. Every answer that decides about money says how fresh it is:
// public nodes behind one address lag behind each other, and an old answer would look like "it did not go through".
import { AddressLookupTableAccount, PublicKey } from "@solana/web3.js";
import { unbase64 } from "../../packages/account/src/index.ts";
import type { RawAccount, RpcChain } from "../client/index.ts";

export interface Point {
  slot: number;
  height: number;
}
export interface DropsNet {
  blockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  send(raw: Uint8Array): Promise<void>;
  /** The last final block: nothing up to it can change any more. */
  final(): Promise<Point>;
  /** null: this node has not seen it. final: it is in a final block. */
  signature(sig: string): Promise<{ slot: number; final: boolean; failed: boolean } | null>;
  /** Final state not older than `slot`. */
  accounts(keys: PublicKey[], slot?: number): Promise<(RawAccount | null)[]>;
  /** Transfers of SOL to the wallet or, when its token account is named, of the token to that account. From old to new, after the signature `until`. Our own transactions count as 0. */
  income(wallet: string, until?: string, account?: string): Promise<{ sig: string; at: number; amount: bigint }[]>;
  /** By how much a final transaction changed a token account. null: no node knows the transaction. A failed one changed nothing. */
  tokenChange(sig: string, account: string): Promise<bigint | null>;
}
const keysOf = (t: any): string[] => [...t.transaction.message.accountKeys, ...(t.meta.loadedAddresses?.writable ?? []), ...(t.meta.loadedAddresses?.readonly ?? [])];
/** Not listed before or after: the account did not exist then, so 0. */
export function change(t: any, account: string): bigint {
  const n = keysOf(t).indexOf(account), at = (l: any[] | null) => BigInt(l?.find((x) => x.accountIndex === n)?.uiTokenAmount.amount ?? 0);
  return n < 0 ? 0n : at(t.meta.postTokenBalances) - at(t.meta.preTokenBalances);
}
export class RpcNet implements DropsNet {
  readonly #c: RpcChain;
  constructor(chain: RpcChain) {
    this.#c = chain;
  }
  blockhash = () => this.#c.blockhash();
  send = (raw: Uint8Array) => this.#c.send(raw);
  async final() {
    const e = await this.#c.rpc.call<{ absoluteSlot: number; blockHeight: number }>("getEpochInfo", [{ commitment: "finalized" }]);
    return { slot: e.absoluteSlot, height: e.blockHeight };
  }
  async signature(sig: string) {
    const s = (await this.#c.rpc.call("getSignatureStatuses", [[sig], { searchTransactionHistory: true }])).value[0];
    return s ? { slot: s.slot as number, final: s.confirmationStatus === "finalized", failed: !!s.err } : null;
  }
  async accounts(keys: PublicKey[], slot?: number) {
    const out: (RawAccount | null)[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      const r = await this.#c.rpc.call("getMultipleAccounts", [keys.slice(i, i + 100).map(String), { commitment: "finalized", encoding: "base64", ...(slot !== undefined && { minContextSlot: slot }) }]);
      if (slot !== undefined && r.context.slot < slot) throw new Error("the node lags behind");
      out.push(...r.value.map((a: any) => a && { owner: a.owner, lamports: BigInt(a.lamports), data: unbase64(a.data[0]) }));
    }
    return out;
  }
  #tx = (sig: string) => this.#c.rpc.call("getTransaction", [sig, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 }]);
  async tokenChange(sig: string, account: string) {
    const t = await this.#tx(sig);
    return t && (t.meta.err ? 0n : change(t, account));
  }
  async income(wallet: string, until?: string, account?: string) {
    const address = account ?? wallet, list: { signature: string; err: unknown }[] = [], out: { sig: string; at: number; amount: bigint }[] = [];
    for (let before: string | undefined; ; ) {
      const page = await this.#c.rpc.call<typeof list>("getSignaturesForAddress", [address, { limit: 1000, commitment: "finalized", ...(until && { until }), ...(before && { before }) }]);
      list.push(...page);
      if (page.length < 1000) break;
      before = page.at(-1)!.signature;
    }
    // A long queue is read in parts: the next look goes on from the last one.
    for (const s of list.reverse().slice(0, 100)) {
      if (s.err) { out.push({ sig: s.signature, at: 0, amount: 0n }); continue; }
      const t = await this.#tx(s.signature);
      if (!t) break;
      const keys = keysOf(t), n = keys.indexOf(wallet);
      // Our own transactions are not income, even when the wrapper of SOL comes back.
      const own = n >= 0 && n < t.transaction.message.header.numRequiredSignatures;
      out.push({ sig: s.signature, at: t.blockTime ?? 0, amount: own ? 0n : account ? change(t, account) : n < 0 ? 0n : BigInt(t.meta.postBalances[n]) - BigInt(t.meta.preBalances[n]) });
    }
    return out;
  }
  tables = async (keys: string[]) => {
    const list = keys.length ? await this.accounts(keys.map((k) => new PublicKey(k))) : [];
    return keys.map((k, i) => {
      if (!list[i]) throw new Error("no address table of the route");
      return new AddressLookupTableAccount({ key: new PublicKey(k), state: AddressLookupTableAccount.deserialize(list[i]!.data) });
    });
  };
}
