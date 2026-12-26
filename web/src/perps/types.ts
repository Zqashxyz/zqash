/** Known at build time, like the other updates: without VITE_PERPS=1 no screen and no text of this one gets into the site. */
export const PERPS = __PERPS__;
const FLAG = "perps";
/** Opening follows the switch in the admin panel and the country. What is already open is always shown: it must be possible to close it. */
export const perpsOn = (v: { terms?: { flags: string[] } } | null) => __PERPS__ && !!v?.terms?.flags.includes(FLAG);

export interface PerpMarket {
  symbol: string;
  baseDecimals: number;
  baseLotSize: number;
  quoteLotSize: number;
  markPrice: number;
  bestBid: number;
  bestAsk: number;
  maxLeverage: number;
  maintenanceMarginRatioBps: number;
  takerFeeBps: number;
  liquidationFeeBps: number;
  status: string;
}
/** Where the money goes, one step at a time. stopped: nothing is open and nothing moves, the user decides. */
export type Stage = "swap" | "deposit" | "credit" | "in" | "order" | "open" | "stopped" | "close" | "out" | "home" | "arrive" | "sell" | "back";
export type PerpProblem = "network" | "price-moved" | "refused" | "gone" | "country" | "no-gas" | "slow" | "busy";
export interface PerpPosition {
  long: boolean;
  /** coins, a decimal string */
  size: string;
  entry: number;
  mark: number;
  pnl: number;
  liq: number | null;
  funding: number;
}
export interface PerpView {
  index: number;
  address: string;
  symbol: string;
  long: boolean;
  lev: number;
  stage: Stage;
  /** the way back has started */
  leaving: boolean;
  /** millionths of a dollar that travel */
  usd: bigint;
  /** lamports of the margin, while they are not dollars yet */
  sol?: bigint;
  /** the three places the money can be in, as last seen */
  at: { wallet: bigint; balance: bigint; trading: bigint };
  position?: PerpPosition;
  /** after closing: how many coins it was, and what is left of the margin minus the margin, trading fees included */
  closed?: { size: string; result?: bigint };
  problem?: PerpProblem;
}
export interface PerpOrder {
  symbol: string;
  long: boolean;
  lev: number;
  /** lamports that become the margin */
  spend: bigint;
  /** the price on the screen, millionths of a dollar */
  shown: bigint;
}
export interface PerpsCommands {
  perpsGate(): { open: boolean };
  perpsMarkets(): PerpMarket[];
  /** Looks for money of this wallet that this device does not know about. */
  perpsLook(index: number): void;
  perpsOpen(index: number, o: PerpOrder): void;
  /** Close, if there is something to close, and bring everything back. */
  perpsLeave(index: number): void;
  /** Once more, with the money that is already there. */
  perpsAgain(index: number, shown: bigint): void;
}
/** SOL that stays on the wallet for the network: two token accounts and a few transactions. */
export const KEEP = 5_000_000n;
/** GUM takes this from every withdrawal. */
export const WITHDRAWAL = 300_000n;
export const LEVERAGE = [1, 2, 3, 5, 10];
export const STOCKS = new Set(["NVDA", "SPCX"]);
/** The least margin, dollars. GUM takes orders from $5. */
export const LEAST = 5;

const up = (a: number, m: PerpMarket) => (a + m.takerFeeBps + m.liquidationFeeBps) / 10_000;
export interface PerpPlan {
  /** dollars */
  margin: number;
  size: number;
  value: number;
  entry: number;
  liq: number;
  fee: number;
}
/** What the user gets, for the screen. The order itself is counted again in whole lots just before it is signed. */
export function planOf(m: PerpMarket, o: { long: boolean; lev: number; margin: number }): PerpPlan {
  const entry = o.long ? m.bestAsk : m.bestBid, step = m.baseLotSize / 10 ** m.baseDecimals, size = Math.floor((o.margin * o.lev) / entry / step + 1e-9) * step, value = size * entry, fee = (value * m.takerFeeBps) / 10_000;
  // Taken over when what is left is below the maintenance margin and the fees of closing.
  const k = up(m.maintenanceMarginRatioBps, m), money = o.margin - fee, liq = size ? (o.long ? (value - money) / (size * (1 - k)) : (value + money) / (size * (1 + k))) : 0;
  return { margin: o.margin, size, value, entry, liq: Math.max(0, liq), fee };
}
