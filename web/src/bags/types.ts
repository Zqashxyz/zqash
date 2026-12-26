/** Known at build time: without VITE_BAGS=1 no screen and no text of this update gets into the site. The admin panel then decides who sees it. */
export const BAGS = __BAGS__;
const FLAG = "bags";
/** Hiding a new coin follows the switch in the admin panel. A coin that is already hidden is always shown: it must be possible to take it out. */
export const bagsOn = (v: { terms?: { flags: string[] } } | null) => __BAGS__ && !!v?.terms?.flags.includes(FLAG);

/** What is known about a coin. The label is written by whoever made the coin, so its address is always shown next to it. */
export interface CoinLabel {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
}
export interface BagView extends CoinLabel {
  asset: number;
  total: bigint;
  available: bigint;
  /** no more than this at once */
  max: bigint;
  /** dollars per whole coin, absent when nobody knows */
  usd?: number;
  /** how many times the coin was hidden in total, how many of them by this account, and how many different wallets of other people did it, 0 when nothing in the vault is theirs any more */
  deposits: number;
  mine: number;
  others: number;
}
/** A coin on a fresh wallet. */
export interface WalletCoin extends CoinLabel {
  amount: bigint;
  /** false: the pool does not take it, its maker keeps some power over it */
  plain: boolean;
  /** false: the program takes no coins at all right now */
  open: boolean;
  /** wallets of other people that hid the same coin, 0 when nothing in the vault is theirs any more */
  others: number;
  /** what hiding it costs, lamports */
  cost: bigint;
}
export interface BagsCommands {
  coinsOn(index: number): WalletCoin[];
  hideAndReturn(index: number, mints: string[]): string;
  takeOut(asset: number, amount: bigint, delay: number): string;
}
