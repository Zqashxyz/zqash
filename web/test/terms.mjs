// Tier, tickets and purchase through the eyes of the user. Services are started by services/tiers/e2e.ts localnet <keys> --serve, or a live address on devnet.
//   node test/terms.mjs <chrome> <key with money> <screenshot folder> <rpc> <site or "local"> <admin> <password file> <CA of the test token> [390]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";
import { injectWallet } from "./wallet.mjs";
import { ui } from "./ui.mjs";

const [chrome, richPath, shots, rpcUrl, site, admin, passwordPath, ca, width = "1440"] = process.argv.slice(2), phone = width === "390", size = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, local = site === "local";
mkdirSync(shots, { recursive: true });
const rich = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(richPath, "utf8")))), user = Keypair.generate(), rpc = new Connection(rpcUrl, "confirmed");
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a), problems = [], requests = [];
const move = (from, to, lamports) => sendAndConfirmTransaction(rpc, new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports })), [from]);
await move(rich, user.publicKey, 245_000_000);

// As on the server: the site and /api on one address.
let url = site;
if (local) {
  const files = await serve(), gate = createServer((q, r) => {
    const api = q.url.startsWith("/api/"), to = api ? new URL(admin.replace(/:\d+$/, (p) => ":" + (Number(p.slice(1)) - 1))) : null;
    const f = request({ host: "127.0.0.1", port: api ? to.port : files.address().port, path: api ? q.url.slice(4) : q.url, method: q.method, headers: q.headers }, (a) => (r.writeHead(a.statusCode, a.headers), a.pipe(r)));
    q.pipe(f);
  });
  await new Promise((ok) => gate.listen(0, "127.0.0.1", ok));
  url = "http://127.0.0.1:" + gate.address().port;
}
let cookie = "";
const keyFile = join(tmpdir(), "zqterms-key-" + process.pid + ".json");
writeFileSync(keyFile + ".wallet", JSON.stringify([...user.secretKey]), { mode: 0o600 }); // the run failed: the money of the wallet is not lost
const call = async (path, body) => {
  const r = await fetch(`${admin}/admin/api/${path}`, body ? { method: "POST", body: JSON.stringify(body), headers: { cookie, "content-type": "application/json", "x-zqash-admin": "1" } } : { headers: { cookie } });
  cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  const j = await r.json();
  if (!r.ok) throw new Error(path + ": " + j.error);
  return j;
};
const setToken = async (value) => call("settings", { section: "token", value, rev: (await call("state")).settings.rev });
await call("login", { password: readFileSync(passwordPath, "utf8").trim() });
const before = (await call("state")).settings.token;
await setToken({ ...before, ca: "" });

const c = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "zqterms-")), { executablePath: chrome, args: ["--no-sandbox"], viewport: size, isMobile: phone, hasTouch: phone, acceptDownloads: true });
c.on("request", (r) => requests.push({ url: r.url(), body: r.postData() ?? "", headers: JSON.stringify(r.headers()) }));
c.on("console", (m) => m.type() !== "log" && problems.push(m.text()));
// The run failed: shows what the network answered, what was on the screen and where the test money is.
const bad = [];
c.on("response", (r) => r.status() >= 400 && bad.push(new Date().toISOString().slice(11, 19) + " " + r.status() + " " + r.url()));
c.on("requestfailed", (r) => bad.push(new Date().toISOString().slice(11, 19) + " " + r.failure()?.errorText + " " + r.url()));
process.on("uncaughtException", async (e) => {
  console.log(String(e).slice(0, 300));
  console.log("network:", bad.slice(-20).join("\n"));
  console.log("console:", problems.slice(-10).join("\n"));
  console.log("screen:", await p.locator("body").innerText().catch(() => "none"));
  await p.screenshot({ path: shots + "/failed.png", fullPage: !(await p.locator("body.sheet").count()) }).catch(() => {});
  await setToken({ ...before, ca: "" }).catch((x) => console.log("CA not removed:", x.message));
  console.log("money of the run: node test/rescue.ts", keyFile, user.publicKey.toBase58());
  process.exit(1);
});
await injectWallet(c, user);
let messages = 0;
await c.exposeFunction("__count", () => void messages++);
await c.addInitScript(() => { const f = window.__signMessage; window.__signMessage = (m) => (window.__count(), f(m)); });
const p = await c.newPage();
p.on("pageerror", (e) => problems.push(e.message));
const tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 90_000) => p.getByText(t, { exact: false }).locator("visible=true").nth(0).waitFor({ timeout });
let n = 0;
const snap = async (name) => {
  await p.waitForTimeout(200);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ": wider than the screen");
  await p.screenshot({ path: `${shots}/tiers-${width}-${String(++n).padStart(2, "0")}-${name}.png`, fullPage: !(await p.locator("body.sheet").count()) });
};
const { home, balance } = ui(() => p);
/** How many wallets are in use: the account card on a computer, the Wallets page on a phone. */
const inUse = async (n, of, timeout) => {
  if (phone) await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Wallets" }).click();
  await see(`${n} of ${of} ${phone ? "" : of === 1 ? "wallet " : "wallets "}in use`, timeout);
  if (phone) await home();
};
const TOKEN = /\btiers?\b|\btoken\b|\bholder\b|\bupgrade\b|\bbuy\b|\$zqash/i;

await p.goto(url);
await tap("more-wallets");
await tap("wallet-Test Wallet");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(keyFile);
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await tap("ready-next");
await p.locator("#amount").fill("0.11");
await see("Fee 0.2%");
await tap("deposit");
await balance("0.11 SOL");
assert.equal(messages, 1, "one sign-in, on deposit");
await tap("next-issue");
await p.waitForFunction(() => document.querySelector("#amount")?.value); // the site filled in its own amount, typing is possible now
await p.locator("#amount").fill("0.05");
await tap("timing");
await tap("issue");
await p.locator('[data-test="reveal"]').waitFor({ timeout: 120_000 });
await tap("use-wallet");
await home();
await p.locator('[data-test="wallet-item"][data-state="active"]').waitFor();
assert.ok(!TOKEN.test(await p.locator("body").innerText()), "not a word about the token in beta");
await p.waitForTimeout(3000);
await tap("go-issue");
await see("You have an active wallet");
await snap("beta-limit");
assert.ok(!TOKEN.test(await p.locator("body").innerText()));
assert.ok(!requests.some((r) => /token\/plan|plan-[\w-]+\.(js|css)/.test(r.url)), "the tier screen is not even loaded in beta");
await home();
say("beta: one sign-in, no second wallet, not a word about the token");

await setToken({ ...before, ca, symbol: "ZQASH", testPriceUsd: 0.01, testSolUsd: 42_000 });
await p.waitForTimeout(500);
await p.reload();
await inUse(1, 1);
await snap("home-free");
if (phone) await p.getByRole("button", { name: "Menu" }).click();
await tap("tier");
await see("You're on Free");
await p.locator("#amount").fill("0.005");
await p.locator('[data-test="buy"]:enabled').waitFor();
await snap("tiers");
await p.evaluate(() => void (globalThis.__deny = true));
await tap("buy");
await see("You declined it");
await p.evaluate(() => void (globalThis.__deny = false));
await tap("buy");
await see("Bought.");
await see("You're on Holder");
await snap("bought");
assert.equal(messages, 1, "no second sign-in after the purchase");
await home();
await inUse(1, 5);
await tap("go-add");
await p.locator("#amount").fill("0.1");
await see("Fee 0.1%");
await snap("holder-fee");
await tap("deposit");
await balance(/^0\.15\d* SOL$/);
say("purchase in the interface: Holder at once, fee 0.1%");
await tap("next-issue");
await p.waitForFunction(() => document.querySelector("#amount")?.value); // the site filled in its own amount, typing is possible now
await p.locator("#amount").fill("0.05");
await tap("timing");
await tap("issue");
await p.locator('[data-test="reveal"]').waitFor({ timeout: 120_000 });
await tap("use-wallet");
await home();
await inUse(2, 5);
await snap("home-holder");
say("second wallet with a Holder ticket");
// A return frees a slot
await p.locator('[data-test="wallet-item"][data-state="active"]').first().click();
await tap("send-back");
await tap("send-back-confirm");
await p.waitForFunction(() => /^\+/m.test(document.body.innerText), null, { timeout: 90_000 });
await home();
await inUse(1, 5, 60_000);
say("the wallet was returned, the slot is free");
await p.waitForFunction(() => document.querySelectorAll('[data-test="wallet-item"][data-state="active"]').length === 1, null, { timeout: 60_000 });
// Money back
await p.locator('[data-test="wallet-item"][data-state="active"]').first().click();
await tap("send-back");
await tap("send-back-confirm");
await p.waitForFunction(() => /^\+/m.test(document.body.innerText), null, { timeout: 90_000 });
await home();
await tap("go-withdraw");
await p.locator('[data-test="to"]').fill(user.publicKey.toBase58());
await p.getByRole("button", { name: "Max" }).click();
await tap("timing");
await tap("withdraw");
await p.waitForFunction(() => /^Done$/m.test(document.body.innerText), null, { timeout: 150_000 });
await home();

// Who saw what
const main = user.publicKey.toBase58(), wallets = [...new Set(await p.locator('#left a.row[href*="/tx/"] small').allInnerTexts())].filter((x) => x.startsWith("Wallet"));
const toApi = requests.filter((r) => new URL(r.url).pathname.startsWith("/api/")), toRelay = requests.filter((r) => /\/v1\/(submit|ticket\/return)/.test(r.url));
const tickets = toRelay.flatMap((r) => r.body.match(/"nonce":[^}]*?"([\w+/=]{40,})"/)?.[1] ?? []);
assert.ok(toApi.some((r) => r.body.includes(main)) && toRelay.length >= 3 && toRelay.some((r) => r.url.includes("ticket/return")), "there is something to search in");
assert.ok(toRelay.every((r) => !r.headers.toLowerCase().includes("bearer") && !r.headers.toLowerCase().includes("cookie")), "the pass did not go to the relayer");
assert.ok(toApi.every((r) => !r.url.includes("return")));
for (const t of tickets) assert.ok(!toApi.some((r) => r.body.includes(t)), "the ticket was not shown to the tier service");
say(`wallets ${wallets.length}, tickets in requests ${tickets.length}, nothing shared between the services`);
await setToken({ ...before, ca: "" });
await p.reload();
await see("Balance");
await p.waitForTimeout(3000);
assert.ok(!TOKEN.test(await p.locator("#left").innerText()), "CA removed: beta again");
const real = problems.filter((x) => !/favicon/.test(x));
assert.deepEqual(real, []);
say("CA removed, the site is in beta again. Clean console");
await c.close();
const left = await rpc.getBalance(user.publicKey);
if (left > 5000) await move(user, rich.publicKey, left - 5000);
process.exit(0);
