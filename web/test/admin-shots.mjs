// The admin panel on the stand of services/scripts/drops-fork.ts (--stay): the dry run of Drops and the switch of Bags.
//   node test/admin-shots.mjs <chrome> <password file> <screenshot folder>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [chrome, password, shots, url = "http://127.0.0.1:9481"] = process.argv.slice(2), problems = [];
mkdirSync(shots, { recursive: true });
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const phone = width < 820, c = await b.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, timezoneId: "UTC" }), p = await c.newPage();
  p.setDefaultTimeout(30_000);
  p.on("pageerror", (e) => problems.push(e.message));
  const snap = async (name) => {
    // The message about saving or logging in goes away first.
    await p.waitForTimeout(6000);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    await p.screenshot({ path: `${shots}/${width}-${name}.png`, fullPage: true });
    console.log("screen", width, name, "overflow", wide);
    assert.ok(wide <= 0, name);
  };
  await p.goto(url + "/admin/#drops");
  await p.locator("input[type=password]").fill(readFileSync(password, "utf8").trim());
  await p.getByRole("button", { name: "Log in" }).click();
  await p.getByRole("heading", { name: "Dry run" }).waitFor();
  assert.ok(await p.locator("table").count(), "the dry run has a table");
  await snap("admin-drops");
  // Bags are off: not a word about them on the page of limits.
  const word = async () => { await p.goto(url + "/admin/#limits"); await p.getByText("Pool, on chain").waitFor(); return /\bBags\b/.test(await p.locator("main").innerText()); };
  const flag = async (v) => { await p.goto(url + "/admin/#updates"); await p.locator("main select").first().waitFor(); await p.getByLabel("bags").selectOption(v); await p.getByRole("button", { name: "Save" }).click(); await p.waitForTimeout(1500); };
  await flag("off");
  assert.equal(await word(), false);
  await flag("admin");
  assert.equal(await word(), true);
  await snap("admin-bags");
  await flag("off");
}
console.log("page errors:", problems.length, problems.join("\n"), "\nADMIN DONE");
await b.close();
