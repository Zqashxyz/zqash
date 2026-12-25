// Opens the app and puts it into the state from the address: #home, #op-wait and so on. The app itself has no such door.
import "../../src/main.tsx";
import { onWallet, setCurrent, walletState } from "../../src/lib/wallet.ts";
import { MAIN, states, type State } from "./states.ts";

const g = globalThis as unknown as { __state: State; __names: string[]; __ready: boolean };
g.__names = Object.keys(states);
const wallet = { name: "Phantom", icon: "/logos/phantom.svg", address: MAIN, sign: async (t: Uint8Array) => t, signMessage: async (m: Uint8Array) => m, disconnect: () => setCurrent(null) };
if (g.__state.main) setCurrent(wallet);
onWallet(() => void walletState());
setTimeout(() => {
  dispatchEvent(new PopStateEvent("popstate", { state: g.__state.nav }));
  setTimeout(() => (g.__ready = true), 150);
}, 150);
