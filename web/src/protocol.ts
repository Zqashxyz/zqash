// What travels between the page and the account worker. Notes and spending secrets never get here,
// keys only on an explicit click on "copy" (keyText, walletSecret).
import type { BagView, BagsCommands, CoinLabel } from "./bags/types.ts";
import type { Market, OrderView, OrdersCommands } from "./orders/types.ts";
import type { PerpView, PerpsCommands } from "./perps/types.ts";
import type { DropsCommands } from "./drops/types.ts";
import type { SupplyCommands, SupplyView } from "./supply/types.ts";
import type { TermsCommands, TermsView } from "./token/types.ts";

export type Step = "wallet" | "checking" | "adding" | "proof" | "asking" | "scheduled" | "sending" | "swapping" | "done" | "refunded" | "cancelled";
export interface OpView {
  id: string;
  kind: "deposit" | "return" | "issue" | "withdraw" | "convert" | "merge" | "hide" | "take" | "topup" | "limit" | "fee";
  step: Step;
  asset: number;
  amount: bigint;
  /** how much SOL came out of the ZEC swap */
  amountOut?: bigint;
  to?: string;
  from?: string;
  walletIndex?: number;
  /** unix, seconds: it is not sent before this time */
  notBefore: number;
  /** the relayer works on one request at a time: how many go before this one and a rough wait in seconds */
  queue?: { ahead: number; wait: number };
  problem?: Problem;
  canCancel: boolean;
  /** an issue with a coin: asset and amount are of the coin, this is the SOL next to it */
  gas?: bigint;
  /** a return with coins that go in unsold */
  coins?: (CoinLabel & { amount: bigint; done: boolean })[];
  createdAt: number;
  signature?: string;
  seen: boolean;
}
export interface WalletView {
  index: number;
  address: string;
  state: "coming" | "active" | "returned";
  balance?: bigint;
  /** how much SOL arrived on the wallet */
  issued: bigint;
  time: number;
}
export interface HistoryView {
  type: "deposit" | "return" | "issue" | "withdraw" | "convert" | "refund" | "drop" | "hide" | "take" | "topup" | "placed" | "sold" | "unsold";
  asset: number;
  amount: bigint;
  amountOut?: bigint;
  /** sold: the SOL that came in */
  got?: bigint;
  address?: string;
  walletIndex?: number;
  signature: string;
  time: number;
}
export interface View {
  backedUp: boolean;
  /** pool data was received at least once since opening */
  synced: boolean;
  online: boolean;
  balance: Record<number, { total: bigint; available: bigint }>;
  relayFee: Record<number, bigint>;
  wallets: WalletView[];
  ops: OpView[];
  history: HistoryView[];
  /** absent until the terms service answers */
  terms?: TermsView;
  /** hidden coins, the names of all coins in the history, the fee for taking one out */
  bags?: BagView[];
  labels?: Record<number, CoinLabel>;
  takeFee?: bigint;
  /** dark orders: the list, the fee, the least SOL of a target, the state of the pool, dollars for a SOL and for coins */
  orders?: OrderView[];
  orderFee?: bigint;
  orderMin?: bigint;
  market?: Market;
  solUsd?: number;
  prices?: Record<number, number>;
  perps?: PerpView[];
  /** the token of the project, hidden: by everyone and by this account */
  supply?: SupplyView;
}
export type Problem =
  | "backup-first" | "insufficient" | "too-small" | "not-cancellable" | "no-wallet" | "wrong-key" | "nothing-to-return" | "busy" | "bad-address"
  | "not-a-key" | "damaged" | "newer-version" | "password-needed" | "wrong-password"
  | "declined" | "low-sol" | "low-token" | "paused" | "limit" | "network" | "retrying" | "failed" | "has-account"
  | "wallet-limit" | "no-ticket" | "tickets-elsewhere" | "price-moved" | "terms-changed" | "new-proof" | "no-answer" | "drops-holding" | "drops-excluded" | "no-gas" | "coin" | "coins-off" | "orders-off" | "orders-full" | "order-terms";

/** The history of a fresh wallet as seen by anyone who opens Solscan. */
export interface Trace {
  transactions: number;
  addresses: number;
  fromPool: boolean;
  /** main wallets of the user: we searched for them */
  mains: string[];
  found: boolean;
}
export interface Inspect {
  sol: bigint;
  /** rent of empty token accounts: comes back together with SOL */
  extra: bigint;
  tokens: { mint: string; amount: bigint }[];
}
export interface Commands extends TermsCommands, DropsCommands, BagsCommands, OrdersCommands, SupplyCommands, PerpsCommands {
  boot(): { hasKey: boolean };
  create(): void;
  /** The key file. The page hands it to the browser or to the share sheet and does not read it. */
  keyFile(password?: string): Blob;
  /** For browsers inside wallet apps that cannot save a file. */
  keyText(): string;
  confirmBackup(source: File | string, password?: string): void;
  restore(source: File | string, password?: string): void;
  deposit(asset: number, amount: bigint, from: string): string;
  /** Opens the wallet window: only on a click. */
  sign(id: string, from: string): void;
  issue(asset: number, amount: bigint, delay: number): string;
  sendBack(index: number): string;
  withdraw(asset: number, amount: bigint, to: string, delay: number): string;
  hurry(id: string): void;
  retry(id: string): void;
  cancel(id: string): void;
  seen(id: string): void;
  max(asset: number): bigint;
  quote(amount: bigint): bigint;
  mainBalance(address: string): Record<number, bigint>;
  walletSecret(index: number): string;
  inspect(index: number): Inspect;
  trace(index: number): Trace;
  forget(): void;
}
export type Command = keyof Commands;
export type ToWorker = { id: number; cmd: Command; args: unknown[] } | { signed: number; tx?: Uint8Array; error?: string } | { visible: boolean };
export type FromWorker = { id: number; ok: unknown } | { id: number; error: Problem } | { view: View | null } | { sign: number; tx: Uint8Array; from: string } | { signMessage: number; message: Uint8Array; from: string };
