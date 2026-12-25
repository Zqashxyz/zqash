// A user in the browser: buys a coin on a fresh wallet, hides it unsold, takes a part out to another wallet and sells it there. Needs services/scripts/bags-fork.ts.
//   node test/bags.mjs <chrome> <run folder of the fork> <screenshot folder>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { allowed, listen, signIn, stand } from "./stand.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, run, shots] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(run, "keys/main-a.json"), "utf8")))), keyFile = join(run, "account-a.json");
mkdirSync(shots, { recursive: true });
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a), problems = [], asked = [], BANNED = /\bAPY\b|dividend|guarantee|passive|yield|earn|profit|reward|→/i;
// ZQASH_TEST_ENGINE: chromium (default), firefox or webkit. ZQASH_TEST_ORDERS=1: bigger amounts, orders.mjs goes on from here.
const ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", ORDERS = process.env.ZQASH_TEST_ORDERS === "1", { b, url, options, privy } = await stand(playwright, chrome, ENGINE);
const step = async (name) => { const r = await fetch("http://127.0.0.1:9490/do/" + name), j = await r.json(); assert.ok(r.ok, name + ": " + j.error); return j.ok; };
let p;
async function open(width, height) {
  const phone = width < 820, c = await b.newContext({ ...options, viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, ...(ENGINE !== "firefox" && { isMobile: phone }), hasTouch: phone, timezoneId: "UTC" });
  await injectWallet(c, user, "Phantom");
  listen(c, problems, width);
  // WebKit also reports what the page reads from its own memory: that is not the network.
  c.on("request", (r) => /^(blob|data):/.test(r.url()) || asked.push([new URL(r.url()).host, new URL(r.url()).pathname, r.postData() ?? ""]));
  p = await c.newPage();
  p.setDefaultTimeout(60_000);
  await p.goto(url);
  await see("Create your account");
  await signIn(p, privy);
  await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
  return c;
}
const at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first(), tap = (id) => at(id).click(), see = (text, timeout = 60_000) => p.getByText(text, { exact: false }).locator("visible=true").first().waitFor({ timeout });
async function snap(name, full = false) {
  await p.waitForTimeout(700);
  const t = await p.locator("body").innerText(), wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(!BANNED.test(t), `forbidden word on ${name}: ${t.match(BANNED)?.[0]}`);
  assert.ok(wide <= 0, `${name}: overflows by ${wide}`);
  const w = p.viewportSize().width;
  await p.screenshot({ path: `${shots}/${w}-${name}.png` });
  if (full || w < 820) await p.screenshot({ path: `${shots}/${w}-${name}-full.png`, fullPage: true });
  log("screen", w, name);
}
process.on("uncaughtException", async (e) => (await p?.screenshot({ path: `${shots}/failed.png` }).catch(() => {}), console.error(e, problems.slice(0, 20)), process.exit(1)));
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();
/** The window "Your wallet is ready". */
const ready = async (name) => { await at("reveal").waitFor({ timeout: 400_000 }); if (name) await p.waitForTimeout(6000), await snap(name); await p.getByRole("button", { name: "Back to account" }).last().click(); };

// 1. SOL into the account and a fresh wallet. The coin is bought there by the script of the fork.
await open(1440, 900);
await p.locator("#amount").waitFor();
await p.locator("#amount").fill(ORDERS ? "1.8" : "0.5");
await tap("deposit");
await see("Added to your account", 180_000);
log("deposited");
await tap("next-issue");
await p.locator("#amount").fill(ORDERS ? "1.2" : "0.1");
await tap("timing");
await tap("issue");
await ready();
log("fresh wallet 1");
await step("buy");

// 2. The program does not take coins yet: the site says so, nothing is lost.
await menu("Home");
await tap("go-back");
await at("coin-choice").waitFor();
await see("aren’t taken in right now");
await see("Can’t be hidden");
assert.equal(await p.locator('[data-test="coin-choice"][data-on="true"]').count(), 0);
await step("open");
await p.reload();
await tap("go-back");
await p.locator('[data-test="coin-choice"][data-on="true"]').waitFor();
assert.equal(await p.locator('[data-test="coin-choice"]').count(), 2, "the good coin and the taxed one");
assert.equal(await p.locator('[data-test="coin-choice"][data-on="true"]').count(), 1, "the taxed coin is not chosen");
await see("Nobody else has hidden");
await snap("send-back-with-coin");
await tap("send-back-confirm");
await p.waitForTimeout(1500);
await snap("hiding");
await see("Back in your account", 180_000);
await snap("hidden");
log("hidden");
await menu("Home");
await at("bag").waitFor();
await see("$", 90_000);
await p.waitForTimeout(9000);
await snap("home-bags", true);

// 3. Alone in the pool, then with somebody else.
await tap("take");
await at("alone").waitFor();
await snap("take-alone");
await step("stranger");
await p.reload();
await tap("take");
await at("crowd").waitFor();
const part = Number(await step("part")) / 1e6;
await p.getByRole("button", { name: "Max" }).locator("visible=true").click();
await see("Same as the amount you hid");
await p.locator("#amount").fill(String(part));
await see("In 10 to 60 minutes");
await snap("take-form");
await tap("take-confirm");
await see("Your wallet is on its way", 240_000);
await snap("take-scheduled");
// The tab is closed while both requests wait, then Now.
await p.reload();
await tap("now");
log("now");
await ready("reveal-coin");
log("taken out to fresh wallet 2");
await step("sell");
await menu("History");
await see("Coin taken out");
await snap("history");

// 4. A phone, the same key: the rest of the coin and the SOL of the second wallet.
await p.context().close();
await open(390, 844);
await at("bag").waitFor({ timeout: 120_000 });
await p.waitForTimeout(9000);
await snap("home-bags");
await tap("take");
await at("crowd").waitFor();
await p.locator("#amount").fill(String(part / 2));
await snap("take-form");
await p.goto(url);
await at("bag").waitFor({ timeout: 120_000 });
await menu("Wallets");
await p.locator('[data-test="wallet-item"][data-state="active"]').first().click();
await snap("wallet-2");
await tap("send-back");
await at("send-back-confirm").waitFor();
await p.waitForTimeout(3000);
await snap("send-back");
await tap("send-back-confirm");
await see("Back in your account", 180_000);
await snap("back");
await step("attack");

// 5. Nobody was told which coin is ours: the same file for everyone, no price or image requests to anyone else.
const hosts = [...new Set(asked.map((x) => x[0]))], ours = asked.filter(([h, , body]) => h === "127.0.0.1:9482" && /"mint"/.test(body));
log("hosts asked by the browser:", hosts.join(", "));
assert.ok(hosts.every(allowed), hosts.join());
assert.ok(ours.every(([, path]) => path === "/main/v1/submit"), "the mint goes only into the request to take the coin out");
const secret = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(!asked.some(([, , body]) => body.includes(secret)), "the account key does not leave the browser");
console.log("console messages:", problems.length, [...new Set(problems)].slice(0, 8).join("\n"));
console.log("BROWSER DONE");
await b.close();
process.exit(0);
