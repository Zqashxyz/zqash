// Builds tiers and the admin panel into dist-panel/. The server needs only Node 24.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const root = new URL("../../", import.meta.url).pathname, out = root + "dist-panel", page = root + "../web/admin/";
rmSync(out, { recursive: true, force: true });
mkdirSync(out + "/page", { recursive: true });
await build({
  absWorkingDir: root, entryPoints: ["tiers/bin/tiers.ts", "tiers/bin/ticket-key.ts", "drops/bin/drops.ts", "perps/bin/perps.ts", "admin/bin/admin.ts", "admin/bin/password.ts"], entryNames: "[name]", outdir: out, bundle: true, platform: "node", format: "esm", target: "node24", outExtension: { ".js": ".mjs" }, legalComments: "none",
  alias: { "bigint-buffer": root + "node_modules/bigint-buffer/dist/browser.js" },
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url), __filename = import.meta.filename, __dirname = import.meta.dirname;' },
});
await build({
  absWorkingDir: root, entryPoints: [page + "admin.ts"], outfile: out + "/page/admin.js", bundle: true, minify: true, platform: "browser", format: "iife", target: "es2022", legalComments: "none", nodePaths: [root + "node_modules"],
  define: { global: "globalThis" }, inject: [root + "tiers/deploy/buffer.mjs"],
});
copyFileSync(root + "../crates/hold-wasm/js/zqash_hold.wasm", out + "/zqash_hold.wasm");
for (const f of ["index.html", "admin.css", "inter.woff2", "figtree.woff2", "icon.svg"]) copyFileSync(page + f, out + "/page/" + f);
