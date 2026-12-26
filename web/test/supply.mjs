// Dark Supply in a real browser: hides $ZQASH, keeps the tier, the reduced fee and the drops by proofs made here. Needs services/scripts/supply-fork.ts.
//   node test/supply.mjs <chrome> <run folder of the fork> <screenshot folder>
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

// 1. A new account. The update is off: nothing about it on the page.
let c = await open(1440, 900);
await see("Create your account");
await signIn(p, privy);
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(keyFile);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await see("Your private account is ready");
await tap("ready-next");
await tiers();
await see("Your ZQASH");
await see("You're on Holder");
assert.equal(await p.locator('[data-test="supply"]').count(), 0);
assert.equal(sent("/api/v1/supply").length, 0, "off: nothing is asked");
await step("on");
await p.reload();
await tiers();
await at("supply-share").waitFor();
await until("the counter", async () => /%/.test(await at("supply-share").innerText()));
await snap("supply-start");

// 2. $300 from the main wallet into the account. The tier before it was held in the open.
await tap("go-hide");
await see("This step is public");
await until("the balance", async () => /In your wallet/.test(await p.locator("#amount-hint").innerText()));
await p.locator("#amount").fill(info.amount);
await snap("hide-form");
await tap("hide-confirm");
await p.getByRole("heading", { name: "Hidden", exact: true }).waitFor({ timeout: 180_000 });
await snap("hide-done");
await tap("to-supply");
await see("Your hidden tier");
const share = await step("hidden");
await until("the share on the page is the one of the chain", async () => Math.abs(parseFloat(await at("supply-share").innerText()) - share.share) < 0.006, 120);
log("COUNTER", await at("supply-share").innerText(), "chain", share.share);
await at("supply-from").waitFor();
await snap("supply-hidden");

// 3. The reduced fee: the wallet itself is on Free now, the proof says the rest.
await menu("Home");
await tap("go-add");
await p.locator("#amount").fill("1");
await see("Fee 0.1%");
await tap("deposit");
await see("Added to your account", 180_000);
assert.equal(await step("fee"), 10);
const signs = sent("/api/v1/deposit/sign").filter((x) => x.body.includes('"hold"'));
assert.equal(signs.length, 1);
log("REDUCED FEE with a proof of", JSON.parse(signs[0].body).hold.least, "units; the request is", signs[0].body.length, "bytes");

// 4. Drops while the browser is here, then with the browser closed.
const counted = async () => { const m = /(\d+) of (\d+) checks/.exec(await at("supply-mine").innerText()); return m ? m.slice(1).map(Number) : [0, 0]; };
await p.waitForTimeout(80_000);
await c.close();
log("the browser is closed");
await new Promise((r) => setTimeout(r, Math.max(0, info.period * 1000 + 5000 - Date.now())));
log("the next period of fresh wallets has begun");

// 5. A phone, the same key, the main wallet is not even connected to the service: five wallets by a proof.
const from = asked.length;
c = await open(390, 844);
await see("Create your account");
await signIn(p, privy);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await at("balance").waitFor();
await until("tickets by a proof", async () => sent("/api/v1/hidden/tickets").length > 0, 120);
const ask = sent("/api/v1/hidden/tickets")[0];
assert.ok(!ask.auth && !ask.body.includes(user.publicKey.toBase58()), "the request does not name the main wallet");
assert.equal(asked.slice(from).filter((x) => x.path === "/api/v1/tickets").length, 0);
await tiers();
await until("snapshots taken while the browser was closed", async () => { const [n, of] = await counted(); return n >= 3 && n >= of - 2; }, 200);
log("DROPS counted", (await counted()).join(" of "));
await until("no waiting note", async () => !(await p.locator('[data-test="supply-from"]').count()));
await snap("supply-phone");
for (const claim of sent("/api/v1/drops/hidden/claim")) assert.ok(!claim.body.includes(user.publicKey.toBase58()));
for (const n of [1, 2]) {
  await menu("Home");
  await tap("go-issue");
  await p.locator("#amount").fill("0.1");
  await tap("timing");
  await tap("issue");
  await at("reveal").waitFor({ timeout: 300_000 });
  await p.getByRole("button", { name: "Back to account" }).last().click();
  log("fresh wallet", n);
}
assert.equal(asked.slice(from).filter((x) => x.path === "/api/v1/tickets" || x.path === "/api/v1/session").length, 0, "both wallets came without the main wallet");
await c.close();

// 6. The drop. The hidden holder gets a share next to the one in the open.
const paid = await step("drop");
log("DROP", JSON.stringify(paid));
c = await open(1440, 900);
await see("Create your account");
await signIn(p, privy);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await at("balance").waitFor();
await menu("Drops");
await p.locator('[data-test="drops-total"]').waitFor({ timeout: 120_000 });
log("RECEIVED", await p.locator('[data-test="drops-total"]').innerText());
await snap("drops-received");

// 7. Most of it comes out: the tier is gone, and the old proof is worth nothing.
await tiers();
await see("Your hidden tier");
await tap("go-take");
await p.locator("#amount").fill(String(Math.floor(Number(info.amount) * 0.7)));
if (/In 10 to 60/.test(await p.locator("#right").innerText())) await tap("timing");
await snap("take-form");
await tap("take-confirm");
await at("reveal").waitFor({ timeout: 300_000 });
await p.getByRole("button", { name: "Back to account" }).last().click();
await tiers();
await until("the tier is gone", async () => !/Your hidden tier/.test(await at("supply-mine").innerText()));
await snap("supply-after");
await p.waitForTimeout(130_000);
const replay = await fetch("http://127.0.0.1:19481/api/v1/hidden/tickets", { method: "POST", body: ask.body }), why = await replay.json();
log("THE OLD PROOF AGAIN:", replay.status, JSON.stringify(why));
assert.equal(replay.status, 409);

// 8. Off again.
await step("off");
await p.reload();
await tiers();
await see("Your ZQASH");
await p.waitForTimeout(3000);
assert.equal(await p.locator('[data-test="supply"]').count(), 0);
await snap("off");
const hosts = [...new Set(asked.map((x) => x.host))], secret = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(!asked.some((x) => x.body.includes(secret)), "the account key does not leave the browser");
log("asked:", hosts.join(", "), hosts.every(allowed) ? "" : "SOMEBODY ELSE");
console.log("console messages:", problems.length, [...new Set(problems)].slice(0, 8).join("\n"));
await step("end");
console.log("BROWSER DONE");
await b.close();
process.exit(0);
