// The admin panel through the eyes of the admin, in a real browser. The wallet in the page is a test one, signatures and transactions are real (devnet).
//   node admin/test/admin.mjs <chrome> <address> <password file> <pool admin key> <screenshot folder>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair, Transaction } from "@solana/web3.js";
import { chromium } from "playwright-core";

const [chrome, url, passwordPath, adminPath, shots] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const password = readFileSync(passwordPath, "utf8").trim(), admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(adminPath, "utf8")))), problems = [], outside = new Set();
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
async function open(width) {
  const c = await b.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width === 390, hasTouch: width === 390 });
  await c.exposeFunction("signAsAdmin", (raw) => {
    const t = Transaction.from(Buffer.from(raw, "base64"));
    t.partialSign(admin);
    return t.serialize().toString("base64");
  });
  await c.addInitScript((address) => {
    const b64 = (u) => btoa(String.fromCharCode(...u));
    window.phantom = { solana: { publicKey: null, async connect() { this.publicKey = { toString: () => address }; }, async signTransaction(t) {
      const s = await window.signAsAdmin(b64(t.serialize({ requireAllSignatures: false })));
      return { serialize: () => Uint8Array.from(atob(s), (x) => x.charCodeAt(0)) };
    } } };
  }, admin.publicKey.toBase58());
  const p = await c.newPage();
  p.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
  p.on("pageerror", (e) => problems.push(e.message));
  p.on("request", (r) => new URL(r.url()).origin !== new URL(url).origin && outside.add(r.url()));
  p.on("dialog", (d) => d.accept());
  await p.goto(url + "/admin/");
  return p;
}
const toast = async (p, text) => {
  await p.locator("#toast", { hasText: text }).waitFor({ timeout: 90_000 });
  await p.waitForFunction(() => ![...document.querySelectorAll("button")].some((x) => x.disabled));
};
const tab = async (p, name, title) => {
  await p.locator(`nav a[href="#${name}"]`).click();
  await p.locator("h1", { hasText: title }).waitFor();
};
const press = (p, card, button) => p.locator(".card", { has: p.locator("h2", { hasText: card }) }).getByRole("button", { name: button, exact: true }).click();

const p = await open(1440);
await p.getByLabel("Password").fill("wrong password here");
await p.getByRole("button", { name: "Log in" }).click();
await p.locator("#toast", { hasText: "Wrong password" }).waitFor();
problems.splice(0); // the browser itself writes the 401 for a wrong password to the console
await p.screenshot({ path: shots + "/login.png" });
await p.getByLabel("Password").fill(password);
await p.getByRole("button", { name: "Log in" }).click();
await p.locator("h1", { hasText: "Overview" }).waitFor();
say("sign-in: a wrong password is rejected, the right one lets in");

await tab(p, "tiers", "Token and tiers");
if (await p.getByRole("button", { name: "Connect it" }).count()) {
  await press(p, "Lower fees are off", "Connect it");
  await toast(p, "Pool updated");
  assert.equal(await p.getByRole("button", { name: "Connect it" }).count(), 0);
  say("the reduced fee is connected to the pool with the admin signature");
}
const pro = p.getByLabel("Active wallets").nth(2), old = await pro.inputValue();
await pro.fill("30");
await press(p, "Tiers", "Save");
await toast(p, "Saved");
await p.reload();
await p.locator("h1", { hasText: "Token and tiers" }).waitFor();
assert.equal(await p.getByLabel("Active wallets").nth(2).inputValue(), "30");
await p.getByLabel("Active wallets").nth(2).fill(old);
await press(p, "Tiers", "Save");
await toast(p, "Saved");
await p.getByLabel(/Token address/).fill("not an address");
await press(p, "Token", "Save");
await toast(p, "not a Solana address");
problems.splice(0); // 400 from the check
say("tiers are saved and survive a reload, a bad CA is rejected");

await tab(p, "limits", "Fees and limits");
const pool = p.locator(".card", { has: p.locator("h2", { hasText: "Pool, on chain" }) });
await pool.getByRole("button", { name: "Pause deposits" }).click();
await toast(p, "Pool updated");
await pool.getByRole("button", { name: "Open deposits" }).waitFor();
await pool.getByRole("button", { name: "Open deposits" }).click();
await toast(p, "Pool updated");
await pool.getByRole("button", { name: "Pause deposits" }).waitFor();
say("deposits stopped and opened again with the admin signature");

await tab(p, "background", "Background");
const on = (await p.getByRole("button", { name: "Stop", exact: true }).count()) > 0;
await p.getByRole("button", { name: on ? "Stop" : "Start", exact: true }).click();
await toast(p, on ? "Stopped" : "Started");
await p.getByRole("button", { name: on ? "Start" : "Stop", exact: true }).click();
await toast(p, on ? "Started" : "Stopped");
say(`background operations: switched and put back as they were (${on ? "on" : "off"})`);

await p.getByRole("button", { name: "Everything so far is ours" }).click();
await toast(p, "Marked");
await tab(p, "overview", "Overview");
assert.match(await p.locator("tr", { hasText: "Users" }).first().innerText(), /^Users\s+0\s+0\s+0\s+0\s+0/);
say("our checks are marked, users are 0");
await p.waitForTimeout(8500); // alert sent
for (const [name, title] of [["overview", "Overview"], ["tiers", "Token and tiers"], ["limits", "Fees and limits"], ["background", "Background"], ["updates", "Updates"], ["errors", "Errors"], ["journal", "Journal"]]) {
  await tab(p, name, title);
  await p.screenshot({ path: `${shots}/${name}-1440.png`, fullPage: true });
}
assert.ok((await p.locator("main").innerText()).includes("pool: "));
const m = await open(390);
await m.getByLabel("Password").fill(password);
await m.getByRole("button", { name: "Log in" }).click();
await m.locator("h1", { hasText: "Overview" }).waitFor();
await m.waitForTimeout(4000);
for (const [name, title] of [["overview", "Overview"], ["tiers", "Token and tiers"], ["limits", "Fees and limits"], ["background", "Background"], ["journal", "Journal"]]) {
  await tab(m, name, title);
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ": the page is wider than the phone");
  await m.screenshot({ path: `${shots}/${name}-390.png`, fullPage: true });
}
await p.getByRole("button", { name: "Log out" }).click();
await p.getByLabel("Password").waitFor();
const after = await p.evaluate(() => fetch("/admin/api/state").then((r) => r.status));
assert.equal(after, 401);
say("no data after signing out");
assert.deepEqual([...outside], [], "the page goes nowhere else");
assert.deepEqual(problems.filter((x) => !x.includes("401")), []);
say("clean console, no foreign requests");
await b.close();
