// Every way through the sign-in page, for real: real answers of Privy, the real account worker, test wallets named after the real ones. No money is moved.
//   VITE_NETWORK=mainnet node test/login.mjs <chrome> <user key> <screenshots> [sizes] [live]
// Without "live" the build in dist is opened under its real address. ZQASH_TEST_ENGINE: chromium (default), firefox or webkit.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { AccountKey, exportKeyFile } from "../../packages/account/src/keys.ts";
import { origin } from "./origin.mjs";
import { injectWallet, settled } from "./wallet.mjs";

const [chrome, userPath, shots, sizes = "1280x720,1440x900,1904x1272,2560x1440,820x1180,390x844", live] = process.argv.slice(2), ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", CR = ENGINE === "chromium";
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), me = user.publicKey.toBase58(), t0 = Date.now(), dir = mkdtempSync(join(tmpdir(), "zqlogin-"));
const site = live ? { url: "https://app.zqash.xyz", args: ["--no-sandbox"], options: {} } : await origin(), WALLETS = ["Phantom", "Solflare", "Backpack"];
const br = await playwright[ENGINE].launch({ ...(CR && { executablePath: chrome, args: site.args }), ...(site.options.proxy && { proxy: site.options.proxy }) });
const file = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
const mine = AccountKey.generate(), plain = file("zqash-account-key.json", exportKeyFile(mine)), locked = file("with-password.json", exportKeyFile(mine, "correct horse")), foreign = file("another.json", exportKeyFile(AccountKey.generate())), junk = file("notes.txt", "hello");
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
let c, p, size, shot, lines;
const q = (id) => p.locator(`[data-test="${id}"]`), tap = (id) => q(id).click(), see = (t, timeout = 30_000) => p.getByText(t, { exact: false }).locator("visible=true").first().waitFor({ timeout });
const snap = async (n) => {
  await p.waitForTimeout(350);
  const m = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, yellow: [...document.querySelectorAll(".sg-b.y")].filter((e) => !e.closest("[inert]")).length, robots: document.querySelector("meta[name=robots]")?.content }));
  assert.ok(m.wide <= 0, `${n}: wider by ${m.wide}`);
  assert.ok(m.yellow <= 1, `${n}: ${m.yellow} yellow buttons`);
  await p.screenshot({ path: `${shots}/${CR ? "" : ENGINE + "-"}${size}-${String(++shot).padStart(2, "0")}-${n}.png` });
};
const set = (k, v) => p.evaluate(([k, v]) => void (globalThis[k] = v), [k, v]);
const opened = () => q("go-add").waitFor({ state: "attached", timeout: 40_000 });
const modal = () => p.locator("#privy-modal-content"), row = (name) => modal().getByRole("button").getByText(name, { exact: true }).first(), phone = () => parseInt(size) < 820;
/** The button of a wallet: a spinner at once, then the window of Privy with this wallet on top. */
async function press(name) {
  await tap("wallet-" + name);
  await p.locator(`[data-test="wallet-${name}"][aria-busy=true] .spin`).or(modal()).first().waitFor({ timeout: 1000 });
  const list = (await settled(p, name)).filter((x) => [...WALLETS, "Jupiter Wallet"].includes(x));
  assert.equal(list[0], name);
  assert.deepEqual([...list].sort(), [...WALLETS, "Jupiter Wallet"].sort());
  assert.equal(await p.locator(".sg-b[aria-busy=true]").count(), 0, "the window is here, the button does not spin");
}
/** Nothing waits, nothing covers the page. */
async function quiet() {
  await modal().waitFor({ state: "detached", timeout: 3000 });
  assert.equal(await p.locator("#start [aria-busy=true]").count(), 0);
}
async function close() {
  await modal().getByRole("button", { name: /close/i }).first().click();
  await modal().waitFor({ state: "detached" });
  await p.waitForTimeout(50);
  assert.equal(await p.locator("[aria-busy=true]").count(), 0, "closed: every button is ready");
}
async function inside(name) {
  await q("create").waitFor({ timeout: 40_000 });
  await see("Your wallet is connected");
  assert.deepEqual(await p.evaluate(() => [localStorage.getItem("zqash:wallet"), localStorage.getItem("zqash:wallet:address"), !!localStorage.getItem("privy:token")]), [name, me, true]);
}
/** What a refusal, a silent wallet or a cut off address writes to the console by itself (Privy warns about each). Anything else stays in the report. */
const cut = (from) => { const own = lines.splice(from); lines.push(...own.filter((x) => !/No Solana accounts found|Error authenticating session|Error: Internal error|the window is closed|Not supported on this device|User rejected|Privy is not available|Failed to load resource|auth\.privy\.io|access control|NetworkError|Cross-Origin/.test(x))); };
async function toConnect() {
  if (phone()) await tap("go-add");
  await p.getByRole("button", { name: "Connect wallet", exact: true }).locator("visible=true").first().click();
  await q("wallet-Solflare").waitFor();
}
/** A clean browser: nothing is left from the previous way. */
async function fresh(wallets = WALLETS) {
  await c?.close();
  const [width, height] = size.split("x").map(Number);
  c = await br.newContext({ ...site.options, viewport: { width, height }, hasTouch: width <= 820, ...(phone() && { userAgent: PHONE }), ...(ENGINE !== "firefox" && { isMobile: phone() }), acceptDownloads: true });
  // log and debug: Privy talks to itself there
  c.on("console", (m) => !["log", "debug"].includes(m.type()) && lines.push(`${m.type()}: ${m.text()}`));
  c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
  if (wallets.length) await injectWallet(c, user, wallets);
  p = await c.newPage();
  const r = await p.goto(site.url);
  await see("Create your account");
  if (live) assert.match(r.headers()["x-robots-tag"] ?? "", /noindex/);
  assert.match(r.headers()["content-security-policy"], /default-src 'none'; script-src 'self';.*connect-src 'self' https:\/\/auth\.privy\.io;/);
}
const failed = async (e) => { await p?.screenshot({ path: `${shots}/${size}-failed.png` }).catch(() => {}); console.error(e, "\n", [...new Set(lines)].slice(0, 20).join("\n ")); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);

for (size of sizes.split(",")) {
  shot = 0;
  lines = [];
  const done = [];
  // 1. The button of every wallet
  for (const name of WALLETS) {
    await fresh();
    if (name === "Phantom") await snap("start");
    await press(name);
    await snap("window-" + name);
    await close();
    // again, and through to the end
    await press(name);
    await row(name).click();
    await inside(name);
    await snap("connected-" + name);
    await p.reload();
    await q("create").waitFor();
    // out, and in with another one: the last used wallet does not take the first place
    await tap("disconnect");
    const other = WALLETS.find((x) => x !== name);
    await press(other);
    await row(other).click();
    await inside(other);
    done.push(name);
  }
  // 2. A refusal of the connection and of the signature, a wallet that breaks: the window is gone, the button is ready
  await tap("disconnect");
  await q("wallet-Phantom").waitFor();
  const clean = lines.length;
  for (const [flag, text] of [["__denyConnect", "You declined it in your wallet. Nothing was sent."], ["__denyMessage", "You declined it in your wallet. Nothing was sent."], ["__broken", "Your wallet didn't answer. Open it and try again."]]) {
    await set(flag, true);
    await press("Phantom");
    await row("Phantom").click();
    await see(text);
    await quiet();
    assert.equal(await p.locator(".sg-err").count(), 1);
    assert.ok(!/Solana didn't accept/.test(await p.locator("#start").innerText()));
    assert.equal(await p.evaluate(() => localStorage.getItem("privy:token")), null);
    await snap(flag === "__broken" ? "error" : "declined-" + (flag === "__denyConnect" ? "connect" : "sign"));
    await set(flag, false);
  }
  done.push("declined x2", "error");
  // 3. The wallet keeps silent. The window is closed: the button is ready, an answer that comes later changes nothing, the next try works
  await set("__holdConnect", true);
  await press("Phantom");
  await row("Phantom").click();
  await modal().getByText("Waiting for Phantom").waitFor();
  await snap("silent");
  await close();
  await p.evaluate(() => (__holdConnect = false, __answer()));
  await p.waitForTimeout(2500);
  await quiet();
  assert.equal(await p.evaluate(() => localStorage.getItem("zqash:wallet")), null);
  await set("__hold", true);
  await press("Solflare");
  await row("Solflare").click();
  await modal().getByText("Sign to verify").waitFor();
  await snap("sign");
  await close();
  await set("__hold", false);
  await press("Backpack");
  await row("Backpack").click();
  await inside("Backpack");
  done.push("silent wallet x2, another one after it");
  // a hardware wallet that cannot sign messages still gets in
  await tap("disconnect");
  await set("__noMessage", true);
  await press("Phantom");
  await row("Phantom").click();
  await q("create").waitFor({ timeout: 40_000 });
  assert.equal(await p.evaluate(() => localStorage.getItem("zqash:wallet")), "Phantom");
  await quiet();
  cut(clean);
  done.push("no signature of messages");
  // 4. More wallets
  await fresh();
  await tap("more-wallets");
  await settled(p, "Solflare");
  await p.waitForTimeout(500);
  await snap("more-wallets");
  await close();
  await tap("more-wallets");
  await settled(p, "Solflare");
  await row("Solflare").click();
  await inside("Solflare");
  done.push("More wallets");
  // 5. No wallets in the browser: the same buttons, the same window, and from there the extension or the app of the wallet
  await fresh([]);
  assert.equal(await p.locator("#start small").count(), 0, "no hints on the buttons");
  await snap("no-wallets");
  for (const name of WALLETS) {
    await press(name);
    await snap("absent-" + name);
    // Only the address matters, the page of the wallet is not opened.
    await p.evaluate(() => { globalThis.__went = []; globalThis.open = (u) => (__went.push(String(u)), null); });
    await row(name).click();
    await modal().getByText(`To connect to ${name}`).waitFor();
    const [to] = await p.evaluate(() => __went), id = name.toLowerCase();
    assert.match(to, phone() ? new RegExp(`^https://${id}\\.(app|com)/ul/(v1/)?browse/https%3A%2F%2Fapp\\.zqash\\.xyz`) : new RegExp(`^https://(chrome\\.google\\.com/webstore/detail|chromewebstore\\.google\\.com/detail|addons\\.mozilla\\.org/.*firefox/addon)/${id}`));
    if (name === "Phantom") await snap("absent-next");
    await close();
  }
  await tap("more-wallets");
  await settled(p, "Phantom");
  await close();
  // The wallet app opens our page with the marks of Privy in the address
  await p.goto(site.url + "/?privy_connector=solana_adapter&privy_wallet_client=phantom&privy_connect_only=false");
  await see("Create your account");
  assert.equal(p.url(), site.url + "/");
  done.push("not installed x3");
  // 5a. Privy is cut off: the wallet connects directly, without a wallet our own list is shown
  if (!live) {
    const edge = lines.length;
    site.blocked.add("auth.privy.io");
    for (const name of WALLETS) {
      await fresh();
      await tap("wallet-" + name);
      await q("create").waitFor({ timeout: 20_000 });
      assert.deepEqual(await p.evaluate(() => [localStorage.getItem("zqash:wallet"), localStorage.getItem("privy:token")]), [name, null]);
    }
    await tap("disconnect");
    await q("wallet-Phantom").waitFor();
    // The window of the wallet is left without an answer: the button can be pressed again, and by itself it is ready after the page has the focus back
    await set("__holdConnect", true);
    await tap("wallet-Phantom");
    await see("Waiting for your wallet");
    await snap("cut-waiting");
    await p.evaluate(() => dispatchEvent(new Event("focus")));
    await see("Your wallet didn't answer. Open it and try again.", 10_000);
    await quiet();
    await tap("wallet-Phantom");
    await see("Waiting for your wallet");
    await set("__holdConnect", false);
    await tap("wallet-Phantom");
    await q("create").waitFor({ timeout: 20_000 });
    await fresh([]);
    await tap("wallet-Phantom");
    await see("Connect your wallet");
    assert.equal(await p.locator("a.sg-b.has").count(), 4);
    await snap("cut-own-list");
    await p.getByRole("button", { name: "Back" }).click();
    await p.waitForTimeout(500);
    cut(edge);
    site.blocked.clear();
    done.push("Privy cut off");
  }
  // 5b. Inside the account: the same buttons, the same window
  await fresh();
  await q("key-input").setInputFiles(plain);
  await opened();
  await p.waitForTimeout(1500);
  await toConnect();
  await press("Solflare");
  await snap("account-window");
  await p.keyboard.press("Escape");
  await modal().waitFor({ state: "detached" });
  await q("wallet-Solflare").waitFor();
  await set("__denyConnect", true);
  const calm = lines.length;
  await press("Solflare");
  await row("Solflare").click();
  await see("You declined it in your wallet. Nothing was sent.");
  cut(calm);
  await set("__denyConnect", false);
  await snap("account-declined");
  await press("Solflare");
  await row("Solflare").click();
  await q("wallet-Solflare").waitFor({ state: "detached", timeout: 40_000 });
  assert.deepEqual(await p.evaluate(() => [localStorage.getItem("zqash:wallet"), !!localStorage.getItem("privy:token")]), ["Solflare", true]);
  await snap("account-connected");
  done.push("inside the account");
  await fresh([]);
  // 6. The key as a string: empty, wrong, damaged, right
  await tap("key-submit");
  assert.equal(await p.evaluate(() => document.activeElement.id), "key");
  await q("key-text").fill("hello");
  await tap("key-submit");
  await see("This isn't a Zqash account key.");
  assert.equal(await p.evaluate(() => document.activeElement.id), "key");
  await snap("key-wrong");
  await q("key-text").press("End");
  await q("key-text").pressSequentially("!");
  assert.equal(await p.locator(".sg-err").count(), 0, "the error goes away while typing");
  await q("key-text").fill(mine.toString().slice(0, -4));
  await tap("key-submit");
  await see("The key is incomplete or changed.");
  await q("key-text").fill("  " + mine.toString() + " ");
  await tap("key-submit");
  await opened();
  done.push("key as text");
  // 7. The key as a file: something else, the right one
  await fresh([]);
  await q("key-input").setInputFiles(junk);
  await see("This isn't a Zqash account key.");
  await snap("file-wrong");
  await p.getByRole("button", { name: "Remove the file" }).click();
  await q("key-text").waitFor();
  await q("key-input").setInputFiles(plain);
  await opened();
  await snap("opened");
  done.push("key as a file");
  // 8. The file with a password
  await fresh([]);
  await q("key-input").setInputFiles(locked);
  await see("This file has a password. Enter it below.");
  assert.deepEqual(await p.evaluate(() => [document.activeElement.id, document.querySelector(".sg-cat").classList.contains("shut")]), ["pw", true]);
  await snap("file-password");
  await q("key-password").fill("nope");
  await q("key-password").press("Enter");
  await see("Wrong password.");
  await snap("file-password-wrong");
  await q("key-password").fill("correct horse");
  await q("key-password").press("Enter");
  await opened();
  done.push("key with a password");
  // 9. A new account: save with a password, check with another key, by text and by the file; a reload in the middle
  await fresh();
  await press("Phantom");
  await row("Phantom").click();
  await tap("create");
  await see("Lose this key, lose the account.");
  await snap("save-1");
  assert.ok(await p.locator(".sg-st li").nth(1).evaluate((e) => e.inert), "the second step waits for the first");
  await p.reload();
  await see("Lose this key, lose the account.");
  // A wallet on the page of a phone means the app of this wallet: no files there (test/save-key.mjs goes through every such browser).
  const pass = phone() ? "" : "a password";
  if (phone()) {
    await tap("copy-account-key");
    writeFileSync(join(dir, size + ".json"), await q("key-shown").inputValue());
    await snap("save-2");
  } else {
    await tap("add-password");
    await q("new-password").fill(pass);
    await snap("save-password");
    const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
    await dl.saveAs(join(dir, size + ".json"));
    await see("Save again");
    await snap("save-2");
  }
  await q("key-input").setInputFiles(foreign);
  await see("This file belongs to another account. Pick the one you just saved.");
  await snap("save-2-wrong");
  if (phone()) await p.getByRole("button", { name: "Remove the file" }).click();
  else await tap("key-paste");
  await q("key-text").fill(mine.toString());
  await tap("key-submit");
  await see("This file belongs to another account.");
  await snap("save-2-paste");
  await q("key-input").setInputFiles(join(dir, size + ".json"));
  if (pass) {
    await see("This file has a password.");
    await q("key-password").fill(pass);
    await tap("key-submit");
  }
  await see("Your private account is ready");
  await snap("ready");
  await tap("ready-next");
  await q("deposit").waitFor({ state: "attached", timeout: 40_000 });
  await snap("inside");
  // the saved file opens it in a clean browser
  await fresh([]);
  await q("key-input").setInputFiles(join(dir, size + ".json"));
  if (pass) (await q("key-password").fill(pass), await tap("key-submit"));
  await opened();
  done.push("new account and its saved key");
  const bad = [...new Set(lines)];
  console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4), size, "ok:", done.join(", "), "| screens", shot, "| console:", bad.join(" | ") || "clean");
}
await br.close();
process.exit(0);
