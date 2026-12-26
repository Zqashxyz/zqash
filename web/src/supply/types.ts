/** Known at build time, like Bags: without VITE_SUPPLY=1 no screen and no text of this update gets into the site. It is about hidden coins, so it needs VITE_BAGS=1 too. */
export const SUPPLY = __SUPPLY__;
export const FLAG = "supply";
/** The number of the token on the screens until somebody hides it for the first time and it gets a real one. */
export const PENDING = 255;

export interface TierInfo {
  name: string;
  minUsd: number;
  wallets: number;
  feeBps: number;
}
export interface SupplyView {
  /** the number of the token among the coins */
  asset: number;
  /** what this account has hidden */
  hidden: bigint;
  /** the tier it is enough for, and the next one with the amount that is missing */
  tier?: TierInfo;
  next?: TierInfo & { more: bigint };
  /** Wallets of this tier open at this time, unix seconds: the tokens were hidden after the period began. */
  ticketsFrom?: number;
  /** Until then there are enough fresh wallets already, taken with the main wallet. */
  kept?: boolean;
  /** when the next period of fresh wallets begins */
  nextPeriod: number;
  /** a proof is being made right now */
  proving?: boolean;
  /** snapshots since the last drop, and how many of them count this account */
  drops?: { of: number; counted: number };
  /** the same for everyone, straight from the chain */
  all?: { hidden: bigint; supply: bigint; vault: string };
}
export interface SupplyCommands {
  /** Tokens on the main wallet. */
  supplyBalance(wallet: string): bigint;
  /** From the main wallet into the account. The next step is sign(), as with a deposit. */
  hideTokens(amount: bigint, wallet: string): string;
}
export const supplyOf = (v: { supply?: SupplyView } | null) => (__SUPPLY__ ? v?.supply : undefined);
