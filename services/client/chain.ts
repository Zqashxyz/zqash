import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { base64, unbase64, type Chain, type TokenAccount } from "../../packages/account/src/index.ts";
import { RpcError, RpcRefused, type Rpc } from "./rpc.ts";

export interface RawAccount {
  owner: string;
  lamports: bigint;
  data: Uint8Array;
}
const parse = (a: any): RawAccount | null => a && { owner: a.owner, lamports: BigInt(a.lamports), data: unbase64(a.data[0]) };

/** The network as the account sees it: straight to a public node, past our servers. */
export class RpcChain implements Chain {
  readonly rpc: Rpc;
  readonly #priority: number | "auto";
  constructor(rpc: Rpc, o: { priority?: number | "auto" } = {}) {
    this.rpc = rpc;
    this.#priority = o.priority ?? 0;
  }
  async blockhash() {
    return (await this.rpc.call("getLatestBlockhash", [{ commitment: "confirmed" }])).value as { blockhash: string; lastValidBlockHeight: number };
  }
  /** With a margin: nodes behind one address lag behind each other, and "expired" must mean "there will definitely be no confirmation". */
  blockHeight = async () => (await this.rpc.call<number>("getBlockHeight", [{ commitment: "confirmed" }])) - 32;
  balance = async (a: string) => BigInt((await this.rpc.call("getBalance", [a, { commitment: "confirmed" }])).value);
  rent = (bytes: number) => this.rpc.call<number>("getMinimumBalanceForRentExemption", [bytes]);

  async accounts(keys: (PublicKey | string)[]): Promise<(RawAccount | null)[]> {
    const r = await this.rpc.call("getMultipleAccounts", [keys.map(String), { commitment: "confirmed", encoding: "base64" }]);
    return r.value.map(parse);
  }
  /** Public nodes without a key refuse the search by owner. Then we find the accounts in the history of the address, which they do serve. */
  async tokenAccounts(owner: string): Promise<TokenAccount[]> {
    try {
      return await this.#tokenAccountsByOwner(owner);
    } catch (e) {
      if (!(e instanceof RpcRefused)) throw e;
      return this.#tokenAccountsFromHistory(owner);
    }
  }
  /** What the history of an owner has shown so far: the next look reads only new transactions. */
  readonly #found = new Map<string, { last?: string; accounts: Set<string> }>();
  async #tokenAccountsFromHistory(owner: string): Promise<TokenAccount[]> {
    const have = this.#found.get(owner) ?? { accounts: new Set<string>() }, fresh: string[] = [];
    for (let before: string | undefined; ; ) {
      const page = await this.rpc.call<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [owner, { limit: 1000, commitment: "confirmed", ...(have.last && { until: have.last }), ...(before && { before }) }]);
      fresh.push(...page.map((x) => x.signature));
      if (page.length < 1000) break;
      before = page.at(-1)!.signature;
    }
    const accounts = new Set(have.accounts);
    for (let i = 0; i < fresh.length; i += 6) {
      await Promise.all(fresh.slice(i, i + 6).map(async (s) => {
        const t = await this.rpc.call("getTransaction", [s, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
        if (!t) throw new Error("nodes do not return the transaction yet");
        const keys: string[] = [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])];
        for (const b of [...(t.meta?.preTokenBalances ?? []), ...(t.meta?.postTokenBalances ?? [])]) if (b.owner === owner) accounts.add(keys[b.accountIndex]!);
      }));
    }
    this.#found.set(owner, { ...(fresh[0] ?? have.last ? { last: fresh[0] ?? have.last! } : {}), accounts });
    const list = [...accounts], out: TokenAccount[] = [];
    for (let i = 0; i < list.length; i += 100) {
      const part = list.slice(i, i + 100), data = await this.accounts(part);
      for (const [n, a] of data.entries()) {
        const program = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].find((p) => p.toBase58() === a?.owner);
        if (a && program) out.push({ address: new PublicKey(part[n]!), program, lamports: a.lamports, data: a.data });
      }
    }
    return out;
  }
  async #tokenAccountsByOwner(owner: string): Promise<TokenAccount[]> {
    const out: TokenAccount[] = [];
    for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const r = await this.rpc.call("getTokenAccountsByOwner", [owner, { programId: program.toBase58() }, { commitment: "confirmed", encoding: "base64" }]);
      for (const x of r.value) {
        const a = parse(x.account)!;
        out.push({ address: new PublicKey(x.pubkey), program, lamports: a.lamports, data: a.data });
      }
    }
    return out;
  }
  /** Repeating a landed transaction or hitting a lagging node is not an error: status decides. */
  async send(raw: Uint8Array, o: { skipPreflight?: boolean } = {}) {
    try {
      await this.rpc.call("sendTransaction", [base64(raw), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3, ...o }]);
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
      const text = JSON.stringify(e.data?.err ?? "") + e.message;
      if (!/AlreadyProcessed|already been processed|BlockhashNotFound|Blockhash not found/.test(text)) throw e;
    }
  }
  async status(signature: string): Promise<"ok" | "failed" | "unknown"> {
    const s = (await this.rpc.call("getSignatureStatuses", [[signature], { searchTransactionHistory: true }])).value[0];
    if (!s || s.confirmationStatus === "processed") return "unknown";
    return s.err ? "failed" : "ok";
  }
  async priority() {
    if (this.#priority !== "auto") return this.#priority;
    const f = (await this.rpc.call<{ prioritizationFee: number }[]>("getRecentPrioritizationFees", [[]])).map((x) => x.prioritizationFee).sort((a, b) => a - b);
    return Math.min(200_000, Math.max(1000, f[Math.floor(f.length * 0.75)] ?? 0));
  }
}
