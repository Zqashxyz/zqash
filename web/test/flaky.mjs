// The relayer did not answer the opening requests of the screen: the button must come alive by itself. We open an account with money from a key file and send nothing.
//   node test/flaky.mjs <chrome> <site> <key file of an account with at least 0.06 SOL>
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const [chrome, url, keyFile] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext(), p = await c.newPage();
let failing = false, failed = 0;
await c.route("**/v1/info", (r) => (failing && failed < 2 ? (failed++, r.abort()) : r.continue()));
await p.goto(url);
await p.locator('[data-test="have-key"]').click();
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await p.waitForFunction(() => /Balance/.test(document.body.innerText) && document.querySelector('[data-test="go-issue"]'), null, { timeout: 60_000 });
await p.waitForTimeout(4000);
failing = true;
await p.locator('[data-test="go-issue"]').click();
await p.locator("#amount").fill("0.05");
const ok = await p.locator('[data-test="issue"]:enabled').waitFor({ timeout: 25_000 }).then(() => true, () => false);
console.log("requests dropped:", failed, "| button", ok ? "alive" : "dead");
await b.close();
assert.ok(failed > 0, "the drop did not work, the check checked nothing");
assert.ok(ok, "the button stayed disabled");
