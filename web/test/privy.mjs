// Sign-in through Privy, for real: our build under its real address, real answers of Privy, a test wallet. No money is moved.
//   VITE_NETWORK=mainnet VITE_LOGIN=privy VITE_PRIVY_APP_ID=<id> npm run build
//   VITE_NETWORK=mainnet node test/privy.mjs <chrome> <user key> <second user key> <1440|390> <screenshots>
// ZQASH_TEST_ENGINE: chromium (default), firefox or webkit. Prints every request to Privy with the names of the fields in it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import * as playwright from "playwright-core";
import { AccountKey, exportKeyFile } from "../../packages/account/src/keys.ts";
import { origin } from "./origin.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, aPath, bPath, width, shots] = process.argv.slice(2), ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", CR = ENGINE === "chromium", phone = width === "390";
mkdirSync(shots, { recursive: true });
const load = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8")))), A = load(aPath), B = load(bPath), [a, b] = [A, B].map((k) => k.publicKey.toBase58());
const site = await origin(), requests = [], lines = [], frames = [], t0 = Date.now();
const log = (...x) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...x);
const br = await playwright[ENGINE].launch({ ...(CR && { executablePath: chrome, args: site.args }), proxy: site.options.proxy });
async function context() {
  const c = await br.newContext({ ...site.options, viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, ...(ENGINE !== "firefox" && { isMobile: phone }), acceptDownloads: true });
  c.on("request", (r) => requests.push({ method: r.method(), url: r.url(), body: r.postData() ?? "", headers: JSON.stringify(r.headers()), r }));
  c.on("response", (r) => { const q = requests.find((x) => x.r === r.request()); if (q) q.status = r.status(); });
  c.on("console", (m) => lines.push(`${m.type()}: ${m.text()}`));
  c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
  // What the page tells the frame of Privy, and back.
  await c.exposeFunction("__frame", (host, s) => void frames.push(host + " " + s));
  await c.addInitScript(() => addEventListener("message", (e) => { try { void __frame(location.host, JSON.stringify(e.data)); } catch {} }, true));
  await injectWallet(c, A, "Phantom", B);
  return c;
}
let c = await context(), p = await c.newPage(), shot = 0;
const tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 20_000) => p.getByText(t).locator("visible=true").first().waitFor({ timeout });
const snap = async (n) => { await p.waitForTimeout(300); const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${n}: wider by ${wide}`); await p.screenshot({ path: `${shots}/${CR ? "" : ENGINE + "-"}${width}-${String(++shot).padStart(2, "0")}-${n}.png` }); };
const set = (k, v) => p.evaluate(([k, v]) => void (globalThis[k] = v), [k, v]);
const toPrivy = (from = 0) => requests.slice(from).filter((r) => /privy/.test(new URL(r.url).host));
const store = () => p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));
const wallet = () => p.evaluate(() => localStorage.getItem("zqash:wallet:address")), session = () => p.evaluate(() => !!localStorage.getItem("privy:token"));
const failed = async (e) => { await p.screenshot({ path: `${shots}/${ENGINE}-${width}-failed.png` }).catch(() => {}); console.error(e, "\n", [...new Set(lines)].slice(0, 20).join("\n ")); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const enter = async (who) => { await tap("wallet-Phantom"); await p.locator('[data-test="create"]').waitFor({ timeout: 40_000 }); assert.equal(await wallet(), who); assert.ok(await session(), "Privy session"); };

// 1. The page itself does not ask Privy for anything
await p.goto(site.url);
await p.locator('[data-test="more-wallets"]').waitFor();
await p.waitForTimeout(1500);
assert.equal(toPrivy().length, 0);
log("the page is open, requests to Privy: 0");
await snap("connect");
// 2. Refusals
await set("__denyConnect", true);
await tap("wallet-Phantom");
await see("You declined it in your wallet");
await set("__denyConnect", false);
await set("__denyMessage", true);
await tap("wallet-Phantom");
await p.locator(".sg-err").waitFor({ state: "detached" });
await see("You declined it in your wallet");
await snap("declined");
assert.equal(await wallet(), null);
assert.equal(await session(), false);
log("refused the connection, refused the signature: not signed in, the message is shown");
// 3. Reload while the signature window is open
await set("__denyMessage", false);
await set("__hold", true);
await tap("wallet-Phantom");
await see("Sign the message in your wallet");
await snap("sign");
await p.reload();
await p.locator('[data-test="more-wallets"]').waitFor();
await p.waitForTimeout(1500);
assert.equal(await wallet(), null);
log("reloaded before the signature: not signed in, the button is there");
// 4. Sign-in
await enter(a);
await snap("signed-in");
log("signed in as", a);
let from = requests.length;
await p.reload();
await p.locator('[data-test="create"]').waitFor();
await p.waitForTimeout(1500);
assert.equal(toPrivy(from).length, 0);
log("reloaded: still signed in, requests to Privy: 0");
// 5. Another account in the wallet
await p.evaluate(() => __switch(1));
await p.locator('[data-test="more-wallets"]').waitFor();
await p.waitForFunction(() => !localStorage.getItem("privy:token"), null, { timeout: 20_000 });
await see("You switched wallets. Connect the new one.");
await snap("switched");
await enter(b);
log("switched accounts in the wallet: signed out, then in as", b);
// 6. Sign out and in again
const out = async () => { await tap("disconnect"); await p.locator('[data-test="more-wallets"]').waitFor(); await p.waitForFunction(() => !localStorage.getItem("privy:token"), null, { timeout: 20_000 }); };
await out();
await p.reload();
await p.locator('[data-test="more-wallets"]').waitFor();
await p.evaluate(() => localStorage.setItem("__active", 0));
await enter(a);
log("signed out, reloaded, signed in again");
await out();
// 7. The common window
await tap("more-wallets");
await p.locator("#privy-modal-content").waitFor({ timeout: 20_000 });
await p.waitForTimeout(1500);
await snap("more-wallets");
await p.locator("#privy-modal-content").getByRole("button", { name: /close/i }).first().click();
await p.locator('[data-test="more-wallets"]:enabled').waitFor();
assert.equal(await wallet(), null);
await tap("more-wallets");
await p.locator("#privy-modal-content").getByText("Phantom", { exact: true }).first().click();
await p.locator('[data-test="create"]').waitFor({ timeout: 40_000 });
assert.equal(await wallet(), a);
await snap("more-wallets-done");
log("More wallets: closed, opened again, signed in from the window of Privy");
// 8. The account, then sign out of the device
await tap("create");
await see("Lose this key, lose the account.");
const dir = mkdtempSync(join(tmpdir(), "zqprivy-")), [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(join(dir, "key.json"));
const key = JSON.parse(readFileSync(join(dir, "key.json"), "utf8")).key;
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "key.json"));
await tap("ready-next");
await p.waitForTimeout(2500);
await snap("account");
const signedIn = await store();
if (phone) await p.locator("#right .back").click();
await p.locator('[data-test="account-key"]').click();
await tap("forget");
await Promise.all([p.waitForEvent("load", { timeout: 20_000 }), tap("forget-yes")]);
await p.locator('[data-test="more-wallets"]').waitFor();
await p.waitForTimeout(1000);
assert.ok(!/privy|zqash:wallet/.test(await store()), "nothing is left: " + (await store()).slice(0, 300));
log("signed out of the device: neither the wallet nor the session of Privy is left");
const normal = requests.length, normalLines = lines.length;
await c.close();

// 9. Privy is cut off: the key opens the account, the wallet connects directly
site.blocked.add("auth.privy.io");
c = await context();
p = await c.newPage();
await p.goto(site.url);
let at = Date.now();
await tap("wallet-Phantom");
await p.locator('[data-test="create"]').waitFor({ timeout: 30_000 });
log("Privy is blocked: the wallet is connected directly in", ((Date.now() - at) / 1000).toFixed(1), "s");
assert.equal(await wallet(), a);
await out();
at = Date.now();
await tap("more-wallets");
await p.getByRole("link", { name: /Jupiter/ }).waitFor({ timeout: 20_000 });
await snap("blocked-own-list");
log("Privy is blocked: More wallets shows our own list in", ((Date.now() - at) / 1000).toFixed(1), "s");
await p.reload();
const other = AccountKey.generate();
writeFileSync(join(dir, "other.json"), exportKeyFile(other));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "other.json"));
await p.locator('[data-test="go-add"]').waitFor({ state: "attached", timeout: 30_000 });
log("Privy is blocked: the key opens the account");
await c.close();

// 10. What Privy got
const fields = (s) => { try { const j = JSON.parse(s); return Array.isArray(j) ? `[${j.length} x ${Object.keys(j[0] ?? {})}]` : Object.keys(j).join(", "); } catch { return s ? s.length + " bytes" : ""; } };
const forms = (k) => [base58.encode(k), Buffer.from(k).toString("base64"), Buffer.from(k).toString("base64url"), Buffer.from(k).toString("hex"), [...k].join(",")];
const secrets = [key, ...forms(base58.decode(key.slice(3)).slice(0, 32)), other.toString(), ...forms(other.bytes())];
const everything = [...requests.map((r) => r.url + r.body + r.headers), ...frames, ...lines, signedIn];
assert.equal(everything.filter((x) => secrets.some((f) => x.includes(f))).length, 0, "account key");
const list = new Map();
requests.forEach((r, n) => (r.n = n));
for (const r of toPrivy()) { const u = new URL(r.url), s = r.status ?? (r.n >= normal ? "blocked" : "no answer"), k = `${r.method} ${u.host}${u.pathname.replace(/oneshot\/.*/, "oneshot/*").replace(/_next\/static\/.*/, "_next/static/*").replace(/[0-9a-f-]{36}|cl[a-z0-9]{20,}|cmy[a-z0-9]+|[\w-]{20,}(?=\.js)/g, "*")} ${s}  {${fields(r.body)}}`; list.set(k, (list.get(k) ?? 0) + 1); }
console.log("REQUESTS TO PRIVY");
for (const [k, n] of list) console.log(`  ${n} x ${k}`);
console.log("BODIES", [...new Map(toPrivy().filter((r) => r.body).map((r) => [new URL(r.url).pathname.slice(0, 60), r.body.slice(0, r.url.includes("cdn-cgi") ? 60 : 900).replace(/("(?:refresh_token|signature)":")[^"]+/g, "$1***")])).entries()].map(([u, x]) => `\n  ${u}\n    ${x}`).join(""));
console.log("HOSTS", [...site.hosts].map(([h, n]) => `${h} ${n}`).join(", "));
console.log("messages to frames:", frames.length, [...new Set(frames.map((f) => f.slice(0, 160)))].slice(0, 12).join("\n   "));
console.log("STORAGE when signed in:", Object.entries(JSON.parse(signedIn)[0]).map(([k, v]) => `${k} (${v.length})`).join(", "), "| cookies:", JSON.parse(signedIn)[2].split("; ").map((x) => x.split("=")[0]).join(", "));
console.log("CONSOLE with Privy working:", [...new Set(lines.slice(0, normalLines))].join("\n  ") || "clean");
console.log("CONSOLE with Privy blocked:", [...new Set(lines.slice(normalLines))].join("\n  ") || "clean");
log("account key: nowhere. Screens:", shot);
await br.close();
process.exit(0);
