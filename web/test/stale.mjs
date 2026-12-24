// The proof for a ZEC swap went stale: the relayer rejected it, the tab was closed. What the user sees and whether the money is in place.
// The rejection is put into the relayer answer once, word for word like the real one (the real one: services/scripts/old-root.ts). Everything else is on devnet.
//   node test/stale.mjs <chrome> <user key with 0.01 test ZEC> <screenshot folder> <site address>
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet } from "./wallet.mjs";

const [chrome, userPath, shots, url] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), dir = mkdtempSync(join(tmpdir(), "zqstale-")), t0 = Date.now(), problems = [];
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a);
process.on("uncaughtException", async (e) => (console.error(e), console.log("screen:", await p?.locator("body").innerText().catch(() => "")), console.log("money of the run:", join(dir, "key.json")), process.exit(1)));
const c = await chromium.launchPersistentContext(join(dir, "profile"), { executablePath: chrome, args: ["--no-sandbox"], viewport: { width: 390, height: 844 }, acceptDownloads: true });
c.on("console", (m) => m.type() !== "log" && problems.push(m.text()));
await injectWallet(c, user);
let refuse = true, hold = false, submits = 0;
await c.route("https://relay.zqash.xyz/v1/**", async (r) => {
  if (r.request().url().endsWith("/submit")) {
    submits++;
    if (refuse) {
      refuse = false;
      hold = true;
      return r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify({ state: "rejected", reason: "stale root" }) });
    }
  }
  // While we look at the screen, the new proof waits.
  while (hold) await new Promise((ok) => setTimeout(ok, 200));
  await r.continue().catch(() => {});
});
let p;
const page = async () => { const old = p; p = await c.newPage(); p.on("pageerror", (e) => problems.push(e.message)); await p.goto(url); await old?.close(); };
const tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 60_000) => p.getByText(t).locator("visible=true").nth(0).waitFor({ timeout }), button = (name) => p.getByRole("button", { name, exact: true }).click();
await page();
await tap("connect");
await tap("wallet-Test Wallet");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await dl.saveAs(join(dir, "key.json"));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "key.json"));
await tap("ready-next");
await button("ZEC");
await see("In your wallet");
await p.locator("#amount").fill("0.01");
await tap("deposit");
await see("Balance: 0.01 ZEC");
await tap("next-issue");
await see("Arrives as SOL, at least");
await p.waitForFunction(() => document.querySelector("#amount")?.value); // the site filled in its own amount, typing is possible now
await p.locator("#amount").fill("0.005");
await p.waitForFunction(() => /at least\s*0\.\d+ SOL/.test(document.body.innerText));
await p.getByRole("button", { name: /^Now/ }).click();
await tap("issue");
await see("The proof got too old to use. We're building a new one, your money hasn't moved.");
await p.screenshot({ path: `${shots}/stale-1-text.png`, fullPage: true });
await button("Back to account");
await see("Balance: 0.01 ZEC");
await p.screenshot({ path: `${shots}/stale-2-balance.png`, fullPage: true });
log("rejection: the user sees the reason, the account still has 0.01 ZEC");
await page();
// The unfinished operation opens by itself.
await button("Back to account");
await see("Balance: 0.01 ZEC");
log("tab closed and opened again: 0.01 ZEC is in place");
hold = false;
await p.locator('[data-test="op"]').click();
await p.locator('[data-test="reveal"]').waitFor({ timeout: 180_000 });
assert.ok(submits >= 2, "new proof sent");
await p.screenshot({ path: `${shots}/stale-3-ready.png`, fullPage: true });
log("new proof accepted, wallet:", new URL(await p.getByRole("link", { name: /Try to find yourself/ }).getAttribute("href")).pathname, await p.locator(".reveal .big").innerText());
await tap("use-wallet");
await tap("send-back");
await tap("send-back-confirm");
await see(/^\+0\.0\d+ SOL$/);
await button("Back");
for (const coin of ["ZEC", "SOL"]) {
  await tap("go-withdraw");
  if (coin === "ZEC") await button("ZEC");
  await p.locator('[data-test="to"]').fill(user.publicKey.toBase58());
  await button("Max");
  await p.getByRole("button", { name: /^Now/ }).click();
  await tap("withdraw");
  await see("Done", 180_000);
  log("withdrawn", await p.locator(".big").innerText());
  await button("Back");
}
for (const h of await p.locator('a.item[href*="/tx/"]').evaluateAll((l) => l.map((a) => a.innerText.split("\n")[0] + " " + new URL(a.href).pathname.split("/").at(-1)))) console.log("  ", h);
assert.deepEqual(problems, []);
await c.close();
process.exit(0);
