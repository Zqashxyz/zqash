// Sign-in through Privy: turned on by config.login = "privy" once its settings allow Solana wallet sign-in.
// Privy learns only the main wallet and the IP. The account lives in a worker, neither the key nor fresh wallet addresses get here.
import { useEffect } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useWallets } from "@privy-io/react-auth/solana";
import { config } from "../config.ts";
import { setCurrent } from "./wallet.ts";

const chain = `solana:${config.pool.cluster}` as "solana:devnet" | "solana:mainnet";

function Bridge({ open, onClosed }: { open: boolean; onClosed(): void }) {
  const { ready, authenticated, user, login, logout } = usePrivy(), { wallets } = useWallets();
  useEffect(() => {
    if (!open || !ready) return;
    if (!authenticated) login({ loginMethods: ["wallet"], walletChainType: "solana-only", disableSignup: false });
    onClosed();
  }, [open, ready]);
  const address = user?.wallet?.address, w = wallets.find((x) => x.address === address);
  useEffect(() => {
    if (!ready) return;
    if (!authenticated || !w) return setCurrent(null);
    setCurrent({
      name: w.standardWallet.name,
      address: w.address,
      icon: w.standardWallet.icon,
      sign: async (transaction) => (await w.signTransaction({ transaction, chain })).signedTransaction,
      signMessage: async (message) => (await w.signMessage({ message })).signature,
      disconnect: () => void logout(),
    });
  }, [ready, authenticated, w?.address]);
  return null;
}
export default function PrivyLogin(p: { open: boolean; onClosed(): void }) {
  return (
    <PrivyProvider
      appId={config.privyAppId}
      config={{
        loginMethods: ["wallet"],
        appearance: { theme: "light", accentColor: "#1B1A1A", walletChainType: "solana-only", walletList: ["phantom", "solflare", "backpack", "jupiter", "detected_solana_wallets"] },
        externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
        embeddedWallets: { solana: { createOnLogin: "off" }, ethereum: { createOnLogin: "off" } },
      }}
    >
      <Bridge {...p} />
    </PrivyProvider>
  );
}
