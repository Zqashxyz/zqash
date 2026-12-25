// ZEC in the interface on mainnet, small money: an order nobody can fill and its refund, then Now for a delayed ZEC request with the tab closed at once,
// return, withdrawal of both coins. The wallet needs 0.0101 ZEC and about 0.01 SOL, a new one for every run.
// ZQASH_TEST_KEY=<account key with 0.00975 ZEC>: skips the refund and goes on from there.
//   VITE_NETWORK=mainnet ZQASH_TEST_RPC=<node> node test/zec-main.mjs <chrome> <user key> <screenshots> <site address> [width]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { NET, browserArgs, injectWallet } from "./wallet.mjs";
import { ui } from "./ui.mjs";

const [chrome, userPath, shots, url, width = "1440"] = process.argv.slice(2), phone = width === "390";
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), me = user.publicKey.toBase58(), rpc = new Connection(NET.rpc, "confirmed");
const dir = mkdtempSync(join(tmpdir(), "zqzecm-")), t0 = Date.now(), problems = [];
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a);
let p, n = 0;
process.on("uncaughtException", async (e) => (console.error(e), await p?.screenshot({ path: `${shots}/zec-${width}-failed.png` }).catch(() => {}), console.log("screen:", await p?.locator("body").innerText().catch(() => "")), console.log("money of the run:", join(dir, "key.json"), me), process.exit(1)));
const c = await chromium.launchPersistentContext(join(dir, "profile"), { executablePath: chrome, args: browserArgs, viewport: { width: Number(width), height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone, acceptDownloads: true });
c.on("console", (m) => m.type() !== "log" && problems.push(m.text()));
await injectWallet(c, user);
// The rate the site sees is a hundred times above the market: the minimum of the order cannot be met, the real filler refuses it.
const RESUME = process.env.ZQASH_TEST_KEY;
let dream = !RESUME;
await c.route("**/feed/rates.json", async (r) => {
  if (!dream) return r.continue();
  const x = await r.fetch(), j = await x.json();
  for (const y of j) y.amountOut.$n = String(BigInt(y.amountOut.$n) * 100n);
  await r.fulfill({ response: x, json: j });
});
const page = async (why) => { const old = p; p = await c.newPage(); p.on("pageerror", (e) => problems.push(e.message)); await p.goto(url); await old?.close(); if (why) log("tab closed and opened again:", why); };
const tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 120_000) => p.getByText(t).locator("visible=true").nth(0).waitFor({ timeout });
const snap = async (name) => (await p.waitForTimeout(300), p.screenshot({ path: `${shots}/zec-${width}-${String(++n).padStart(2, "0")}-${name}.png` }));
const at = ui(() => p);
await page();
if (!RESUME) {
await tap("connect");
await tap("wallet-Test Wallet");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(join(dir, "key.json"));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "key.json"));
await tap("ready-next");
await at.coin("ZEC");
await see("In your wallet");
await p.locator("#amount").fill("0.01");
await snap("add");
await tap("deposit");
await at.balance("0.01 ZEC");
log("0.01 ZEC deposited");
await snap("balance");
await page("deposited");

// 1. The order nobody fills
await at.issue();
await see("Arrives as SOL, at least");
await p.waitForFunction(() => document.querySelector("#amount")?.value);
await p.locator("#amount").fill("0.005");
await p.waitForFunction(() => /at least\s*[\d.]+ SOL/.test(document.body.innerText));
await tap("timing");
await tap("issue");
await see("Swapping ZEC to SOL…", 180_000);
const opened = Date.now();
await snap("order-open");
log("the order is open, its minimum is a hundred times above the market");
await page("the order is open");
await see("Swapping ZEC to SOL…");
await see("Your ZEC is back", 1_500_000);
log(`refund after ${Math.round((Date.now() - opened) / 1000)} s, by the service itself`);
await snap("refunded");
await page("refunded");
await at.balance(/^0\.00975 ZEC$/);
await at.line("Returned to account");
await snap("home-after-refund");
dream = false;
// The page keeps the rates it has loaded.
await page("the market rate again");
} else {
  await tap("have-key");
  await p.locator('[data-test="key-input"]').setInputFiles(RESUME);
  await at.balance(/^0\.00975 ZEC$/);
  await tap("go-add");
  await p.getByRole("button", { name: "Connect wallet", exact: true }).locator("visible=true").first().click();
  await tap("wallet-Test Wallet");
  await p.waitForTimeout(3000);
}

// 2. A delayed request, Now, the tab closes at once
await at.issue();
await p.waitForFunction(() => document.querySelector("#amount")?.value);
await p.locator("#amount").fill("0.005");
await p.waitForFunction(() => /at least\s*0\.0\d+ SOL/.test(document.body.innerText));
await snap("issue");
const sign = p.getByRole("button", { name: "Sign in with Test Wallet" });
await tap("issue");
// An account opened by its key: the site asks to sign in with the main wallet first.
await p.waitForTimeout(3000);
if (await sign.count()) { await sign.click(); await sign.waitFor({ state: "detached" }); await tap("issue"); }
await see("Your wallet is on its way");
await snap("scheduled");
await page("the ZEC request waits for its time");
await see("Your wallet is on its way");
await tap("now");
await page("Now was just pressed");
await p.locator('[data-test="reveal"]').waitFor({ timeout: 180_000 });
await see("Your main wallet: not found");
await snap("reveal");
const fresh = new URL(await p.getByRole("link", { name: /Try to find yourself/ }).getAttribute("href")).pathname.split("/").at(-1), got = await rpc.getBalance(new PublicKey(fresh));
log("wallet from ZEC", fresh, got / 1e9, "SOL");
assert.ok(got > 0);
const seen = new Set();
for (const s of await rpc.getSignaturesForAddress(new PublicKey(fresh))) for (const a of (await rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 1, commitment: "confirmed" })).transaction.message.staticAccountKeys ?? []) seen.add(String(a));
assert.ok(seen.size > 3 && !seen.has(me), "the main wallet is not in the history");
log("transactions on it:", (await rpc.getSignaturesForAddress(new PublicKey(fresh))).length);

// 3. Return and withdrawal, the tab closes right after the click
await tap("use-wallet");
await tap("send-back");
await see("returns to your hidden balance");
await tap("send-back-confirm");
await page("return on the way");
await at.line("Sent back");
await at.home();
await snap("both-coins");
for (const coin of ["ZEC", "SOL"]) {
  await tap("go-withdraw");
  await at.coin(coin);
  await p.locator('[data-test="to"]').fill(me);
  await p.getByRole("button", { name: "Max", exact: true }).click();
  await tap("timing");
  await tap("withdraw");
  await page(coin + " withdrawal was just pressed");
  const ok = await p.waitForFunction(() => /^Done$/m.test(document.body.innerText), null, { timeout: 180_000 }).then(() => true, () => false);
  if (!ok) log("no Done after the withdrawal, the screen:", (await p.locator("#right").innerText()).replace(/\s+/g, " "));
  assert.ok(ok);
  log("withdrawn", await p.locator('[data-test="op-amount"]').innerText());
  await at.home();
}
await snap("history");
for (const h of await at.history()) console.log("  ", ...h);
assert.deepEqual(problems, []);
log("clean console");
await c.close();
process.exit(0);
