// The main wallet of the user. With VITE_LOGIN=privy every button opens the window of Privy (lib/privy.tsx) and the wallet signs in there.
// When Privy is blocked or silent, the wallet is connected directly through Wallet Standard: sign-in never stands between people and their money.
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
  /** Sign-in on its way. load: the window of Privy is on its way, open: it is on the screen, connect: without Privy, the wallet itself asks to connect. `name`: the pressed button, empty for More wallets. */
  step: { name: string; at: "load" | "open" | "connect" } | null;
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
const sdk = import.meta.env?.VITE_LOGIN === "privy" ? () => import("./privy.tsx") : null;
let down = false, leaving: Promise<void> = Promise.resolve();
const within = <T,>(ms: number, p: Promise<T>) => new Promise<T>((ok, no) => { const t = setTimeout(() => no(new Error("no answer")), ms); p.then(ok, no).finally(() => clearTimeout(t)); });
/** The SDK keeps silent when its address is cut off (a blocker, a network filter). A plain request fails at once, then nobody waits. It is made every time: the SDK may be on the page already while its address is gone. */
async function reachable() {
  const r = await fetch("https://auth.privy.io/api/v1/apps/" + config.privyAppId, { headers: { "privy-app-id": config.privyAppId }, credentials: "omit" });
  if (r.status >= 500) throw new Error("status " + r.status);
}
/** After the first silence we do not make people wait that long again. */
async function privy(first?: string) {
  try {
    const [p] = await within(down ? 1500 : 8000, Promise.all([sdk!().then((m) => m.openPrivy(first)), reachable()]));
    down = false;
    return p;
  } catch (e) {
    down = true;
    throw e;
  }
}
const direct = (e: unknown) => console.info("Privy is not available, the wallet is connected directly:", e instanceof Error ? e.message : e);
/** Wallets have no common code for a refusal. 4001 comes from Phantom, Solflare and Backpack. */
export const refused = (e: any) => e?.code === 4001 || /reject|declin|denied|cancel/i.test(String(e?.message ?? e));

function wipe() {
  Object.keys(localStorage).filter((k) => k.startsWith("privy:")).forEach((k) => localStorage.removeItem(k));
  document.cookie.split("; ").map((c) => c.split("=")[0]!).filter((k) => k.startsWith("privy-")).forEach((k) => (document.cookie = `${k}=; path=/; max-age=0`));
}
async function signOut() {
  if (!sdk || !localStorage.getItem("privy:token")) return;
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
    if (accounts[0] && !sdk) return use(w, accounts[0]);
    // Privy knows the previous address: the new one has to sign in by itself.
    void drop();
    if (accounts[0]) set({ switched: true });
  }) ?? off;
}
/** The window of a wallet can be closed without a word, and then its promise never ends. The page has the focus again: a few seconds more and we stop waiting. */
const answered = <T,>(p: Promise<T>) => new Promise<T>((ok, no) => {
  const stop = () => no(new AppError("no-answer")), back = () => void setTimeout(stop, 4000), t = setTimeout(stop, 60_000);
  addEventListener("focus", back);
  p.then(ok, no).finally(() => { clearTimeout(t); removeEventListener("focus", back); });
});
/** Without Privy. true: the wallet is connected. false: another attempt has replaced this one. A refusal is an AppError. */
export async function connect(w: Usable) {
  const mine = ++attempt, current = () => mine === attempt;
  set({ step: { name: w.name, at: "connect" } });
  try {
    const { accounts } = await answered(w.features["standard:connect"].connect().catch((e) => { throw new AppError(refused(e) ? "declined" : "no-answer"); }));
    const a = accounts[0] ?? w.accounts[0];
    if (!a) throw new AppError("no-answer");
    if (!current()) return false;
    use(w, a);
    return true;
  } catch (e) {
    if (!current()) return false;
    throw e;
  } finally {
    if (current()) set({ step: null });
  }
}
/** The window of Privy, from the first request to its end. An error: Privy does not answer. */
async function pick(name: string, current: () => boolean) {
  await leaving;
  let p = await privy(name);
  // A session without a wallet of ours, for example after cleared settings: it has to go first.
  if (p.inside()) {
    await within(8000, p.leave());
    p = await privy(name);
  }
  if (!current()) return false;
  const got = await p.pick(() => { if (current()) set({ step: { name, at: "open" } }); });
  const w = got && state.found.find((x) => x.name === got.wallet), a = w && w.accounts.find((x) => x.address === got.address);
  if (!a || !current()) {
    void p.leave().catch(() => {});
    return false;
  }
  // A hardware wallet may be unable to sign messages. That is not a refusal, the wallet itself is connected.
  if (got.unable) direct("no signature, or it was not taken"), p.close();
  use(w, a);
  return true;
}
/** closed: the window was closed or another button was pressed. down: Privy does not answer and this wallet is not in the browser, show our own list. */
export type Entered = "connected" | "closed" | "down";
/** The button of a wallet, it stands first in the window. Without a name: More wallets. */
export async function enter(name = ""): Promise<Entered> {
  const mine = ++attempt, current = () => mine === attempt;
  if (sdk) {
    set({ step: { name, at: "load" } });
    try {
      return (await pick(name, current)) ? "connected" : "closed";
    } catch (e) {
      if (!current()) return "closed";
      void sdk().then((m) => m.closePrivy()).catch(() => {});
      if (e instanceof AppError) throw e;
      direct(e);
    } finally {
      if (current()) set({ step: null });
    }
  }
  const k = config.wallets.find((x) => x.name === name), w = k && state.found.find((f) => f.name.startsWith(k.standard!));
  if (!w) return "down";
  return (await connect(w)) ? "connected" : "closed";
}
/** Quietly connects the wallet of the last visit, without windows and without Privy. */
async function reconnect(w: Usable) {
  const { accounts } = await w.features["standard:connect"].connect({ silent: true }), a = accounts[0] ?? w.accounts[0];
  if (!a || state.current || state.step) return;
  // Another account is chosen in the wallet now: with Privy it signs in first.
  if (!sdk || a.address === localStorage.getItem(ADDRESS)) use(w, a);
}
export function startWallets() {
  // The window of Privy opens our site inside a wallet app with its own marks in the address. With them it would start by itself there, next to the pressed button.
  const u = new URL(location.href), marks = [...u.searchParams.keys()].filter((k) => k.startsWith("privy_"));
  marks.forEach((k) => u.searchParams.delete(k));
  if (marks.length) history.replaceState(history.state, "", u);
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
/** The buttons of the sign-in screen. They look the same whether the wallet is in this browser or not, the window of Privy sorts it out. */
export const BUTTONS = config.wallets.filter((k) => ["Phantom", "Solflare", "Backpack"].includes(k.name));
/** Our own list, for the time when Privy does not answer: everything found in the browser, then what can be installed. */
export function choices({ found }: WalletState): Choice[] {
  const here = (w: Usable): Choice => ({ name: w.name, icon: known(w.name)?.icon ?? w.icon, connect: () => connect(w) });
  const away = (k: WalletApp): Choice => (mobile && k.browse ? { name: k.name, icon: k.icon, href: k.browse(location.origin + "/"), hint: "Open in app" } : { name: k.name, icon: k.icon, href: k.install!, hint: "Install" });
  return [...found.map(here), ...config.wallets.filter((k) => k.standard && !found.some((f) => f.name.startsWith(k.standard!))).map(away)];
}
