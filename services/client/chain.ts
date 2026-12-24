import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { base64, unbase64, type Chain, type TokenAccount } from "../../packages/account/src/index.ts";
import { RpcError, type Rpc } from "./rpc.ts";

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
  async tokenAccounts(owner: string): Promise<TokenAccount[]> {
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
