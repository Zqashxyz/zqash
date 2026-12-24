// Opens a wallet extension in a separate profile and runs the import steps. The wallet is from a test vector and holds no money.
//   node wallet-ext.mjs <chrome> <extension folder> <screenshot folder> <steps.json>
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
const [chrome, ext, out, stepsFile] = process.argv.slice(2);
const v = JSON.parse(readFileSync(new URL("../test/vectors/account.json", import.meta.url), "utf8"))[0].wallets[0];
const { start, steps } = JSON.parse(readFileSync(stepsFile, "utf8"));
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "zqwallet-")), {
  executablePath: chrome, headless: true, viewport: { width: 1000, height: 800 },
  args: ["--no-sandbox", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], ignoreDefaultArgs: ["--disable-extensions"],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 30000 }));
const id = new URL(worker.url()).host;
const name = ext.split("/").pop();
let p = await ctx.newPage();
await p.goto(`chrome-extension://${id}/${start}`);
await new Promise((r) => setTimeout(r, 4000));
if (p.isClosed()) p = ctx.pages().at(-1);
const dump = async () => console.log("  screen:", (await p.locator("body").innerText()).replace(/\s+/g, " ").slice(-330), "\n  fields:", await p.locator("input,textarea").evaluateAll((e) => e.map((x) => `${x.tagName}[${x.type}|${x.name}|${x.placeholder}]`).join(" ")));
let n = 0;
console.log(name, id, p.url());
await dump();
for (const s of steps) {
  try {
    if (s.click) await p.getByText(s.click, { exact: s.exact ?? false }).nth(s.nth ?? 0).click({ timeout: 8000 });
    if (s.css) await p.locator(s.css).nth(s.nth ?? 0).click({ timeout: 8000 });
    if (s.fill) await p.locator(s.fill).nth(s.nth ?? 0).fill(s.text === "KEY" ? v.export : s.text, { timeout: 8000 });
    if (s.type) await p.keyboard.type(s.type);
    if (s.goto) await p.goto(`chrome-extension://${id}/${s.goto}`);
    if (s.xy) await p.mouse.click(...s.xy);
    if (s.last) p = ctx.pages().at(-1);
  } catch (e) { console.log("  FAILED", JSON.stringify(s), e.message.split("\n")[0]); }
  await p.waitForTimeout(s.wait ?? 1500);
  await p.screenshot({ path: `${out}/${name}-${++n}.png` });
  console.log(JSON.stringify(s));
  await dump();
}
const text = (await p.locator("body").innerText()) + (await p.content());
console.log("expected address", v.address, "| found in full:", text.includes(v.address), "| start and end:", text.includes(v.address.slice(0, 4)) && text.includes(v.address.slice(-4)));
await ctx.close();
