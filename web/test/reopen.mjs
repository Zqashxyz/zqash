// Opens an account from a key file in a clean browser and shows what is in it. Sends nothing.
//   node test/reopen.mjs <chrome> <site> <key file> <screenshot.png> <text that must appear>
import { chromium } from "playwright-core";

const [chrome, url, keyFile, shot, text] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), p = await b.newPage({ viewport: { width: 390, height: 844 } });
await p.goto(url);
await p.locator('[data-test="have-key"]').click();
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
const ok = await p.getByText(text).locator("visible=true").nth(0).waitFor({ timeout: 40_000 }).then(() => true, () => false);
await p.screenshot({ path: shot, fullPage: true });
console.log((await p.locator("main, #root, body").first().innerText()).replace(/\s+/g, " "));
for (const h of await p.locator('a.item[href*="/tx/"]').evaluateAll((l) => l.map((a) => a.innerText.split("\n")[0] + " " + new URL(a.href).pathname.split("/").at(-1)))) console.log("  ", h);
await b.close();
process.exit(ok ? 0 : 1);
