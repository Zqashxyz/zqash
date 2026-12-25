// The main wallet of the user. One interface with either Wallet Standard or Privy (lib/privy.tsx) behind it.
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from "@wallet-standard/features";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { config } from "../config.ts";
import { setSigner } from "../client.ts";

export interface MainWallet {
  name: string;
  address: string;
  icon: string;
  sign(tx: Uint8Array): Promise<Uint8Array>;
  signMessage(m: Uint8Array): Promise<Uint8Array>;
  disconnect(): void;
}
type Usable = Wallet & { features: StandardConnectFeature & SolanaSignTransactionFeature & Partial<StandardDisconnectFeature & StandardEventsFeature & SolanaSignMessageFeature> };
export interface WalletState {
  current: MainWallet | null;
  /** wallets found in the browser */
  found: Usable[];
}
const KEY = "zqash:wallet", chain = `solana:${config.pool.cluster}` as const;
const usable = (w: Wallet): w is Usable => "standard:connect" in w.features && "solana:signTransaction" in w.features;

let state: WalletState = { current: null, found: [] };
const listeners = new Set<() => void>();
export const walletState = () => state;
export const onWallet = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
function set(s: Partial<WalletState>) {
  state = { ...state, ...s };
  listeners.forEach((f) => f());
}
export function setCurrent(w: MainWallet | null) {
  const mine = (from: string) => { if (from !== w!.address) throw new Error("another address"); };
  setSigner(w && { tx: async (tx, from) => (mine(from), w.sign(tx)), message: async (m, from) => (mine(from), w.signMessage(m)) });
  set({ current: w });
}

let off = () => {};
function use(w: Usable, account: WalletAccount) {
  off();
  localStorage.setItem(KEY, w.name);
  setCurrent({
    name: w.name,
    address: account.address,
    icon: config.wallets.find((k) => k.standard && w.name.startsWith(k.standard))?.icon ?? w.icon,
    sign: async (transaction) => (await w.features["solana:signTransaction"].signTransaction({ account, transaction, chain }))[0]!.signedTransaction,
    signMessage: async (message) => (await w.features["solana:signMessage"]!.signMessage({ account, message }))[0]!.signature,
    disconnect() {
      off();
      off = () => {};
      localStorage.removeItem(KEY);
      void w.features["standard:disconnect"]?.disconnect().catch(() => {});
      setCurrent(null);
    },
  });
  // The user switched accounts in the wallet itself.
  off = w.features["standard:events"]?.on("change", ({ accounts }) => {
    if (!accounts) return;
    if (accounts[0]) use(w, accounts[0]);
    else state.current?.disconnect();
  }) ?? off;
}
export async function connect(w: Usable, silent = false) {
  const { accounts } = await w.features["standard:connect"].connect(silent ? { silent } : undefined);
  const a = accounts[0] ?? w.accounts[0];
  if (a) use(w, a);
  return !!a;
}
/** Looks for wallets and quietly connects the previous one, without windows. */
export function startWallets() {
  const api = getWallets(), scan = () => {
    const found = api.get().filter(usable);
    set({ found });
    const last = found.find((w) => w.name === localStorage.getItem(KEY));
    if (last && !state.current) void connect(last, true).catch(() => {});
  };
  api.on("register", scan);
  api.on("unregister", scan);
  scan();
}
