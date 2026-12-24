// The low balance warning through the eyes of the admin. We change the threshold in the form, wait for the watchdog, put it back.
//   node admin/test/low.mjs <chrome> <address> <password file> <screenshot folder>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [chrome, url, passwordPath, shots] = process.argv.slice(2), say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(url + "/admin/");
await p.getByLabel("Password").fill(readFileSync(passwordPath, "utf8").trim());
await p.getByRole("button", { name: "Log in" }).click();
await p.locator("h1", { hasText: "Overview" }).waitFor();
const tab = async (name, title) => (await p.locator(`nav a[href="#${name}"]`).click(), await p.locator("h1", { hasText: title }).waitFor());
const now = () => p.locator(".card", { has: p.locator("h2", { hasText: "Now" }) }).innerText();
const alarm = async (relayer, filler) => {
  await tab("limits", "Fees and limits");
  await p.getByLabel("Relayer below, SOL").fill(relayer);
  await p.getByLabel("Order filler below, SOL").fill(filler);
  await p.locator(".card", { has: p.locator("h2", { hasText: "Warn me" }) }).getByRole("button", { name: "Save" }).click();
  await p.locator("#toast", { hasText: "Saved" }).waitFor();
  await tab("overview", "Overview");
};
await alarm("50", "50");
await p.waitForFunction(() => /Relayer wallet is low/.test(document.body.innerText) && /Order filler wallet is low/.test(document.body.innerText), null, { timeout: 90_000 });
await p.screenshot({ path: shots + "/admin-low-both.png", fullPage: true });
say("threshold 50 SOL:", (await now()).replace(/\s+/g, " "));
await alarm("0.2", "0.2");
await p.waitForFunction(() => !/Relayer wallet is low/.test(document.body.innerText), null, { timeout: 90_000 });
await p.screenshot({ path: shots + "/admin-low-default.png", fullPage: true });
say("threshold 0.2 SOL:", (await now()).replace(/\s+/g, " "));
await tab("errors", "Errors");
await p.screenshot({ path: shots + "/admin-errors-before.png", fullPage: true });
say("errors:", (await p.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 700));
const mark = p.getByRole("button", { name: "Mark as seen" });
if (await mark.count()) {
  await mark.click();
  await p.locator("#toast", { hasText: "Done" }).waitFor();
}
assert.equal(await mark.count(), 0);
say("no unread errors");
await b.close();
