import devnet from "../../services/deploy/pool.devnet.json";
import mainnet from "../../services/deploy/pool.mainnet.json";
import type { PoolFile } from "../../services/client/pool.ts";

export interface WalletApp {
  name: string;
  /** a shorter name for a small tile */
  label?: string;
  url: string;
  icon: string;
  /** Name in Wallet Standard. Absent: a trading terminal, you cannot connect with it, only import a key into it. */
  standard?: string;
  install?: string;
  terminal?: boolean;
  /** open the site inside a mobile wallet */
  browse?: (url: string) => string;
  /** where to click to add a fresh wallet */
  steps: string[];
}
const enc = encodeURIComponent;
/** Chosen at build time: VITE_NETWORK=mainnet or devnet (default). */
export const NETWORKS = {
  devnet: { pool: devnet as PoolFile, relay: "https://relay.zqash.xyz", ticketKey: "88ddd7459318945de61f50de366e149c6f21a9b6757094828f39f57c485a7815", rpc: ["https://api.devnet.solana.com"], rpcWithout: [] as string[], maxDeposit: {} as Record<number, bigint> },
  // The largest single deposit while there is no external audit. The program itself limits the whole pool.
  mainnet: { pool: mainnet as PoolFile, relay: "https://relay.zqash.xyz/main", ticketKey: "a6f68636b2e6929bb8105754dfcf01dfa657ff00a02707b7c979540f2755896d", rpc: ["https://solana-rpc.publicnode.com", "https://solana.api.pocket.network"], rpcWithout: ["getTokenAccountsByOwner"], maxDeposit: { 1: 5_000_000_000n, 2: 40_000_000n } as Record<number, bigint> },
};
export const network = NETWORKS[import.meta.env?.VITE_NETWORK === "mainnet" ? "mainnet" : "devnet"];

/** Everything that changes without editing code. No secrets here: the file goes to the browser. */
export const config = {
  /** rpc: public nodes, the next one is asked only while the previous one does not answer. rpcWithout: PublicNode refuses this method, tokens are found in the history of the wallet. Do not put a provider key here and do not send these requests through our server: it would see whose wallets they are. Add a new address to deploy/app.caddy too. */
  ...network,
  /** "wallet": straight through the wallet. "privy": through Privy, once Solana sign-in is on in its settings. */
  login: (import.meta.env?.VITE_LOGIN === "privy" ? "privy" : "wallet") as "wallet" | "privy",
  privyAppId: import.meta.env?.VITE_PRIVY_APP_ID ?? "",
  x: "https://x.com/Zqashxyz",
  /** The landing page and its sections. */
  site: { home: "https://zqash.xyz/", how: "https://zqash.xyz/how-it-works", faq: "https://zqash.xyz/#faq" },
  /** Random issue delay, seconds. */
  delay: { min: 120, max: 600 },
  assets: {
    1: { symbol: "SOL", decimals: 9, minDeposit: 100_000_000n, minIssue: 50_000_000n, ladder: ["0.05", "0.1", "0.2", "0.3", "0.5", "1", "2", "3", "5", "10", "20", "50"] },
    2: { symbol: "ZEC", decimals: 8, minDeposit: 1_000_000n, minIssue: 500_000n, ladder: ["0.005", "0.01", "0.02", "0.05", "0.1", "0.2", "0.5", "1", "2", "5", "10"] },
  },
  /** Where a fresh wallet can be used. The order is the order on the screen. */
  wallets: [
    { name: "Phantom", url: "https://phantom.com", icon: "/logos/phantom.svg", standard: "Phantom", install: "https://phantom.com/download", browse: (u) => `https://phantom.app/ul/browse/${enc(u)}?ref=${enc(u)}`, steps: ["Tap your avatar, then Manage Accounts", "Tap +, then Import Private Key", "Choose Solana, paste the key, tap Import"] },
    { name: "Solflare", url: "https://solflare.com", icon: "/logos/solflare.svg", standard: "Solflare", install: "https://solflare.com/download", browse: (u) => `https://solflare.com/ul/v1/browse/${enc(u)}?ref=${enc(u)}`, steps: ["New to Solflare? Create a wallet there before you import", "Tap the wallet name, Add wallet, Import existing wallets", "Choose Private key, paste it and import"] },
    { name: "Backpack", url: "https://backpack.app", icon: "/logos/backpack.svg", standard: "Backpack", install: "https://backpack.app/download", browse: (u) => `https://backpack.app/ul/v1/browse/${enc(u)}?ref=${enc(u)}`, steps: ["Open the wallet list, then Add new Solana wallet", "Choose Import, then Private key", "Paste the key, tap Import"] },
    { name: "Jupiter Wallet", label: "Jupiter", url: "https://jup.ag", icon: "/logos/jupiter.svg", standard: "Jupiter", install: "https://jup.ag/mobile", steps: ["Tap Add New Wallet, then Import Existing Wallet", "Choose Private Key", "Paste the key, tap Next, then Confirm"] },
    { name: "Axiom", url: "https://axiom.trade", icon: "/logos/axiom.svg", terminal: true, steps: ["Portfolio, then Wallets", "Import Wallet", "Paste the key"] },
    { name: "GMGN", url: "https://gmgn.ai", icon: "/logos/gmgn.png", terminal: true, steps: ["Wallet Manager, then Import wallet", "Paste the key"] },
    { name: "Terminal", url: "https://trade.padre.gg", icon: "/logos/terminal.svg", terminal: true, steps: ["Wallets, then Import wallet", "Choose Solana", "Paste the key"] },
    // An empty slot matters: in a taken one the key replaces the wallet that was there.
    { name: "BasedBot", url: "https://basedbot.app", icon: "/logos/basedbot.svg", terminal: true, steps: ["Wallet, then an empty slot", "Import a wallet", "Paste the key"] },
  ] as WalletApp[],
};
const suffix = config.pool.cluster === "mainnet" ? "" : `?cluster=${config.pool.cluster}`;
export const solscan = (kind: "account" | "tx", id: string) => `https://solscan.io/${kind}/${id}${suffix}`;
