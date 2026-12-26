/** Where the user is. Lives in the browser history state and never in the page address: sign-in and the browser history would see it there. */
export type Page = "home" | "wallets" | "history" | "key" | "tiers" | "drops";
export type PanelAt = { at: "add" | "issue" | "withdraw" | "pick" | "connect" | "hide" } | { at: "confirm" | "perp"; index: number } | { at: "take" | "order"; asset: number } | { at: "op"; id: string };
export interface Nav {
  page: Page;
  /** what is open in the right column, on a phone: a full screen sheet */
  panel?: PanelAt;
  /** the chosen wallet on the Wallets page; `det`: opened by a click, a phone shows it instead of the list */
  sel?: number;
  det?: boolean;
  /** the sign out question is open */
  sure?: boolean;
  /** before the account. more: our own list of wallets, Privy does not answer; ready: the account was just made */
  start?: "more" | "ready";
}
/** What screens can do with it. */
export interface Go {
  page(p: Page): void;
  panel(p: PanelAt): void;
  close(): void;
  wallet(index: number): void;
  op(id: string): void;
  sendBack(index: number): void;
  signOut(): void;
  connect(): void;
}
