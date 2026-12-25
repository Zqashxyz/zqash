// Sign-in through Privy. It is loaded only when somebody signs in or out: opening an account with a key never asks Privy for anything.
// Privy learns the main wallet and the IP. The account lives in a worker, neither the key nor fresh wallet addresses get here.
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, useLogin, useLoginWithSiws, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useWallets } from "@privy-io/react-auth/solana";
import { config } from "../config.ts";

const chain = `solana:${config.pool.cluster}` as "solana:devnet" | "solana:mainnet";
const settings: PrivyClientConfig = {
  loginMethods: ["wallet"],
  appearance: { theme: "light", accentColor: "#1B1A1A", landingHeader: "Connect your wallet", showWalletLoginFirst: true, walletChainType: "solana-only", walletList: ["detected_solana_wallets", "phantom", "solflare", "backpack", "jupiter"] },
  externalWallets: { solana: { connectors: toSolanaWalletConnectors() }, walletConnect: { enabled: false } },
  embeddedWallets: { solana: { createOnLogin: "off" }, ethereum: { createOnLogin: "off" } },
};
type Connected = ReturnType<typeof useWallets>["wallets"][number]["standardWallet"];
export interface Privy {
  /** the text the wallet signs to sign in */
  message(address: string): Promise<string>;
  enter(message: string, signature: Uint8Array, wallet: string): Promise<void>;
  /** The common window with every wallet. null: the user closed it. */
  pick(): Promise<{ wallet: Connected; address: string } | null>;
  leave(): Promise<void>;
}
const until = async <T,>(f: () => T | undefined | false, ms = 5000): Promise<T> => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    const x = f();
    if (x) return x;
    if (Date.now() > end) throw new Error("privy: no answer");
  }
};

function Bridge({ done }: { done(p: Privy): void }) {
  const privy = usePrivy(), siws = useLoginWithSiws(), { wallets } = useWallets(), picked = useRef<(address: string | null) => void>(undefined);
  const { login } = useLogin({
    onComplete: ({ user, loginAccount }) => picked.current?.((loginAccount && "address" in loginAccount && loginAccount.address) || user.wallet?.address || null),
    onError: () => picked.current?.(null),
  });
  const now = useRef({ ...privy, ...siws, login, wallets });
  now.current = { ...privy, ...siws, login, wallets };
  useEffect(() => {
    if (!privy.ready) return;
    const leave = async () => {
      if (!now.current.authenticated) return;
      await now.current.logout();
      await until(() => !now.current.authenticated);
    };
    done({
      leave,
      async message(address) {
        await leave();
        return now.current.generateSiwsMessage({ address, chain });
      },
      async enter(message, signature, wallet) {
        await now.current.loginWithSiws({ message, signature: btoa(String.fromCharCode(...signature)), walletClientType: wallet, connectorType: "solana_adapter" });
      },
      async pick() {
        await leave();
        const address = await new Promise<string | null>((ok) => {
          picked.current = ok;
          now.current.login({ loginMethods: ["wallet"], walletChainType: "solana-only" });
        });
        picked.current = undefined;
        if (!address) return null;
        return { address, wallet: (await until(() => now.current.wallets.find((w) => w.address === address))).standardWallet };
      },
    });
  }, [privy.ready]);
  return null;
}
let opened: Promise<Privy> | undefined;
/** Has its own place on the page, outside of the app: Privy can break or be blocked and the app does not notice. */
export const openPrivy = () =>
  (opened ??= new Promise((ok, no) => {
    const box = document.body.appendChild(document.createElement("div"));
    createRoot(box, { onUncaughtError: no }).render(<PrivyProvider appId={config.privyAppId} config={settings}><Bridge done={ok} /></PrivyProvider>);
  }));
