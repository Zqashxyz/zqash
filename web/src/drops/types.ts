/** Known at build time: without VITE_DROPS=1 no screen and no text of this update gets into the site. The admin panel then decides who sees it. */
export const DROPS = __DROPS__;
export const FLAG = "drops";

export interface DropsMe {
  connected: boolean;
  since?: number;
  /** units of ZEC that wait until the sum is worth sending */
  saved?: bigint;
}
/** The same numbers for everyone. */
export interface DropsPublic {
  treasury: string;
  minHoldUsd: number;
  received: bigint;
  receivedZec: bigint;
  distributed: bigint;
  payouts: number;
  income: { at: number; asset: number; amount: bigint; sig: string }[];
  sent: { at: number; amount: bigint; sig: string }[];
}
export interface DropsView extends DropsPublic {
  /** absent: this device has no pass for the connected wallet */
  me?: DropsMe;
}
export interface DropsCommands {
  drops(wallet: string | null): DropsView;
  /** Opens the wallet window: only on a click. */
  dropsJoin(wallet: string): void;
  dropsLeave(wallet: string): void;
}
