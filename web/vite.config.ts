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

export default defineConfig(({ mode }) => ({
  plugins: [react(), mode === "states" && states, { name: "social", transformIndexHtml: (h: string) => h.replace("<!--x-->", social) }],
  resolve: { dedupe, alias },
  define: { global: "globalThis" },
  build: {
    target: "es2023",
    sourcemap: false,
    outDir: mode === "probe" || mode === "states" ? `dist-${mode}` : "dist",
    modulePreload: { polyfill: false },
    rolldownOptions: { input: (mode === "probe" ? { probe: root + "test/probe.html" } : mode === "states" ? { states: root + "test/states.html" } : { main: root + "index.html" }) as Record<string, string> },
  },
  // Workers are separate: they have their own, stricter CSP (deploy/app.caddy).
  worker: { format: "es", rolldownOptions: { output: { entryFileNames: "worker/[name]-[hash].js", chunkFileNames: "worker/[name]-[hash].js" } } },
}));
