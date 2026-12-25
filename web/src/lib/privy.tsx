// Sign-in in the window of Privy. It is loaded only when somebody signs in or out: opening an account with a key never asks Privy for anything.
// Privy learns the main wallet and the IP. The account lives in a worker, neither the key nor fresh wallet addresses get here.
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, useLogin, usePrivy, type PrivyClientConfig, type WalletListEntry } from "@privy-io/react-auth";
import { SolanaAdapterConnector } from "@privy-io/react-auth/solana";
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";
import { AppError } from "../client.ts";
import { config } from "../config.ts";
import { refused } from "./wallet.ts";

type Who = { wallet: string; address: string };
export interface Privy {
  /** Opens the window. `shown` is called when it is on the screen. null: closed without a sign-in. `unable`: the wallet is connected, but there is no signature or Privy did not take it. AppError: the wallet refused or failed. */
  pick(shown: () => void): Promise<(Who & { unable?: boolean }) | null>;
  /** Is somebody signed in already? */
  inside(): boolean;
  leave(): Promise<void>;
  /** Takes Privy off the page. A wallet that answers after its window was closed has nobody to talk to. */
  close(): void;
}
const until = async <T,>(f: () => T | undefined | false | null, ms = 5000): Promise<T> => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    const x = f();
    if (x) return x;
    if (Date.now() > end) throw new Error("privy: no answer");
  }
};

type Sign = (...l: { account: { address: string } }[]) => Promise<unknown>;
/** How the open window ends, whoever is the first to say it: Privy or the wallet. One for the page: the SDK keeps the wallets of its first start, also after Privy was taken off the page. */
const end: { signer: Who | null; ok(signedIn: boolean): void; no(e: unknown): void; over: Promise<never> } = { signer: null, ok() {}, no() {}, over: new Promise(() => {}) };
/**
 * The same wallet for Privy, and we see what it answers: the window does not tell the app about a refusal, and to the user it says that the wallet has no accounts.
 * A refusal ends the window, the page says the rest in our own words. And the other way round: with the window every question ends. The SDK signs in one at a time,
 * a wallet that was closed without an answer would block every next sign-in until a reload.
 */
function watched(w: Wallet): Wallet {
  const { "standard:connect": connecting, "solana:signMessage": signing } = w.features as { "standard:connect": { connect(...l: unknown[]): Promise<unknown> }; "solana:signMessage"?: { signMessage: Sign } };
  const connect = (...l: unknown[]) => { const { no, over } = end; return Promise.race([connecting.connect(...l), over]).catch((e) => { no(new AppError(refused(e) ? "declined" : "no-answer")); throw e; }); };
  const signMessage: Sign = (...l) => {
    const { no, over } = end;
    end.signer = { wallet: w.name, address: l[0]!.account.address };
    return Promise.race([signing!.signMessage(...l), over]).catch((e) => { if (refused(e)) no(new AppError("declined")); throw e; });
  };
  return { version: w.version, name: w.name, icon: w.icon, chains: w.chains, features: { ...w.features, "standard:connect": { ...connecting, connect }, ...(signing && { "solana:signMessage": { ...signing, signMessage } }) }, get accounts() { return w.accounts; } };
}

function Bridge({ done, close }: { done(p: Privy): void; close(): void }) {
  const privy = usePrivy();
  const { login } = useLogin({
    onComplete: () => end.ok(true),
    // Closed by the user: if the sign-in was already done by then, it counts. Any other code: Privy itself has failed.
    onError: (code) => (code === "exited_auth_flow" ? end.ok(now.current.authenticated) : end.no(new Error(code))),
  });
  const now = useRef({ ...privy, login });
  now.current = { ...privy, login };
  useEffect(() => {
    if (!privy.ready) return;
    done({
      close,
      inside: () => now.current.authenticated,
      async leave() {
        if (now.current.authenticated) {
          await now.current.logout();
          await until(() => !now.current.authenticated);
        }
        close();
      },
      async pick(shown) {
        const got = new Promise<boolean>((ok, no) => Object.assign(end, { ok, no, signer: null }));
        end.over = got.then(() => Promise.reject(new Error("the window is closed")));
        end.over.catch(() => {});
        now.current.login({ loginMethods: ["wallet"], walletChainType: "solana-only" });
        await until(() => document.getElementById("privy-modal-content"));
        shown();
        // The wallet that signed, by its name: two wallets in one browser may hold the same address.
        try {
          return (await got) ? end.signer : null;
        } catch (e) {
          // The wallet is known, but it could not sign or Privy did not take the signature. That must not keep people out.
          if (!(e instanceof AppError) && end.signer) return { ...end.signer, unable: true };
          throw e;
        }
      },
    });
  }, [privy.ready]);
  return null;
}

let opened: { first: string | undefined; privy: Promise<Privy>; close(): void } | undefined;
/**
 * `first`: the wallet of the pressed button. `login` of this SDK cannot open the window on one wallet (preSelectedWalletId exists only in the types of connectWallet, and it is dropped there),
 * so this wallet stands first. After it what is in this browser, then the rest, to install or to open in the app. Without a name whatever is on the page already will do.
 * Privy has its own place on the page, outside of the app: it can break or be blocked and the app does not notice.
 */
export function openPrivy(first?: string): Promise<Privy> {
  if (opened && (first === undefined || opened.first === first)) return opened.privy;
  opened?.close();
  // The last used wallet would jump over the chosen one.
  Object.keys(localStorage).filter((k) => /^privy:.*:recent-login/.test(k)).forEach((k) => localStorage.removeItem(k));
  const here = getWallets().get().filter((w) => "standard:connect" in w.features && w.chains.some((c) => c.startsWith("solana:")));
  const list = config.wallets.filter((k) => k.standard).map((k) => ({ id: k.standard!.toLowerCase(), at: k.name === first ? 0 : here.some((w) => w.name.startsWith(k.standard!)) ? 1 : 3 }));
  const walletList = [...list, { id: "detected_solana_wallets", at: 2 }].sort((a, b) => a.at - b.at).map((x) => x.id as WalletListEntry);
  const connectors = here.map((w) => new SolanaAdapterConnector(watched(w), false));
  const settings: PrivyClientConfig = {
    loginMethods: ["wallet"],
    appearance: { theme: "light", accentColor: "#1B1A1A", landingHeader: "Connect your wallet", showWalletLoginFirst: true, walletChainType: "solana-only", walletList },
    externalWallets: { solana: { connectors: { onMount() {}, onUnmount() {}, get: () => connectors } }, walletConnect: { enabled: false } },
    embeddedWallets: { solana: { createOnLogin: "off" }, ethereum: { createOnLogin: "off" } },
  };
  const box = document.body.appendChild(document.createElement("div"));
  let fail: (e: unknown) => void;
  const root = createRoot(box, { onUncaughtError: (e) => fail(e) });
  const mine: NonNullable<typeof opened> = {
    first,
    close() {
      if (opened === mine) opened = undefined;
      // Later: this may be called from inside of its own event.
      setTimeout(() => { root.unmount(); box.remove(); });
    },
    privy: new Promise((ok, no) => {
      fail = no;
      root.render(<PrivyProvider appId={config.privyAppId} config={settings}><Bridge done={ok} close={() => mine.close()} /></PrivyProvider>);
    }),
  };
  return (opened = mine).privy;
}
/** Takes Privy off the page, ready or not. */
export const closePrivy = () => opened?.close();
