// Drops on the live site: a new account from the sign-in page, the sign-up of a holder wallet, the empty page, stop drops; the older screens still open. No money is moved.
//   node test/drops-live.mjs <chrome> <wallet key> <1440|390> <screenshots>
// While the update is "Only me": ZQASH_PREVIEW=<pass, see services/drops/server.ts>, the page is then shown to this browser only.
// ZQASH_EXPECT=holding: the wallet has too little of the token, the refusal must be a clear one.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet, signIn } from "./wallet.mjs";

const [chrome, userPath, width, shots, url = "https://app.zqash.xyz"] = process.argv.slice(2), phone = width === "390", preview = process.env.ZQASH_PREVIEW, holding = process.env.ZQASH_EXPECT === "holding", t0 = Date.now();
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), keyFile = join(mkdtempSync(join(tmpdir(), "zqdl-")), "key.json"), lines = [], calls = [], log = (...x) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...x);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, acceptDownloads: true, timezoneId: "UTC" });
c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
c.on("response", (r) => /\/api\/v1\/drops/.test(r.url()) && calls.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`));
c.on("request", (r) => /drops/.test(r.url()) && r.postData() && calls.push("sent " + Object.keys(JSON.parse(r.postData())).join()));
if (preview) {
  await c.route("**/api/v1/drops**", (r) => r.continue({ headers: { ...r.request().headers(), "x-zqash-preview": preview } }));
  await c.route("**/api/v1/config**", async (r) => { const a = await r.fetch(), j = await a.json(); assert.ok(!j.flags.includes("drops"), "Only me: the public answer does not name the update"); await r.fulfill({ response: a, json: { ...j, flags: [...j.flags, "drops"] } }); });
}
await injectWallet(c, user, ["Phantom", "Solflare", "Backpack"]);
const p = await c.newPage(), q = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first(), tap = (id) => q(id).click(), see = (t, timeout = 60_000) => p.getByText(t).locator("visible=true").first().waitFor({ timeout });
const snap = async (n) => { await p.waitForTimeout(700); assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, n + ": too wide"); await p.screenshot({ path: `${shots}/${width}-${n}.png` }); if (phone) await p.screenshot({ path: `${shots}/${width}-${n}-full.png`, fullPage: true }); log("screen", n); };
const failed = async (e) => { await p.screenshot({ path: `${shots}/${width}-failed.png` }).catch(() => {}); console.error(e, "\n", [...new Set(lines)].join("\n "), "\n", calls.join("\n ")); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const menu = (name) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click();

await p.goto(url);
await see("Create your account");
await signIn(p);
await see("Your wallet is connected");
assert.ok(await p.evaluate(() => !!localStorage.getItem("privy:token")), "signed in to Privy");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(keyFile);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await see("Your private account is ready");
await tap("ready-next");
log("signed in through Privy, a new account");
// On a phone Add funds opens over the page.
if (phone) await p.locator("#right button").locator("visible=true").first().click();
await menu("Drops");
await see("No drops yet");
await see("Payouts");
await snap("drops-empty");
await tap("drops-join");
if (holding) {
  await see("This wallet holds too little of the token");
  await snap("drops-holding");
} else {
  await q("drops-on").waitFor();
  await snap("drops-connected");
  await p.reload();
  await menu("Drops");
  await q("drops-on").waitFor();
  log("after a reload still connected");
  if (!process.env.ZQASH_STAY) {
    await tap("drops-leave");
    await tap("drops-leave-yes");
    await q("drops-join").waitFor();
    log("stopped drops for this wallet");
  }
}
assert.ok(!calls.join().includes(JSON.parse(readFileSync(keyFile, "utf8")).key));
// The older screens. A new account is empty: the forms open, money is not sent.
for (const name of ["Wallets", "History", "Account key", "Home"]) { await menu(name); await p.waitForTimeout(400); }
await snap("home");
for (const id of ["go-add", "go-issue", "go-withdraw"]) {
  if (!(await p.locator(`[data-test="${id}"]`).count())) { log("not on this screen:", id); continue; }
  const e = q(id);
  if (!(await e.isEnabled())) { log("disabled while the account is empty:", id); continue; }
  await e.click();
  await snap(id);
  await p.reload();
  await p.getByRole("navigation", { name: "Main" }).waitFor();
}
console.log("calls:\n " + calls.join("\n "));
console.log("console:", lines.length, [...new Set(lines)].join("\n "));
console.log("LIVE DONE");
await b.close();
process.exit(0);
