// Hidden $ZQASH with the update switched off: the person sees it and takes all of it back. Needs services/scripts/supply-fork.ts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { allowed, listen, signIn, stand } from "./stand.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, run, shots] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(run, "keys/main-a.json"), "utf8")))), keyFile = join(run, "account.json");
mkdirSync(shots, { recursive: true });
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a), problems = [], asked = [], BANNED = /\bAPY\b|dividend|guarantee|passive|yield|earn|profit|reward|→/i;
// ZQASH_TEST_ENGINE: chromium (default), firefox or webkit.
const ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", { b, url, options, privy } = await stand(playwright, chrome, ENGINE);
const step = async (name) => { const r = await fetch("http://127.0.0.1:19490/do/" + name), j = await r.json(); assert.ok(r.ok, name + ": " + j.error); return j.ok; };
let p;
async function open(width, height) {
  const phone = width < 820, c = await b.newContext({ ...options, viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, ...(ENGINE !== "firefox" && { isMobile: phone }), hasTouch: phone, acceptDownloads: true, timezoneId: "UTC" });
  await injectWallet(c, user, "Phantom");
  listen(c, problems, width);
  c.on("request", (r) => /^(blob|data):/.test(r.url()) || asked.push({ at: Date.now(), host: new URL(r.url()).host, path: new URL(r.url()).pathname, body: r.postData() ?? "", auth: r.headers().authorization ?? "" }));
  p = await c.newPage();
  p.setDefaultTimeout(60_000);
  await p.goto(url);
  return c;
}
const at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first(), tap = (id) => at(id).click(), see = (text, timeout = 60_000) => p.getByText(text, { exact: false }).locator("visible=true").first().waitFor({ timeout });
const until = async (what, f, seconds = 240) => { for (const end = Date.now() + seconds * 1000; !(await f()); await p.waitForTimeout(500)) assert.ok(Date.now() < end, what); };
async function snap(name) {
  await p.waitForTimeout(700);
  const t = await p.locator("body").innerText(), wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(!BANNED.test(t), `forbidden word on ${name}: ${t.match(BANNED)?.[0]}`);
  assert.ok(wide <= 0, `${name}: overflows by ${wide}`);
  const w = p.viewportSize().width;
  await p.screenshot({ path: `${shots}/${w}-${name}.png` });
  if (w < 820) await p.screenshot({ path: `${shots}/${w}-${name}-full.png`, fullPage: true });
  log("screen", w, name);
}
process.on("uncaughtException", async (e) => (await p?.screenshot({ path: `${shots}/failed.png` }).catch(() => {}), console.error(e, problems.slice(0, 20), asked.slice(-15).map((x) => x.path + " " + x.body.slice(0, 80))), process.exit(1)));
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click(), sent = (path) => asked.filter((x) => x.path === path);
const tiers = async () => { if (p.viewportSize().width < 820) await p.getByRole("button", { name: "Menu" }).click(); await tap("tier"); };
const info = await step("info");

const coinText = Number(info.amount).toLocaleString("en-US"), menuOpen = async (name) => menu(name);
/** The update is off: its card is gone, the coin is on Home as a bag with its name and the whole amount. */
async function offHome(name) {
  await until("the bag on Home", async () => (await p.locator('[data-test="bag"]').count()) === 1, 120);
  await until("its name and amount", async () => (await at("bag").innerText()).includes(`${coinText} ZQASH`), 120);
  assert.equal(await p.locator('[data-test="supply"]').count(), 0);
  log("BAG:", (await at("bag").innerText()).replace(/\n+/g, " | "));
  await snap(name);
}
/** Everything at once, now. */
async function takeAll(name) {
  await tap("take");
  await p.getByRole("button", { name: "Max" }).locator("visible=true").click();
  assert.equal((await p.locator("#amount").inputValue()).replaceAll(",", ""), String(info.amount));
  if (/In 10 to 60/.test(await p.locator("#right").innerText()) && (await p.locator('[data-test="timing"]').count())) await tap("timing");
  await snap(name + "-form");
  await tap("take-confirm");
  await at("reveal").waitFor({ timeout: 300_000 });
  await p.waitForTimeout(6000);
  await snap(name + "-wallet");
  await p.getByRole("button", { name: "Back to account" }).last().click();
  await step("back");
  await until("no bag any more", async () => !(await p.locator('[data-test="bag"]').count()), 60);
}
async function hide() {
  await tiers();
  await at("supply-share").waitFor();
  await tap("go-hide");
  await until("the balance", async () => /In your wallet/.test(await p.locator("#amount-hint").innerText()));
  await p.locator("#amount").fill(info.amount);
  await tap("hide-confirm");
  await p.getByRole("heading", { name: "Hidden", exact: true }).waitFor({ timeout: 180_000 });
  await tap("to-supply");
  await see("Your hidden tier");
  await step("hidden");
}

// 1. A computer. A new account hides $ZQASH and nothing else: there is no SOL in it.
let c = await open(1440, 900);
await see("Create your account");
await signIn(p, privy);
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(keyFile);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await see("Your private account is ready");
await tap("ready-next");
await step("on");
await p.reload();
await hide();
log("hidden", coinText);

// 2. The switch goes off while the page is open on that very card.
await step("off");
await until("the card goes away by itself", async () => !(await p.locator('[data-test="supply"]').count()), 100);
await snap("off-tiers");
await menuOpen("Home");
await offHome("off-home");
await p.reload();
await offHome("off-home-reload");

// 3. No SOL inside: the form says what is missing and leads there.
await tap("take");
await at("no-gas").waitFor();
await snap("off-take-no-sol");
await p.locator("#right").getByRole("button", { name: "Add funds" }).first().click();
await p.locator("#amount").fill("0.5");
await tap("deposit");
await see("Added to your account", 180_000);
await menuOpen("Home");
await takeAll("off-take");
await menuOpen("History");
await see("Coin taken out");
await see("Coin hidden");
await snap("off-history");
log("COMPUTER: everything is out");

// 4. Hidden again, two fresh wallets of the tier are in use: more than the tier without the update allows.
await step("on");
await p.reload();
await hide();
await menuOpen("Home");
await tap("go-issue");
await p.locator("#amount").fill("0.1");
await tap("timing");
await tap("issue");
await at("reveal").waitFor({ timeout: 300_000 });
await p.getByRole("button", { name: "Back to account" }).last().click();
// Refused in the wallet: such an operation stays in the list and has to be readable without the update too.
await tiers();
await tap("go-hide");
await until("the balance", async () => /In your wallet/.test(await p.locator("#amount-hint").innerText()));
await p.locator("#amount").fill("1000");
await p.evaluate(() => (globalThis.__deny = true));
await tap("hide-confirm");
await see("declined");
await step("off");
await p.reload();
await menuOpen("Home");
await p.waitForTimeout(4000);
await snap("off-refused");
const refusedRow = (await p.locator("body").innerText()).split("\n").filter((x) => /^(Hide )?1,000/.test(x));
log("REFUSED, OFF:", refusedRow.join(" / "));
assert.ok(refusedRow.length > 1 && refusedRow.every((x) => /^(Hide )?1,000 ZQASH$/.test(x)), "the amount of a refused operation");
await c.close();

// 5. A phone with the key, the update is off.
c = await open(390, 844);
await see("Create your account");
await signIn(p, privy);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await at("balance").waitFor();
await offHome("off-home");
await tap("take");
await p.waitForTimeout(3000);
const full = /back to take this out/.test(await p.locator("#right").innerText());
log("WALLETS IN USE:", (await p.locator("#right").innerText()).split("\n").slice(0, 4).join(" | "));
await snap("off-take-full");
if (full) {
  await p.goto(url);
  await at("bag").waitFor({ timeout: 120_000 });
  for (let left = 9; left; left--) {
    await menu("Wallets");
    await p.waitForTimeout(2500);
    const w = p.locator('[data-test="wallet-item"][data-state="active"]');
    if (!(await w.count())) break;
    await w.first().click();
    await tap("send-back");
    await at("send-back-confirm").waitFor();
    await p.waitForTimeout(3000);
    await tap("send-back-confirm");
    await see("Back in your account", 180_000);
    log("sent a wallet back");
    await p.goto(url);
    await at("balance").waitFor();
  }
}
await menu("Home");
await takeAll("off-take");
log("PHONE: everything is out");
const hosts = [...new Set(asked.map((x) => x.host))], secret = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(!asked.some((x) => x.body.includes(secret)), "the account key does not leave the browser");
log("asked:", hosts.join(", "), hosts.every(allowed) ? "" : "SOMEBODY ELSE");
console.log("console messages:", problems.length, [...new Set(problems)].slice(0, 8).join("\n"));
await step("end");
console.log("BROWSER DONE");
await b.close();
process.exit(0);
