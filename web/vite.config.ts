import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { config } from "./src/config.ts";

const root = new URL(".", import.meta.url).pathname;
// The shared account code lives in neighbouring packages with their own node_modules. We use one copy of the libraries, otherwise PublicKey from different copies do not recognize each other.
const dedupe = ["@solana/spl-token", "@solana/web3.js", "buffer", "react", "react-dom"];
const alias = { "bigint-buffer": root + "node_modules/bigint-buffer/dist/browser.js" };
/** The X button on a page without scripts: the address from the same config. */
const icon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M18.200 2.300h3.300l-7.200 8.200 8.500 11.200h-6.700l-5.200-6.800-6 6.800H1.700l7.700-8.800L1.300 2.300h6.800l4.700 6.200zm-1.200 17.500h1.800L7.100 4.100h-2z"/></svg>';
const social = config.x ? `<a class="social" href="${config.x}" target="_blank" rel="noopener noreferrer" aria-label="Zqash on X">${icon}</a>` : `<a class="social" role="link" aria-disabled="true" aria-label="Zqash on X">${icon}</a>`;

/** A build for screenshots (test/states.mjs): the same screens, but the account worker is replaced with ready data. */
const states = { name: "states", enforce: "pre" as const, resolveId: (id: string, from?: string) => (/^\.\.?\/client\.ts$/.test(id) && from?.startsWith(root + "src/") ? root + "test/states/client.ts" : null) };

/**
 * Two changes in the code of Privy. If a new version of the SDK moves these places, the build stops.
 * 1. The window asks WalletConnect for a list of wallets, even with WalletConnect turned off. Nobody but Privy has to see the IP of the user, so the request is gone
 *    and our own list is in its place. With an empty list the window hides the wallets that are not in this browser.
 * 2. A wallet that is not in the browser. On a computer the window opens the page of the extension only for Phantom, and for the others a link made for phones. Now it is the extension for all of them.
 */
const listings = Object.fromEntries(config.wallets.filter((w) => w.standard).map((w) => {
  const id = w.standard!.toLowerCase();
  return [id, { id, slug: id, name: w.name, homepage: w.install, chains: ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"], mobile: { native: "", universal: "" }, image_url: { sm: w.icon, md: w.icon, lg: w.icon } }];
}));
const edits: [RegExp, string][] = [
  [/await fetch\(\w+\)(?=;return \w+\.ok\?Object\.values\(\(await \w+\.json\(\)\)\.listings\))/, `new Response(${JSON.stringify(JSON.stringify({ listings }))})`],
  [/(?<=\(\{isMobile:\w+,walletConfig:\w+\}\)\{return!\w+)&&"phantom"===\w+\?\.client(?=\})/, ""],
];
const made = new Set<number>();
const privyWindow = {
  name: "privy-window",
  transform(code: string, id: string) {
    if (!id.includes("@privy-io/react-auth")) return null;
    const next = edits.reduce((s, [from, to], i) => s.replace(from, () => (made.add(i), to)), code);
    return next === code ? null : { code: next, map: null };
  },
  buildEnd(e?: Error) { if (!e && process.env.VITE_LOGIN === "privy" && made.size < edits.length) throw new Error("the code of Privy has changed: look at privyWindow in vite.config.ts"); },
};

/** Without the update its worker and the code of its proofs would still be written next to the site, unused. */
const noSupply = { name: "no-supply", enforce: "pre" as const, load: (id: string) => (id === root + "src/supply/worker.ts" ? "export class SupplyDesk {}" : null) };

export default defineConfig(({ mode }) => ({
  plugins: [react(), mode === "production" && privyWindow, mode === "states" && states, !(process.env.VITE_BAGS === "1" && process.env.VITE_SUPPLY === "1") && noSupply, { name: "social", transformIndexHtml: (h: string) => h.replace("<!--x-->", social) }],
  resolve: { dedupe, alias },
  define: { global: "globalThis", __DROPS__: JSON.stringify(process.env.VITE_DROPS === "1"), __BAGS__: JSON.stringify(process.env.VITE_BAGS === "1"), __ORDERS__: JSON.stringify(process.env.VITE_BAGS === "1" && process.env.VITE_ORDERS === "1"), __SUPPLY__: JSON.stringify(process.env.VITE_BAGS === "1" && process.env.VITE_SUPPLY === "1"), __PERPS__: JSON.stringify(process.env.VITE_PERPS === "1") },
  build: {
    target: "es2023",
    sourcemap: false,
    outDir: mode === "probe" || mode === "states" ? `dist-${mode}` : "dist",
    modulePreload: { polyfill: false },
    rolldownOptions: { input: (mode === "probe" ? { probe: root + "test/probe.html" } : mode === "states" ? { states: root + "test/states.html" } : { main: root + "index.html" }) as Record<string, string> },
  },
  // Workers are separate: they have their own, stricter CSP (deploy/app.caddy).
  worker: { format: "es", plugins: () => (process.env.VITE_BAGS === "1" && process.env.VITE_SUPPLY === "1" ? [] : [noSupply]), rolldownOptions: { output: { entryFileNames: "worker/[name]-[hash].js", chunkFileNames: "worker/[name]-[hash].js" } } },
}));
