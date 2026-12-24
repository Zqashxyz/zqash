// The ZEC rate did not arrive on the initial try: the screen must ask again. We open an account with money from a key file and send nothing.
//   node test/flaky-quote.mjs <chrome> <site> <key file of an account with at least 0.006 ZEC>
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const [chrome, url, keyFile] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext(), p = await c.newPage();
let failed = 0;
await c.route("**/feed/rates.json", (r) => (failed < 2 ? (failed++, r.abort()) : r.continue()));
await p.goto(url);
await p.locator('[data-test="have-key"]').click();
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await p.locator('[data-test="go-issue"]').click();
await p.waitForFunction(() => document.querySelector("#amount")?.value); // the site filled in its own amount, typing is possible now
await p.locator("#amount").fill("0.005");
const ok = await p.waitForFunction(() => /at least\s*0\.\d+ SOL/.test(document.body.innerText), null, { timeout: 25_000 }).then(() => true, (e) => (console.log(String(e).slice(0, 200)), false));
console.log("rate requests dropped:", failed, "| rate on the screen:", ok);
await b.close();
assert.ok(failed > 0, "the drop did not work, the check checked nothing");
assert.ok(ok, "the rate did not appear");
