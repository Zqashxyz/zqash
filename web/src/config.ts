import devnet from "../../services/deploy/pool.devnet.json";
import mainnet from "../../services/deploy/pool.mainnet.json";
import type { PoolFile } from "../../services/client/pool.ts";

export interface WalletApp {
  name: string;
  /** name in Wallet Standard */
  standard: string;
  install: string;
  /** open the site inside a mobile wallet */
  browse?: (url: string) => string;
  /** where to click to add a fresh wallet */
  steps: string[];
}
const enc = encodeURIComponent;
/** Chosen at build time: VITE_NETWORK=mainnet or devnet (default). */
export const NETWORKS = {
  devnet: { pool: devnet as PoolFile, relay: "https://relay.zqash.xyz", ticketKey: "88ddd7459318945de61f50de366e149c6f21a9b6757094828f39f57c485a7815", rpc: ["https://api.devnet.solana.com"], maxDeposit: {} as Record<number, bigint> },
  // The largest single deposit while there is no external audit. The program itself limits the whole pool.
  mainnet: { pool: mainnet as PoolFile, relay: "https://relay.zqash.xyz/main", ticketKey: "a6f68636b2e6929bb8105754dfcf01dfa657ff00a02707b7c979540f2755896d", rpc: ["https://solana-rpc.publicnode.com"], maxDeposit: { 1: 5_000_000_000n, 2: 40_000_000n } as Record<number, bigint> },
};
export const network = NETWORKS[import.meta.env?.VITE_NETWORK === "mainnet" ? "mainnet" : "devnet"];

/** Everything that changes without editing code. No secrets here: the file goes to the browser. */
export const config = {
  /** rpc: public nodes. Do not put a provider key here and do not send these requests through our server: it would see whose wallets they are. Add a new address to deploy/app.caddy too. */
  ...network,
  /** "wallet": straight through the wallet. "privy": through Privy, once Solana sign-in is on in its settings. */
  login: (import.meta.env?.VITE_LOGIN === "privy" ? "privy" : "wallet") as "wallet" | "privy",
  privyAppId: import.meta.env?.VITE_PRIVY_APP_ID ?? "",
  /** X address. Empty: the button is visible but leads nowhere. */
  x: "https://x.com/Zqashxyz",
  /** Random issue delay, seconds. */
  delay: { min: 120, max: 600 },
  assets: {
    1: { symbol: "SOL", decimals: 9, minDeposit: 100_000_000n, minIssue: 50_000_000n, ladder: ["0.05", "0.1", "0.2", "0.3", "0.5", "1", "2", "3", "5", "10", "20", "50"] },
    2: { symbol: "ZEC", decimals: 8, minDeposit: 1_000_000n, minIssue: 500_000n, ladder: ["0.005", "0.01", "0.02", "0.05", "0.1", "0.2", "0.5", "1", "2", "5", "10"] },
  },
  /** Key import into these four was checked by hand. The commented ones wait for a manual check: until then they are not even in the build. */
  wallets: [
    { name: "Phantom", standard: "Phantom", install: "https://phantom.com/download", browse: (u) => `https://phantom.app/ul/browse/${enc(u)}?ref=${enc(u)}`, steps: ["Tap your avatar, then Manage Accounts", "Tap +, then Import Private Key", "Choose Solana, paste the key, tap Import"] },
    { name: "Solflare", standard: "Solflare", install: "https://solflare.com/download", browse: (u) => `https://solflare.com/ul/v1/browse/${enc(u)}?ref=${enc(u)}`, steps: ["New to Solflare? Create a wallet there before you import", "Tap the wallet name, Add wallet, Import existing wallets", "Choose Private key, paste it and import"] },
    { name: "Backpack", standard: "Backpack", install: "https://backpack.app/download", browse: (u) => `https://backpack.app/ul/v1/browse/${enc(u)}?ref=${enc(u)}`, steps: ["Open the wallet list, then Add new Solana wallet", "Choose Import, then Private key", "Paste the key, tap Import"] },
    { name: "Jupiter Wallet", standard: "Jupiter", install: "https://jup.ag/mobile", steps: ["Tap Add New Wallet, then Import Existing Wallet", "Choose Private Key", "Paste the key, tap Next, then Confirm"] },
    // { name: "Axiom", standard: "", install: "", steps: ["Portfolio, then Wallets", "Import Wallet", "Paste the key"] },
    // { name: "Trojan", standard: "", install: "", steps: ["Wallets, then Import Wallet", "Paste the key", "+ Import Wallet"] },
    // { name: "GMGN", standard: "", install: "", steps: ["Wallet Manager, then Import wallet", "Paste the key"] },
    // { name: "Terminal", standard: "", install: "", steps: ["Wallets, then Import wallet", "Choose Solana", "Paste the key"] },
  ] as WalletApp[],
};
const suffix = config.pool.cluster === "mainnet" ? "" : `?cluster=${config.pool.cluster}`;
export const solscan = (kind: "account" | "tx", id: string) => `https://solscan.io/${kind}/${id}${suffix}`;
