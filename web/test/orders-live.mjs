// Hidden bags and dark orders on the live site with real money: hide the coin of a fresh wallet, an order that is cancelled, an order that sells.
// Before it: services/scripts/live-orders.ts with ZQASH_STOP=3 (a fresh wallet of this account holds the coin). After it: the same script from step 8.
//   node test/orders-live.mjs <chrome> <wallet key> <account key> <1440|390> <screenshots>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet, signIn } from "./wallet.mjs";

const [chrome, userPath, keyFile, width, shots, url = "https://app.zqash.xyz"] = process.argv.slice(2), phone = width === "390", t0 = Date.now(), lines = [], asked = [], log = (...x) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...x);
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), secret = JSON.parse(readFileSync(keyFile, "utf8")).key;
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, timezoneId: "UTC" });
c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
c.on("request", (r) => /^(blob|data):/.test(r.url()) || asked.push([new URL(r.url()).host, r.url() + (r.postData() ?? "")]));
await injectWallet(c, user, ["Phantom", "Solflare", "Backpack"]);
const p = await c.newPage();
p.setDefaultTimeout(60_000);
const at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first(), tap = (id) => at(id).click(), see = (t, timeout = 60_000) => p.getByText(t).locator("visible=true").first().waitFor({ timeout }), order = (s) => p.locator(`[data-test="order"][data-state="${s}"]`);
let n = 0;
const snap = async (name) => { await p.waitForTimeout(700); assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, name + ": too wide"); await p.screenshot({ path: `${shots}/${width}-${String(++n).padStart(2, "0")}-${name}.png` }); log("screen", name); };
const failed = async (e) => { await p.screenshot({ path: `${shots}/${width}-failed.png` }).catch(() => {}); console.error(e, "\n", [...new Set(lines)].slice(0, 10).join("\n ")); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click(), center = (l) => l.evaluate((e) => e.scrollIntoView({ block: "center" }));

await p.goto(url);
await see("Create your account");
await signIn(p);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await menu("Wallets");
await p.locator('[data-test="wallet-item"][data-state="active"]').first().click();
await tap("send-back");
await p.locator('[data-test="coin-choice"][data-on="true"]').waitFor();
await center(at("coin-choice"));
await snap("hide-form");
await tap("send-back-confirm");
await see("Back in your account", 180_000);
await snap("hidden");
await p.goto(url);
await at("bag").waitFor({ timeout: 120_000 });
await at("set-price").waitFor({ timeout: 90_000 });
await p.waitForTimeout(6000);
await center(at("bag"));
await snap("home-bag");

async function place(price, name) {
  const before = { open: await order("open").count() };
  await tap("set-price");
  await at("own").click();
  await at("own-price").fill(price);
  await at("target-text").waitFor();
  await snap(name + "-form");
  await center(at("order-confirm"));
  await tap("order-confirm");
  await at("order-placed").waitFor({ timeout: 240_000 });
  await snap(name + "-placed");
  assert.equal(before.open, 0);
  await p.goto(url);
}
await place("5", "waits");
await order("open").first().waitFor({ timeout: 120_000 });
await center(order("open").first());
await snap("waits-home");
const cancelled = await order("cancelled").count();
await order("open").first().locator('[data-test="cancel-order"]').click();
await p.waitForFunction((k) => document.querySelectorAll('[data-test="order"][data-state="cancelled"]').length > k, cancelled, { timeout: 180_000 });
await at("bag").waitFor({ timeout: 60_000 });
await center(order("cancelled").first());
await snap("cancelled");
log("cancelled, the coins are back");

const sold = await order("sold").count();
await place("0.02", "sells");
await p.waitForFunction((k) => document.querySelectorAll('[data-test="order"][data-state="sold"]').length > k, sold, { timeout: 300_000 });
await p.waitForTimeout(3000);
await center(order("sold").first());
await snap("sold");
log("sold:", (await order("sold").first().innerText()).replace(/\n/g, " "), await order("sold").first().locator("a").first().getAttribute("href"));
await menu("History");
await see("Order sold");
await snap("history");
assert.ok(!asked.some(([, all]) => all.includes(secret)), "the account key does not leave the browser");
console.log("hosts:", [...new Set(asked.map((x) => x[0]))].join(", "));
console.log("console:", lines.length, [...new Set(lines)].slice(0, 8).join("\n "));
console.log("LIVE DONE");
await b.close();
process.exit(0);
