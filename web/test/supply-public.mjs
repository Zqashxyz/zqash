// The live site with Dark Supply on for everybody, nothing is replaced: the card, the form up to the signature, the old pages, the landing page. Spends nothing.
// Confirm buttons are never pressed and the wallet refuses every transaction.
//   node test/supply-public.mjs <chrome> <wallet key> <screenshots> <account key file> [more account key files, looked at for a hidden coin]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet, signIn } from "./wallet.mjs";
const [chrome, wallet, shots, ...keys] = process.argv.slice(2), b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), lines = [], bad = [];
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(wallet, "utf8")))), one = (t) => t.replace(/\s*\n+\s*/g, " | ");
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const phone = width < 820, options = { viewport: { width, height }, isMobile: phone, hasTouch: phone, timezoneId: "UTC" };
  const listen = (c) => {
    c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(width + " " + m.text()));
    c.on("weberror", (e) => lines.push(width + " pageerror " + e.error().message));
    c.on("response", (r) => r.status() >= 400 && lines.push(`${width} ${r.status()} ${r.url()}`));
  };
  const step = async (name, f) => { try { const r = await f(); console.log(width, "ok  ", name, r ?? ""); } catch (e) { bad.push(`${width} ${name}`); console.log(width, "FAIL", name, e.message.split("\n").slice(0, 3).join(" ")); } };

  const l = await b.newContext(options);
  listen(l);
  const w = await l.newPage(), snapL = async (n) => { assert.ok((await w.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, "too wide"); await w.screenshot({ path: `${shots}/${width}-${n}.png` }); };
  await step("landing, no line at 0", async () => { await w.goto("https://zqash.xyz/"); await w.waitForTimeout(5000); assert.equal(await w.locator("[data-supply]").count(), 1); assert.equal(await w.locator("[data-supply]").isVisible(), false); await snapL("landing"); });
  await step("how it works", async () => { await w.goto("https://zqash.xyz/how-it-works.html#supply"); const s = w.locator("#supply"); await s.waitFor(); await w.waitForTimeout(1500); await s.scrollIntoViewIfNeeded(); await snapL("how"); return one(await s.innerText()).slice(0, 500); });
  await l.close();

  for (const [i, keyFile] of keys.entries()) {
    const c = await b.newContext(options);
    listen(c);
    await injectWallet(c, user, "Phantom");
    await c.addInitScript(() => { globalThis.__deny = true; });
    const p = await c.newPage(), at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first();
    p.setDefaultTimeout(60_000);
    const snap = async (n) => { await p.waitForTimeout(1500); assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, "too wide"); await p.screenshot({ path: `${shots}/${width}-${i}-${n}.png` }); };
    const home = async () => { await p.goto("https://app.zqash.xyz/"); await at("balance").waitFor(); await p.waitForTimeout(6000); };
    await step(`${i} sign in and open the account`, async () => { await p.goto("https://app.zqash.xyz/"); await p.getByText("Create your account").first().waitFor(); await signIn(p); await at("create").waitFor(); await p.locator('[data-test="key-input"]').setInputFiles(keyFile); await at("balance").waitFor(); await p.waitForTimeout(12_000); await snap("home"); return one(await at("balance").innerText()); });
    const bags = await p.locator('[data-test="bag"]').count(), prices = await p.locator('[data-test="set-price"]').count();
    console.log(width, "     hidden bags:", bags, "set price buttons:", prices, "orders:", await p.locator('[data-test="order"]').count());
    if (prices) await step(`${i} set price, up to the button`, async () => { await at("set-price").click(); await at("own").click(); await at("own-price").fill("5"); await at("target-text").waitFor(); await at("order-confirm").waitFor(); await snap("set-price"); const t = one(await p.locator("#right").innerText()).slice(0, 500); await home(); return t; });
    if (i) { await c.close(); continue; }
    for (const name of ["Wallets", "History", "Drops"]) await step(name, async () => { await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click(); await p.waitForTimeout(3000); await snap(name.toLowerCase()); const t = await p.locator("body").innerText(); assert.ok(t.length > 150 && !/went wrong|try again/i.test(t)); return t.length + " letters"; });
    await home();
    await step("the card of Dark Supply", async () => { if (phone) await p.getByRole("button", { name: "Menu" }).click(); await at("tier").click(); await at("supply-share").waitFor(); await p.waitForFunction(() => [...document.querySelectorAll('[data-test="supply-share"]')].some((e) => /%/.test(e.textContent))); await at("supply-share").scrollIntoViewIfNeeded(); await snap("card"); return "share " + (await at("supply-share").innerText()) + " / " + one(await at("supply-mine").innerText()); });
    await step("the form Hide, up to the signature", async () => { await at("go-hide").click(); await p.waitForFunction(() => /In your wallet: [\d,.]*[1-9]/.test(document.querySelector("#amount-hint")?.textContent ?? "")); await p.getByRole("button", { name: "Max" }).locator("visible=true").first().click(); await p.locator('[data-test="hide-confirm"]:enabled').waitFor(); await snap("hide-form"); return one(await p.locator("#right").innerText()).slice(0, 500); });
    await c.close();
  }
}
console.log("console and answers 4xx/5xx:", lines.length, [...new Set(lines)].join("\n"));
console.log(bad.length ? "FAILED: " + bad.join("; ") : "PUBLIC CHECK DONE");
await b.close();
process.exit(bad.length ? 1 : 0);
