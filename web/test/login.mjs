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
import { injectWallet } from "./wallet.mjs";

const [chrome, userPath, shots, sizes = "1280x720,1440x900,1904x1272,2560x1440,820x1180,390x844", live] = process.argv.slice(2), ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", CR = ENGINE === "chromium";
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), me = user.publicKey.toBase58(), t0 = Date.now(), dir = mkdtempSync(join(tmpdir(), "zqlogin-"));
const site = live ? { url: "https://app.zqash.xyz", args: ["--no-sandbox"], options: {} } : await origin(), WALLETS = ["Phantom", "Solflare", "Backpack"];
const br = await playwright[ENGINE].launch({ ...(CR && { executablePath: chrome, args: site.args }), ...(site.options.proxy && { proxy: site.options.proxy }) });
const file = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
const mine = AccountKey.generate(), plain = file("zqash-account-key.json", exportKeyFile(mine)), locked = file("with-password.json", exportKeyFile(mine, "correct horse")), foreign = file("another.json", exportKeyFile(AccountKey.generate())), junk = file("notes.txt", "hello");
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
/** A clean browser: nothing is left from the previous way. */
async function fresh(wallets = WALLETS) {
  await c?.close();
  const [width, height] = size.split("x").map(Number), phone = width < 820;
  c = await br.newContext({ ...site.options, viewport: { width, height }, hasTouch: width <= 820, ...(ENGINE !== "firefox" && { isMobile: phone }), acceptDownloads: true });
  c.on("console", (m) => m.type() !== "log" && lines.push(`${m.type()}: ${m.text()}`));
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
    await tap("wallet-" + name);
    await q("create").waitFor({ timeout: 40_000 });
    await see("Your wallet is connected");
    assert.deepEqual(await p.evaluate(() => [localStorage.getItem("zqash:wallet"), localStorage.getItem("zqash:wallet:address"), !!localStorage.getItem("privy:token")]), [name, me, true]);
    await snap("connected-" + name);
    done.push(name);
  }
  // 2. Disconnect, then a refusal in both windows and a wallet that breaks
  await tap("disconnect");
  await q("wallet-Phantom").waitFor();
  for (const [flag, text] of [["__denyConnect", "You declined it in your wallet. Nothing was sent."], ["__denyMessage", "You declined it in your wallet. Nothing was sent."], ["__broken", "Your wallet didn't answer. Open it and try again."]]) {
    await set(flag, true);
    await tap("wallet-Phantom");
    await see(text);
    assert.equal(await p.locator(".sg-err").count(), 1);
    assert.ok(!/Solana didn't accept/.test(await p.locator("#start").innerText()));
    await snap(flag === "__broken" ? "error" : "declined-" + (flag === "__denyConnect" ? "connect" : "sign"));
    await set(flag, false);
  }
  done.push("declined x2", "error");
  // 3. One wallet waits, another one is pressed: the page does not get stuck
  await set("__holdConnect", true);
  await tap("wallet-Phantom");
  await see("Waiting for your wallet");
  await snap("waiting");
  await set("__holdConnect", false);
  await set("__hold", true);
  await tap("wallet-Solflare");
  await see("Sign the message in your wallet. It moves no money.");
  assert.equal(await p.locator(".sg-b[aria-busy=true]").count(), 1);
  await snap("sign");
  await set("__hold", false);
  await tap("wallet-Backpack");
  await q("create").waitFor({ timeout: 40_000 });
  assert.equal(await p.evaluate(() => localStorage.getItem("zqash:wallet")), "Backpack");
  done.push("another wallet while one waits");
  // 4. More wallets
  await fresh();
  await tap("more-wallets");
  const modal = p.locator("#privy-modal-content");
  await modal.waitFor({ timeout: 30_000 });
  await modal.getByText("Solflare", { exact: true }).first().waitFor();
  await p.waitForTimeout(1200);
  await snap("more-wallets");
  await modal.getByRole("button", { name: /close/i }).first().click();
  await modal.waitFor({ state: "detached" });
  await tap("more-wallets");
  await modal.getByText("Solflare", { exact: true }).first().click();
  await q("create").waitFor({ timeout: 40_000 });
  assert.equal(await p.evaluate(() => localStorage.getItem("zqash:wallet")), "Solflare");
  done.push("More wallets");
  // 5. No wallets in the browser: links, and our own list
  await fresh([]);
  assert.equal(await p.locator("a.sg-b.has").count(), 3);
  await snap("no-wallets");
  await tap("more-wallets");
  await see("Connect your wallet");
  await snap("own-list");
  await p.getByRole("button", { name: "Back" }).click();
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
  await tap("wallet-Phantom");
  await tap("create");
  await see("Lose this key, lose the account.");
  await snap("save-1");
  assert.ok(await p.locator(".sg-st li").nth(1).evaluate((e) => e.inert), "the second step waits for the first");
  await p.reload();
  await see("Lose this key, lose the account.");
  await tap("add-password");
  await q("new-password").fill("a password");
  await snap("save-password");
  const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
  await dl.saveAs(join(dir, size + ".json"));
  await see("Save again");
  await snap("save-2");
  await q("key-input").setInputFiles(foreign);
  await see("This file belongs to another account. Pick the one you just saved.");
  await snap("save-2-wrong");
  await tap("key-paste");
  await q("key-text").fill(mine.toString());
  await tap("key-submit");
  await see("This file belongs to another account.");
  await snap("save-2-paste");
  await q("key-input").setInputFiles(join(dir, size + ".json"));
  await see("This file has a password.");
  await q("key-password").fill("a password");
  await tap("key-submit");
  await see("Your private account is ready");
  await snap("ready");
  await tap("ready-next");
  await q("deposit").waitFor({ state: "attached", timeout: 40_000 });
  await snap("inside");
  // the saved file opens it in a clean browser
  await fresh([]);
  await q("key-input").setInputFiles(join(dir, size + ".json"));
  await q("key-password").fill("a password");
  await tap("key-submit");
  await opened();
  done.push("new account and its saved key");
  const bad = [...new Set(lines)];
  console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(4), size, "ok:", done.join(", "), "| screens", shot, "| console:", bad.join(" | ") || "clean");
}
await br.close();
process.exit(0);
