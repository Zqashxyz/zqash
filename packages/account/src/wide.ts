declare const __BAGS__: boolean;
/** The site sets it at build time (web/vite.config.ts): without it nothing of bags.ts gets into the files of the site. Services and tests always have it. */
export const BAGS: boolean = typeof __BAGS__ === "undefined" ? true : __BAGS__;
declare const __ORDERS__: boolean;
/** Dark orders, the same way. They work with coins, so without those they are off too. */
export const ORDERS: boolean = BAGS && (typeof __ORDERS__ === "undefined" ? true : __ORDERS__);
declare const __SUPPLY__: boolean;
/** Dark Supply (hold.ts), the same way. It is about hidden coins, so it needs them. */
export const SUPPLY: boolean = BAGS && (typeof __SUPPLY__ === "undefined" ? true : __SUPPLY__);
/** Asset numbers from here on belong to coins that anyone can add. */
export const FIRST_WIDE = 256;
/** What the pool data says about such a coin. */
export interface CoinInfo {
  mint: Uint8Array;
  decimals: number;
  /** Token-2022, otherwise SPL Token */
  t22: boolean;
}
