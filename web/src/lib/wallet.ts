// The main wallet of the user. It is always connected through Wallet Standard. With VITE_LOGIN=privy the wallet also signs in to Privy
// (lib/privy.tsx). When Privy is blocked or silent, the wallet is connected without it: sign-in never stands between people and their money.
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from "@wallet-standard/features";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { config, type WalletApp } from "../config.ts";
import { AppError, setSigner } from "../client.ts";

export interface MainWallet {
  name: string;
  address: string;
  icon: string;
  sign(tx: Uint8Array): Promise<Uint8Array>;
  signMessage(m: Uint8Array): Promise<Uint8Array>;
  /** Resolves when Privy has closed the session too. The app does not have to wait. */
  disconnect(): Promise<void>;
}
type Usable = Wallet & { features: StandardConnectFeature & SolanaSignTransactionFeature & Partial<StandardDisconnectFeature & StandardEventsFeature & SolanaSignMessageFeature> };
export interface WalletState {
  current: MainWallet | null;
  /** wallets found in the browser */
  found: Usable[];
  /** Sign-in on its way. connect: the wallet asks to connect, sign: it asks to sign the message, check: Privy checks it, list: the common window is open. */
  step: { name: string; at: "connect" | "sign" | "check" | "list" } | null;
  /** The user switched to another account in the wallet: sign in again. */
  switched: boolean;
}
const KEY = "zqash:wallet", ADDRESS = KEY + ":address", chain = `solana:${config.pool.cluster}` as const;
const usable = (w: Wallet): w is Usable => "standard:connect" in w.features && "solana:signTransaction" in w.features;
const known = (name: string) => config.wallets.find((k) => k.standard && name.startsWith(k.standard));

let state: WalletState = { current: null, found: [], step: null, switched: false };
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

// ---------- Privy ----------
// Known at build time: without Privy its code does not get into the build. The release script tells the builds apart by the name of this file, assets/privy-*.js.
const load = import.meta.env?.VITE_LOGIN === "privy" ? () => import("./privy.tsx").then((m) => m.openPrivy()) : null;
let down = false, leaving: Promise<void> = Promise.resolve();
const within = <T,>(ms: number, p: Promise<T>) => new Promise<T>((ok, no) => { const t = setTimeout(() => no(new Error("no answer")), ms); p.then(ok, no).finally(() => clearTimeout(t)); });
/** The SDK keeps silent when its address is cut off (a blocker, a network filter). A plain request fails at once, then nobody waits. */
const reachable = () => new Promise<never>((_, no) => void fetch("https://auth.privy.io/api/v1/apps/" + config.privyAppId, { headers: { "privy-app-id": config.privyAppId }, credentials: "omit" }).catch(no));
/** After the first silence we do not make people wait that long again. */
const privy = async () => { try { const p = await within(down ? 1500 : 8000, Promise.race([load!(), reachable()])); down = false; return p; } catch (e) { down = true; throw e; } };
const direct = (e: unknown) => console.info("Privy is not available, the wallet is connected directly:", e instanceof Error ? e.message : e);
/** Wallets have no common code for a refusal. 4001 comes from Phantom, Solflare and Backpack. */
const refused = (e: any) => e?.code === 4001 || /reject|declin|denied|cancel/i.test(String(e?.message ?? e));

async function signIn(w: Usable, account: WalletAccount, current: () => boolean) {
  const ask = w.features["solana:signMessage"];
  if (!ask) return;
  let p, text, signature;
  try {
    await leaving;
    p = await privy();
    text = await within(8000, p.message(account.address));
  } catch (e) { return direct(e); }
  if (!current()) return;
  set({ step: { name: w.name, at: "sign" } });
  try {
    signature = (await ask.signMessage({ account, message: new TextEncoder().encode(text) }))[0]!.signature;
  } catch (e) {
    // A hardware wallet may be unable to sign messages: that is not a refusal.
    if (refused(e)) throw new AppError("declined");
    return direct(e);
  }
  if (!current()) return;
  set({ step: { name: w.name, at: "check" } });
  await within(10_000, p.enter(text, signature, w.name)).catch(direct);
}
function wipe() {
  Object.keys(localStorage).filter((k) => k.startsWith("privy:")).forEach((k) => localStorage.removeItem(k));
  document.cookie.split("; ").map((c) => c.split("=")[0]!).filter((k) => k.startsWith("privy-")).forEach((k) => (document.cookie = `${k}=; path=/; max-age=0`));
}
async function signOut() {
  if (!load || !localStorage.getItem("privy:token")) return;
  await privy().then((p) => within(5000, p.leave())).catch(() => {});
  // Whatever Privy answered, nothing about the session stays in this browser.
  if (!state.current) wipe();
}

/** The account leaves this device: the main wallet and the session in Privy go with it. */
export async function forgetWallet() {
  await within(4000, Promise.resolve(state.current?.disconnect())).catch(() => {});
  wipe();
}

// ---------- wallet ----------
let off = () => {}, attempt = 0;
function use(w: Usable, account: WalletAccount) {
  off();
  localStorage.setItem(KEY, w.name);
  localStorage.setItem(ADDRESS, account.address);
  const drop = () => {
    off();
    off = () => {};
    attempt++;
    localStorage.removeItem(KEY);
    localStorage.removeItem(ADDRESS);
    setCurrent(null);
    return (leaving = signOut());
  };
  set({ switched: false });
  setCurrent({
    name: w.name,
    address: account.address,
    icon: known(w.name)?.icon ?? w.icon,
    sign: async (transaction) => (await w.features["solana:signTransaction"].signTransaction({ account, transaction, chain }))[0]!.signedTransaction,
    signMessage: async (message) => (await w.features["solana:signMessage"]!.signMessage({ account, message }))[0]!.signature,
    disconnect() {
      void w.features["standard:disconnect"]?.disconnect().catch(() => {});
      return drop();
    },
  });
  // The user switched accounts in the wallet itself.
  off = w.features["standard:events"]?.on("change", ({ accounts }) => {
    if (!accounts || accounts[0]?.address === account.address) return;
    if (accounts[0] && !load) return use(w, accounts[0]);
    // Privy knows the previous address: the new one has to sign in by itself.
    void drop();
    if (accounts[0]) set({ switched: true });
  }) ?? off;
}
/** true: the wallet is connected. false: another attempt has replaced this one. A refusal is an AppError. */
export async function connect(w: Usable) {
  const mine = ++attempt, current = () => mine === attempt;
  set({ step: { name: w.name, at: "connect" } });
  // Privy loads while the user looks at the window of the wallet.
  if (load) void load().catch(() => {});
  try {
    const { accounts } = await w.features["standard:connect"].connect().catch((e) => { throw new AppError(refused(e) ? "declined" : "no-answer"); });
    const a = accounts[0] ?? w.accounts[0];
    if (!a) throw new AppError("no-answer");
    if (load && current()) await signIn(w, a, current);
    if (!current()) return false;
    use(w, a);
    return true;
  } finally {
    if (current()) set({ step: null });
  }
}
/** The common window of Privy with every wallet found in the browser. "down": Privy does not answer or there is nothing to choose from, show our own list. */
export async function moreWallets(): Promise<"connected" | "closed" | "down"> {
  if (!load || !state.found.length) return "down";
  const mine = ++attempt, current = () => mine === attempt;
  set({ step: { name: "", at: "list" } });
  try {
    await leaving;
    let p;
    try { p = await privy(); } catch (e) { return direct(e), "down"; }
    const got = await p.pick(), w = got?.wallet as unknown as Usable | undefined, a = w?.accounts.find((x) => x.address === got!.address);
    if (!w || !a || !current()) return "closed";
    use(w, a);
    return "connected";
  } catch (e) {
    return direct(e), "down";
  } finally {
    if (current()) set({ step: null });
  }
}
/** Quietly connects the wallet of the last visit, without windows and without Privy. */
async function reconnect(w: Usable) {
  const { accounts } = await w.features["standard:connect"].connect({ silent: true }), a = accounts[0] ?? w.accounts[0];
  if (!a || state.current || state.step) return;
  // Another account is chosen in the wallet now: with Privy it signs in first.
  if (!load || a.address === localStorage.getItem(ADDRESS)) use(w, a);
}
export function startWallets() {
  const api = getWallets(), scan = () => {
    const found = api.get().filter(usable);
    set({ found });
    const last = found.find((w) => w.name === localStorage.getItem(KEY));
    if (last && !state.current && !state.step) void reconnect(last).catch(() => {});
  };
  api.on("register", scan);
  api.on("unregister", scan);
  scan();
}

const mobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
export interface Choice {
  name: string;
  icon: string;
  /** present when the wallet is in this browser */
  connect?: () => Promise<boolean>;
  /** otherwise a link: the site inside the wallet app on a phone, the download page on a computer */
  href?: string;
  hint?: "Open in app" | "Install";
}
/** The buttons of the sign-in screen, for example choices(state, ["Phantom", "Solflare", "Backpack"]). Without names: everything found, then what can be installed. */
export function choices({ found }: WalletState, names?: string[]): Choice[] {
  const here = (w: Usable): Choice => ({ name: w.name, icon: known(w.name)?.icon ?? w.icon, connect: () => connect(w) });
  const away = (k: WalletApp): Choice => (mobile && k.browse ? { name: k.name, icon: k.icon, href: k.browse(location.origin + "/"), hint: "Open in app" } : { name: k.name, icon: k.icon, href: k.install!, hint: "Install" });
  const of = (k: WalletApp) => found.find((f) => f.name.startsWith(k.standard!)), list = config.wallets.filter((k) => k.standard);
  if (names) return names.map((n) => list.find((k) => k.name === n)!).map((k) => { const w = of(k); return w ? here(w) : away(k); });
  return [...found.map(here), ...list.filter((k) => !of(k)).map(away)];
}
