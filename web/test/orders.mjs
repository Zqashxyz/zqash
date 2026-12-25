// A trader in the browser: sets targets, closes the tab, finds the SOL in the hidden balance; a full pool; a cancel from a phone. After bags.mjs on services/scripts/bags-fork.ts --orders.
//   node test/orders.mjs <chrome> <run folder of the fork> <screenshot folder> [top target: 5 or 3]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { allowed, listen, signIn, stand } from "./stand.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, run, shots, top = "5"] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(run, "keys/main-a.json"), "utf8")))), keyFile = join(run, "account-a.json"), ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium";
mkdirSync(shots, { recursive: true });
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a), problems = [], asked = [], BANNED = /\bAPY\b|dividend|guarantee|passive|yield|earn|profit|reward|stop.?loss|→/i;
const { b, url, options, privy } = await stand(playwright, chrome, ENGINE);
// Not fetch: it gives up after five minutes, and the last step waits for a deadline.
const step = (name) => new Promise((ok, no) => get("http://127.0.0.1:9490/do/" + name, async (r) => { let t = ""; for await (const c of r) t += c; r.statusCode === 200 ? ok(JSON.parse(t).ok) : no(new Error(name + ": " + t)); }).on("error", no));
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
}
const at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first(), tap = (id) => at(id).click(), see = (text, timeout = 60_000) => p.getByText(text, { exact: false }).locator("visible=true").first().waitFor({ timeout });
async function snap(name) {
  await p.waitForTimeout(700);
  const t = await p.locator("body").innerText(), wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), w = p.viewportSize().width;
  assert.ok(!BANNED.test(t), `forbidden word on ${name}: ${t.match(BANNED)?.[0]}`);
  assert.ok(wide <= 0, `${name}: overflows by ${wide}`);
  await p.screenshot({ path: `${shots}/${w}-${name}.png` });
  log("screen", w, name);
}
process.on("uncaughtException", async (e) => (await p?.screenshot({ path: `${shots}/failed.png` }).catch(() => {}), console.error(e, problems.slice(0, 20)), process.exit(1)));
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();
const order = (state) => p.locator(`[data-test="order"][data-state="${state}"]`).first();
/** Into the middle of the screen, not under the menu of a phone. */
const center = (l) => l.evaluate((e) => e.scrollIntoView({ block: "center" }));
const balance = async () => parseFloat((await at("balance").innerText()).replace(/,/g, ""));

// 1. The program does not take orders yet: no button.
await open(1440, 900);
await at("bag").waitFor({ timeout: 120_000 });
await p.waitForTimeout(12_000);
assert.equal(await p.locator('[data-test="set-price"]').count(), 0, "orders are off in the program");
await step("ordersOn");
await p.reload();
await at("set-price").waitFor({ timeout: 90_000 });
await see("$", 90_000);
await tap("set-price");
await at("target-text").waitFor();
await snap("order-form-one");

// 2. Half at 2x, the rest higher. What the form says is what goes into the order.
const all = parseFloat(await p.locator("#amount").inputValue()), mine = Math.floor(all * 0.6);
await p.locator("#amount").fill(String(mine));
await tap("add-target");
await p.locator('[data-test="target"]').nth(1).locator(`[data-test="x${top}"]`).click();
await p.locator('[data-test="share"]').first().fill("40");
await see("need to make 100%");
assert.ok(await at("order-confirm").isDisabled());
await p.locator('[data-test="share"]').first().fill("50");
await see("The program won’t sell for less SOL than you set");
await see("Dollars are only for reference");
const texts = await p.locator('[data-test="target-text"]').allInnerTexts();
log("the form:", texts.join(" | "));
assert.ok(texts.length === 2 && texts.every((x) => /at least [\d.]+ SOL, about \$[\d.,]+ now/.test(x)));
const min = texts.map((x) => parseFloat(x.match(/at least ([\d.]+) SOL/)[1]));
await snap("order-form");
await center(at("order-confirm"));
await snap("order-form-end");
await p.locator('[data-test="target"]').nth(1).locator('[data-test="own"]').click();
await at("own-price").fill("0.001");
await at("order-small").waitFor();
await p.locator('[data-test="target"]').nth(1).locator(`[data-test="x${top}"]`).click();
await tap("order-confirm");
await see("Building quantum-safe proof");
await snap("order-proof");
await at("order-placed").waitFor({ timeout: 240_000 });
await snap("order-placed");
await menu("Home");
await order("open").waitFor();
const before = await balance();
await p.waitForTimeout(8000);
await snap("home-order");
log("placed, balance", before);

// 3. The tab is closed. The price comes, nobody is there.
await p.context().close();
await step("pump2");
await new Promise((r) => setTimeout(r, 40_000));
await open(390, 844);
await order("open").waitFor({ timeout: 120_000 });
await p.locator('[data-test="order"] a').first().waitFor({ timeout: 120_000 });
await p.waitForTimeout(9000);
let got = (await balance()) - before;
log("the first part was sold while the tab was closed:", got.toFixed(5), "SOL, the target was", min[0]);
assert.ok(got >= min[0] - 0.00002);
await center(order("open"));
await snap("order-half-sold");

// 4. The second price comes when the pool is full: the order waits and says so.
await step("full");
await step("pump" + top);
await p.waitForTimeout(35_000);
await p.reload();
await at("waits-room").waitFor({ timeout: 120_000 });
assert.equal(await p.locator('[data-test="order"] a').count(), 1);
await center(order("open"));
await snap("order-waits-for-room");
await step("room");
await order("sold").waitFor({ timeout: 180_000 });
await p.waitForTimeout(4000);
await center(order("sold"));
await snap("order-sold");
got = (await balance()) - before;
log("both parts are sold:", got.toFixed(5), "SOL, the targets were", min.join(" and "));
assert.ok(got >= min[0] + min[1] - 0.00003);
await p.goto(url);
await at("bag").waitFor({ timeout: 120_000 });
await p.waitForTimeout(3000);
await snap("home-after");

// 5. The rest of the coin: an own price from a phone, then a cancel.
await tap("set-price");
await at("target-text").waitFor();
await snap("order-form");
await tap("own");
await at("own-price").fill("30");
await tap("days1");
await snap("order-form-own");
await center(at("order-confirm"));
await snap("order-form-end");
await tap("order-confirm");
await at("order-placed").waitFor({ timeout: 240_000 });
await snap("order-placed");
await p.goto(url);
await order("open").waitFor({ timeout: 120_000 });
assert.equal(await p.locator('[data-test="bag"]').count(), 0, "all the coins are in the order");
await order("open").locator('[data-test="cancel-order"]').click();
await order("open").locator('[data-test="cancelling"]').waitFor({ timeout: 15_000 });
await snap("order-cancelling");
// The tab closes right after the click.
await p.reload();
await order("cancelled").waitFor({ timeout: 180_000 });
await at("bag").waitFor();
await center(order("cancelled"));
await snap("order-cancelled");
await menu("History");
await see("Order returned");
await snap("history");
await p.context().close();
await open(1440, 900);
await order("sold").waitFor({ timeout: 120_000 });
await p.waitForTimeout(9000);
await snap("home-after");
await menu("History");
await see("Order sold");
await snap("history");

// 6. Nobody was told whose order it is.
const hosts = [...new Set(asked.map((x) => x[0]))], secret = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(hosts.every(allowed), hosts.join());
assert.ok(!asked.some(([, , body]) => body.includes(secret)), "the account key does not leave the browser");
log("paths asked:", [...new Set(asked.filter((x) => x[1].startsWith("/main")).map((x) => x[1].replace(/\d{6}/, "N")))].join(" "));
console.log("console messages:", problems.length, [...new Set(problems)].slice(0, 8).join("\n"));
await b.close();
await step("siege");
console.log(ENGINE, "ORDERS BROWSER DONE");
process.exit(0);
