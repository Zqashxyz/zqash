/** Known at build time, like Bags: without VITE_ORDERS=1 no screen and no text of this update gets into the site. It sells hidden coins, so it needs VITE_BAGS=1 too. */
export const ORDERS = __ORDERS__;
const FLAG = "orders";
/** Placing follows the switch in the admin panel. An order that exists is always shown: it must be possible to cancel it. */
export const ordersOn = (v: { terms?: { flags: string[] }; orderFee?: bigint; market?: Market } | null) => __ORDERS__ && !!v?.terms?.flags.includes(FLAG) && v.orderFee !== undefined && !!v.market?.open;

/** The pool right now. */
export interface Market {
  open: boolean;
  /** how much more SOL fits into the pool: a sale above it waits */
  room: bigint;
}
export interface OrderPart {
  amount: bigint;
  /** the least SOL for this part */
  minOut: bigint;
  /** sold for */
  got?: bigint;
  signature?: string;
}
export interface OrderView {
  id: string;
  asset: number;
  amount: bigint;
  /** unix, seconds */
  deadline: number;
  time: number;
  state: "open" | "sold" | "cancelled" | "expired";
  cancelling: boolean;
  parts: OrderPart[];
  back?: bigint;
}
export interface OrdersCommands {
  /** worth: lamports the coins cost now, 0 when nobody knows */
  placeOrder(asset: number, parts: { amount: bigint; minOut: bigint }[], life: number, worth: bigint): string;
  cancelOrder(id: string): void;
}
