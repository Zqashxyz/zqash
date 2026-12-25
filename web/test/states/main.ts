// Opens the app and puts it into the state from the address: #home, #op-wait and so on. The app itself has no such door.
import "../../src/main.tsx";
import { onWallet, setCurrent, walletState } from "../../src/lib/wallet.ts";
import { MAIN, states, type State } from "./states.ts";

const g = globalThis as unknown as { __state: State; __names: string[]; __ready: boolean }, s = g.__state;
g.__names = Object.keys(states);
// Wallets found in the browser, like on the design.
for (const name of s.wallets ?? ["Phantom", "Solflare"]) {
  const account = { address: MAIN, publicKey: new Uint8Array(32), chains: ["solana:devnet"], features: [] };
  const connect = () => (s.wallet === "hang" ? new Promise(() => {}) : s.wallet === "deny" ? Promise.reject(Object.assign(new Error("User rejected the request."), { code: 4001 })) : Promise.resolve({ accounts: [account] }));
  const detail = (api: { register(w: object): void }) => api.register({ version: "1.0.0", name, icon: "data:image/svg+xml;base64,", chains: ["solana:devnet"], accounts: [], features: { "standard:connect": { connect }, "solana:signTransaction": {} } });
  dispatchEvent(Object.assign(new Event("wallet-standard:register-wallet"), { detail }));
  addEventListener("wallet-standard:app-ready", (e) => detail((e as CustomEvent).detail));
}
const wallet = { name: "Phantom", icon: "/logos/phantom.svg", address: s.view ? MAIN : "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJos9fQ2", sign: async (t: Uint8Array) => t, signMessage: async (m: Uint8Array) => m, disconnect: async () => setCurrent(null) };
if (g.__state.main) setCurrent(wallet);
onWallet(() => void walletState());
setTimeout(() => {
  dispatchEvent(new PopStateEvent("popstate", { state: g.__state.nav }));
  setTimeout(() => (g.__ready = true), 150);
}, 150);
