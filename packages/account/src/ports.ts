import type { Transaction } from "@solana/web3.js";
import type { SeenEvent } from "./events.ts";
import type { TokenAccount } from "./solana.ts";
import type { Statement, Witness } from "./statement.ts";
import type { Target } from "./limits.ts";
import type { SpentTicket } from "./tickets.ts";

export interface RawAccount {
  owner: string;
  lamports: bigint;
  data: Uint8Array;
}
/** Public pool data: the same for everyone, as a whole. The service must not learn which part is ours. */
export interface Feed {
  events(from: number): Promise<SeenEvent[]>;
}
/** The proof is computed in the browser (WASM). */
export interface Prover {
  readonly params: number;
  prove(w: Witness, s: Statement): Promise<Uint8Array>;
}
export interface RelayInfo {
  relayer: string;
  /** fee by asset number, in its smallest units. The same for everyone */
  fee: Record<number, bigint>;
  /** SOL fee of an issue that a coin follows to the same wallet: it pays for both. Absent: the relayer does not take coins. */
  take?: bigint;
  /** Dark orders: the SOL fee for placing one and the least a part may ask for. Absent: the relayer does not take them. */
  order?: { fee: bigint; min: bigint };
}
/** ahead: requests that go before this one, wait: a rough estimate in seconds. Only for a request whose time has come. */
export interface QueuePlace {
  ahead: number;
  wait: number;
}
export type RelayStatus = { state: "unknown" | "queued" | "sent"; queue?: QueuePlace } | { state: "rejected"; reason: string };
/** The relayer sees only the public part. Sending is idempotent by nf1. */
export interface Relay {
  info(): Promise<RelayInfo>;
  /** owner: for a token withdrawal to an address whose token account is in recipient. The relayer creates it if it does not exist.
   *  notBefore: unix, seconds. Sending again with an earlier time speeds up the issue. */
  submit(job: { statement: Statement; proof: Uint8Array; notBefore: number; owner?: string; ticket?: SpentTicket; /** for a coin */ mint?: string; /** nf1 of the issue that pays for it */ gas?: string; /** for a dark order: what the filler sells at */ targets?: Target[] }): Promise<void>;
  status(nf1: string): Promise<RelayStatus>;
  /** Do not wait for notBefore. Only nf1 travels, the relayer already has it. "unknown": it does not hold the request, submit it in full. */
  hurry(nf1: string): Promise<RelayStatus>;
  /** A request to refund an expired order. Anyone on the network can do it. */
  refund(nf1: string): Promise<void>;
  /** Dark orders. All three are safe to repeat. `watched`: the open orders the filler knows the targets of, one list for everyone. */
  limits?: {
    watched(): Promise<string[]>;
    /** the filler has lost the targets */
    share(nf1: string, targets: Target[]): Promise<void>;
    cancel(nf1: string, secret: Uint8Array): Promise<void>;
  };
}
export interface Chain {
  blockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  blockHeight(): Promise<number>;
  balance(address: string): Promise<bigint>;
  tokenAccounts(owner: string): Promise<TokenAccount[]>;
  accounts(keys: string[]): Promise<(RawAccount | null)[]>;
  /** rent of an account with this many bytes, lamports */
  rent(bytes: number): Promise<number>;
  /** Sending the same signed transaction again is safe. */
  send(raw: Uint8Array): Promise<void>;
  status(signature: string): Promise<"ok" | "failed" | "unknown">;
  priority(): Promise<number>;
}
/** The main wallet of the user: a wallet adapter now, Privy later. */
export interface MainWallet {
  address: string;
  sign(tx: Transaction): Promise<Transaction>;
}
export interface Quotes {
  /** Minimum SOL received for this much ZEC if filled in delay seconds. */
  minOut(amountIn: bigint, delay: number): Promise<bigint>;
}
/** A fee below the regular one: the tier service co-signs the deposit. It sees only what goes on chain anyway. */
export interface Discount {
  /** fee_signer of the pool */
  signer(): Promise<string>;
  /** The full transaction without signatures. The answer is a 64-byte signature, the service cannot change the transaction itself. */
  sign(tx: Uint8Array): Promise<Uint8Array>;
}
export interface Ports {
  feed: Feed;
  prover: Prover;
  relay: Relay;
  chain: Chain;
  quotes: Quotes;
  discount?: Discount;
}
