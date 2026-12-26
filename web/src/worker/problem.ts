import type { Problem } from "../protocol.ts";

const known = new Set<string>([
  "backup-first", "insufficient", "too-small", "not-cancellable", "no-wallet", "wrong-key", "nothing-to-return", "busy", "bad-address",
  "not-a-key", "damaged", "newer-version", "password-needed", "wrong-password", "declined", "has-account", "retrying", "wallet-limit", "no-ticket", "tickets-elsewhere", "drops-holding", "drops-excluded", ...(__BAGS__ ? ["no-gas", "coin", "coins-off"] : []), ...(__SUPPLY__ ? ["low-sol", "low-token"] : []), ...(__ORDERS__ ? ["orders-off", "order-terms"] : []),
]);
/** The internal error text into a reason the user understands. */
export function problemOf(text: string): Problem {
  const t = text.replace(/^key file: /, "");
  if (known.has(t)) return t as Problem;
  if (__ORDERS__ && t === "orders are off") return "orders-off";
  if (__ORDERS__ && t === "orders are full") return "orders-full";
  if (t === "price moved") return "price-moved";
  if (t === "not enough SOL") return "low-sol";
  if (/lower than your tier|discount/.test(t)) return "terms-changed";
  // The relayer sent nothing: the account itself builds a new proof with the same notes.
  if (t === "stale root" || t === "order deadline") return "new-proof";
  if (/transaction expired|swap would fail/.test(t)) return "failed";
  const code = parseInt(t.match(/custom program error: 0x([0-9a-f]+)/i)?.[1] ?? "", 16);
  if (code === 107) return "paused";
  if (code === 108) return "limit";
  if (code === 109) return "too-small";
  if (/could not find account|InvalidAccountData|IncorrectProgramId|invalid account data/i.test(t)) return "low-token";
  if (code === 1 || /no record of a prior credit|insufficient (lamports|funds)/i.test(t)) return "low-sol";
  if (/HTTP|nodes|Failed to fetch|NetworkError|Load failed|timed? ?out|abort/i.test(t)) return "network";
  if (/transaction failed|simulation failed/i.test(t)) return "failed";
  return "retrying";
}
