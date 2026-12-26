import type { Problem } from "../protocol.ts";
import { AppError } from "../client.ts";
import { BAGS } from "../bags/types.ts";
import { ORDERS } from "../orders/types.ts";
import { DROPS } from "../drops/types.ts";

type OfCoins = "no-gas" | "coin" | "coins-off";
type OfOrders = "orders-off" | "orders-full" | "order-terms";
const OF_ORDERS = (ORDERS ? {
  "orders-off": "New orders aren’t taken right now. The coin stays in your hidden balance.",
  "orders-full": "There are too many open orders right now. Nothing was spent, try again later.",
  "order-terms": "Check the targets and the time, something doesn’t add up.",
} : {}) as Record<OfOrders, string>;
const COINS = (BAGS ? {
  "no-gas": "Your balance needs a little more SOL for this. The coin stays where it is. Add SOL and try again.",
  coin: "This coin can’t be hidden: its maker can still freeze, print or tax it. Sell it instead.",
  "coins-off": "Coins aren’t taken in right now. What you have hidden can still be taken out.",
} : {}) as Record<OfCoins, string>;
const TEXT: Record<Problem, string> = {
  ...COINS,
  ...OF_ORDERS,
  "backup-first": "Save your account key before you add funds.",
  insufficient: "Not enough in your account for this amount.",
  "too-small": "This amount is too small.",
  "not-cancellable": "This one is already on its way.",
  "no-wallet": "We can't find that wallet in your account.",
  "wrong-key": "This file belongs to another account. Pick the one you just saved.",
  "nothing-to-return": "There's no SOL on this wallet to send back.",
  busy: "This wallet is already being sent back.",
  "bad-address": "This isn't a Solana address.",
  "not-a-key": "This isn't a Zqash account key.",
  damaged: "The key is incomplete or changed. Try another copy.",
  "newer-version": "This key file comes from a newer version. Refresh the page.",
  "password-needed": "This file has a password. Enter it below.",
  "wrong-password": "Wrong password.",
  declined: "You declined it in your wallet. Nothing was sent.",
  "low-sol": "Not enough SOL in your wallet for this amount and the network fee.",
  "low-token": "Not enough of it in your wallet.",
  paused: "Deposits are paused right now. Withdrawals still work.",
  limit: "The pool is at its limit right now. Try a smaller amount.",
  network: "Connection dropped. We'll keep trying, your money is safe.",
  retrying: "Taking longer than usual. We'll keep trying, your money is safe.",
  "new-proof": "The proof got too old to use. We're building a new one, your money hasn't moved.",
  failed: "Solana didn't accept the transaction. Your money didn't move.",
  "has-account": "This device already has another account. Save its key and sign out of it before you open this one.",
  "wallet-limit": "All your wallets are in use. Send one back to get another.",
  "no-ticket": "Sign in with your main wallet once to get fresh wallets.",
  "tickets-elsewhere": "Another account already took this main wallet's fresh wallets for this month. Nothing was sent. Open that account or connect another main wallet. If you continue, you can only withdraw from here.",
  "price-moved": "The price moved. Nothing was spent, try again.",
  "no-answer": "Your wallet didn't answer. Open it and try again.",
  "terms-changed": "Your deposit fee changed. Cancel and add funds again.",
  "drops-holding": DROPS ? "This wallet holds too little of the token right now. Top it up or connect another one." : "",
  "drops-excluded": DROPS ? "This wallet can’t take part in drops." : "",
};
export const problemText = (p: Problem) => TEXT[p];
export const errorText = (e: unknown) => TEXT[e instanceof AppError ? e.problem : "failed"];
