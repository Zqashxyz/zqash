// Builds the services into dist/: one file each, with the WASM verifier next to them. The server needs only Node 24.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const root = new URL("../", import.meta.url).pathname, out = root + "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
await build({
  absWorkingDir: root,
  entryPoints: ["indexer", "relayer", "filler", "background", "ctl"].map((n) => `src/bin/${n}.ts`),
  outdir: out, bundle: true, platform: "node", format: "esm", target: "node24", outExtension: { ".js": ".mjs" }, legalComments: "none",
  // We do not ship a native module to the server, the pure JS version is used.
  alias: { "bigint-buffer": root + "node_modules/bigint-buffer/dist/browser.js" },
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url), __filename = import.meta.filename, __dirname = import.meta.dirname;' },
});
copyFileSync(root + "../crates/wasm/js/zqash_prover.wasm", out + "/zqash_prover.wasm");
