import type { MyPlan, SiteConfig } from "../../../services/tiers/client.ts";

/** The terms of the user as the page sees them. Without token this is the beta: the same terms for everyone. */
export interface TermsView extends MyPlan {
  /** the main wallet it was computed for */
  wallet?: string;
  poolFeeBps: number;
  /** deposits are closed in the program: Add funds and Send it back do not pass, withdrawals do */
  paused: boolean;
  /** active wallets now */
  active: number;
  plans?: NonNullable<SiteConfig["plans"]>;
  token?: NonNullable<SiteConfig["token"]>;
  flags: string[];
}
export interface TermsCommands {
  /** Which main wallet is connected. Opens no windows. */
  terms(wallet: string | null): void;
  /** Sign-in with a signature: only on a click. */
  signIn(wallet: string): void;
  buyQuote(lamports: bigint): { out: string; minOut: string; impactPct: number };
  /** Opens the wallet window: only on a click. Returns the transaction signature. */
  buy(lamports: bigint, minOut: string, wallet: string): string;
}
