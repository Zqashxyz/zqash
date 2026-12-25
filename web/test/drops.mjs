// A holder in the browser: opens an account, signs up for drops, sees what came, withdraws it, opens the account on a phone. Needs services/scripts/drops-fork.ts.
//   node test/drops.mjs <chrome> <holder key> <screenshot folder>
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { LOCAL, listen, signIn, stand } from "./stand.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, userPath, shots] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), dir = mkdtempSync(join(tmpdir(), "zqdrops-")), keyFile = process.env.ZQASH_KEY_FILE ?? join(dir, "key.json");
mkdirSync(shots, { recursive: true });
const t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a), problems = [], BANNED = /\bAPY\b|dividend|guarantee|passive|yield|earn|profit|reward|→/i;
const { b, url, options, privy } = await stand(playwright, chrome);
let p, asked = [];
async function open(width, height) {
  const phone = width < 820, c = await b.newContext({ ...options, viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, acceptDownloads: true, timezoneId: "UTC" });
  await injectWallet(c, user, "Phantom");
  listen(c, problems, width);
  c.on("request", (r) => /drops/.test(r.url()) && r.postData() && asked.push(r.postData()));
  p = await c.newPage();
  p.setDefaultTimeout(60_000);
  await p.goto(url);
  return c;
}
const tap = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first().click(), see = (text, timeout = 60_000) => p.getByText(text, { exact: false }).locator("visible=true").first().waitFor({ timeout });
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
process.on("uncaughtException", async (e) => (await p?.screenshot({ path: `${shots}/failed.png` }).catch(() => {}), console.error(e, problems), process.exit(1)));
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();

// 1. A computer: a new account and the sign-up.
if (!process.env.ZQASH_KEY_FILE) {
const desk = await open(1440, 900);
await see("Create your account");
await snap("start");
await signIn(p, privy);
await snap("connected");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(keyFile);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await see("Your private account is ready");
await tap("ready-next");
await menu("Drops");
await see("No drops yet");
await snap("drops-empty");
await tap("drops-join");
await p.locator('[data-test="drops-on"]').waitFor();
await snap("drops-connected");
const key = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(asked.length >= 2 && !asked.join().includes(key), "the account key does not leave the browser");
log("signed up, waiting for the drop");
await p.locator('[data-test="drops-total"]').waitFor({ timeout: 1_800_000 });
log("RECEIVED", await p.locator('[data-test="drops-total"]').innerText());
await p.waitForTimeout(25_000);
await snap("drops-received");
// The tab is closed and opened: the pass and the drop are still there.
await p.reload();
await menu("Drops");
await p.locator('[data-test="drops-on"]').waitFor();
await p.locator('[data-test="drops-total"]').waitFor();
await menu("Home");
await p.locator('[data-test="balance"]').waitFor();
await snap("home-with-drop");
await menu("History");
await p.locator(".filt button", { hasText: "Drop" }).click();
await snap("history-drop");
await desk.close();
}

// 2. A phone: the same key file, the drop is there, sign again, then stop.
await open(...(process.env.ZQASH_WIDE ? [1440, 900] : [390, 844]));
await see("Create your account");
await snap("start");
await signIn(p, privy);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await p.locator('[data-test="balance"]').waitFor();
await menu("Drops");
await p.locator('[data-test="drops-total"]').waitFor();
await see("Already connected on another device");
await snap("drops-other-device");
await tap("drops-join");
await p.locator('[data-test="drops-on"]').waitFor();
await snap("drops-received");
// 3. Withdraw a part of the drop with a proof made in this browser.
await menu("Home");
await tap("go-withdraw");
await p.locator('[data-test="to"]').fill(Keypair.generate().publicKey.toBase58());
await p.locator("#amount").fill("0.005");
await tap("timing");
await snap("withdraw-drop");
await tap("withdraw");
await see("Withdrawn", 300_000);
await snap("withdrawn-drop");
// 4. The admin panel: ZQASH_ADMIN_PASSWORD_FILE of the stand, a dry run is waiting there.
if (process.env.ZQASH_ADMIN_PASSWORD_FILE) for (const [w, h] of [[1440, 900], [390, 844]]) {
  await open(w, h);
  await p.goto(LOCAL + "/admin/#drops");
  await p.locator("input[type=password]").fill(readFileSync(process.env.ZQASH_ADMIN_PASSWORD_FILE, "utf8").trim());
  await p.getByRole("button", { name: "Log in" }).click();
  await see("Dry run");
  await p.waitForTimeout(500);
  assert.ok(!(await p.locator("body").innerText()).includes("zqd1"), "no drop addresses in the panel");
  await p.screenshot({ path: `${shots}/${w}-admin-drops.png`, fullPage: true });
  log("screen", w, "admin");
}
console.log("console messages:", problems.length, [...new Set(problems)].slice(0, 8).join("\n"));
console.log("BROWSER DONE");
await b.close();
process.exit(0);
