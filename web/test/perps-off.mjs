// The switch "perps" is Off: nothing can be opened, what is already open can be closed and taken out. The screens with made-up data and the real service, nothing goes to GUM.
//   VITE_NETWORK=mainnet VITE_BAGS=1 VITE_SUPPLY=1 VITE_PERPS=1 npx vite build --mode states, node ../services/tiers/deploy/build.mjs
//   node test/perps-off.mjs <chrome> <screenshots>
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";

const [chrome, shots] = process.argv.slice(2), W = "Em6jV57Fi2FEFj1hem6A8aEdwxoPYmFnqSmuNBXLfZ5z", PORT = 18763;
mkdirSync(shots, { recursive: true });

// 1. The service as it is built for the server. An amount in the wrong format never goes further than the service: 400 means "let through", 451 means "closed".
const dir = mkdtempSync(join(tmpdir(), "perps-off-")), settings = join(dir, "settings.json"), countries = join(dir, "c.csv");
writeFileSync(countries, "1.0.0.0,1.0.0.255,DE\n2.0.0.0,2.0.0.255,US\n");
for (const [flag, codes] of [["off", [451, 451, 451, 400, 400]], ["on", [400, 400, 400, 400, 400]]]) {
  writeFileSync(settings, JSON.stringify({ flags: { supply: "on", perps: flag } }));
  const p = spawn(process.execPath, [new URL("../../services/dist-panel/perps.mjs", import.meta.url).pathname], { env: { ...process.env, ZQASH_SETTINGS: settings, ZQASH_COUNTRIES: countries, ZQASH_BEHIND_PROXY: "1", ZQASH_PERPS_PORT: String(PORT) }, stdio: "ignore" });
  process.once("exit", () => p.kill());
  const ask = async (path, body) => { const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: body ? "POST" : "GET", headers: { "x-forwarded-for": "1.0.0.7" }, ...(body && { body: JSON.stringify(body) }) }); return [r.status, await r.json()]; };
  for (let i = 0; !(await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)); i++) { assert.ok(i < 50, "the service does not start"); await new Promise((f) => setTimeout(f, 200)); }
  assert.deepEqual(await ask("/v1/perps/gate"), [200, { open: flag === "on" }]);
  const got = [];
  for (const [path, body] of [["/account", { owner: "x" }], ["/in/build", { owner: W, account: W, amount: "x" }], ["/in/send", { owner: W, tx: "" }], ["/out/build", { owner: W, account: W, amount: "x" }], ["/out/send", { owner: W, tx: "" }]]) got.push((await ask("/v1/perps" + path, body))[0]);
  assert.deepEqual(got, codes);
  console.log(`service, perps ${flag}: account, in/build, in/send, out/build, out/send:`, got.join(" "));
  p.kill();
  await new Promise((f) => p.once("exit", f));
}

// 2. The screens.
const srv = await serve(0, "dist-states"), url = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const open = async (state) => { const p = await b.newPage({ viewport: { width, height } }); p.setDefaultTimeout(10_000); await p.goto(url + "#" + state); await p.waitForTimeout(700); return p; }, count = (p, id) => p.locator(`[data-test="${id}"]`).locator("visible=true").count();
  let p = await open("wallet-perp-off");
  assert.ok(await count(p, "copy-key"), "the wallet is on the screen");
  assert.equal(await count(p, "go-perp"), 0, "off: no way to open");
  await p.screenshot({ path: `${shots}/${width}-wallet-off.png` });
  // Opened on another device: this one looks for it only when asked.
  assert.equal(await p.evaluate(() => globalThis.__asked.filter((x) => x === "perpsLook").length), 0);
  await p.locator('[data-test="find-perp"]').locator("visible=true").click();
  await p.locator('[data-test="perp-closed"]').locator("visible=true").waitFor();
  assert.deepEqual(await p.evaluate(() => globalThis.__asked.filter((x) => x === "perpsLook")), ["perpsLook"]);
  assert.equal(await count(p, "perp-look-none"), 1, "GUM answered: nothing there");
  p = await open("perp-look-asking");
  assert.deepEqual([await count(p, "perp-look-asking"), await count(p, "perp-look-none"), await count(p, "perp-look-failed")], [1, 0, 0]);
  await p.screenshot({ path: `${shots}/${width}-look-asking.png` });
  // No answer is not "nothing is there", and it can be asked again.
  p = await open("perp-look-failed");
  assert.deepEqual([await count(p, "perp-look-asking"), await count(p, "perp-look-none"), await count(p, "perp-look-failed")], [0, 0, 1]);
  await p.screenshot({ path: `${shots}/${width}-look-failed.png` });
  await p.evaluate(() => void delete globalThis.__state.look);
  await p.locator('[data-test="perp-look"]').locator("visible=true").click();
  await p.locator('[data-test="perp-look-none"]').locator("visible=true").waitFor();
  assert.equal(await p.evaluate(() => globalThis.__asked.filter((x) => x === "perpsLook").length), 2);
  p = await open("perp-form-off");
  assert.equal(await count(p, "perp-closed"), 1);
  assert.equal(await count(p, "perp-open"), 0);
  p = await open("perp-open-off");
  assert.equal(await count(p, "perp-pnl"), 1);
  await p.locator('[data-test="perp-leave"]:enabled').locator("visible=true").click();
  assert.deepEqual(await p.evaluate(() => globalThis.__asked.filter((x) => x === "perpsLeave")), ["perpsLeave"]);
  await p.screenshot({ path: `${shots}/${width}-open-off.png` });
  p = await open("wallet-perp-off-open");
  assert.match(await p.locator('[data-test="go-perp"]').locator("visible=true").innerText(), /See your perp/);
  p = await open("home-perps-off");
  assert.equal(await count(p, "perp"), 1, "an open one stays on Home");
  console.log(width, "screens: off, nothing opens, an open position closes");
}
await b.close();
console.log("OFF IS OFF");
process.exit(0);
