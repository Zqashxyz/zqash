// Real money after a sign-in through Privy: deposit, fresh wallet, Send it back, withdrawal. The build is local, under its real address, everything else is production.
//   VITE_NETWORK=mainnet node test/privy-money.mjs <chrome> <main wallet key> <account key file that already has the tickets of this wallet> <1440|390> <screenshots> [cut|out]
// cut: after the deposit Privy is blocked and the rest is done in a clean browser with the key file only. out: only withdraw everything, after a run that failed.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Connection, Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { chromium } from "playwright-core";
import { origin } from "./origin.mjs";
import { ui } from "./ui.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, userPath, keyFile, width, shots, cut] = process.argv.slice(2), phone = width === "390", t0 = Date.now(), AMOUNT = process.env.ZQASH_TEST_DEPOSIT ?? "0.12";
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), me = user.publicKey.toBase58(), key = JSON.parse(readFileSync(keyFile, "utf8")).key;
const rpc = new Connection(process.env.ZQASH_TEST_RPC, "confirmed"), balance = async () => (await rpc.getBalance(user.publicKey)) / 1e9, before = await balance();
const site = await origin(), requests = [], lines = [];
const log = (...x) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...x);
const b = await chromium.launch({ executablePath: chrome, args: site.args, proxy: site.options.proxy });
let c, p, shot = 0;
async function open(wallet) {
  c = await b.newContext({ ...site.options, viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  c.on("request", (r) => requests.push({ host: new URL(r.url()).host, all: r.url() + (r.postData() ?? "") + JSON.stringify(r.headers()) }));
  c.on("response", async (r) => r.status() >= 400 && log("answer", r.status(), r.url().slice(0, 120), (await r.text().catch(() => "")).slice(0, 200)));
  c.on("requestfailed", (r) => log("failed", r.url().slice(0, 120), r.failure()?.errorText));
  c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
  if (wallet) await injectWallet(c, user, "Phantom");
  p = await c.newPage();
  await p.goto(site.url);
}
const at = ui(() => p), tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 90_000) => p.getByText(t).locator("visible=true").first().waitFor({ timeout });
const snap = async (n) => { await p.waitForTimeout(300); await p.screenshot({ path: `${shots}/money-${width}-${String(++shot).padStart(2, "0")}-${n}.png` }); };
const failed = async (e) => { await p?.screenshot({ path: `${shots}/money-${width}-failed.png` }).catch(() => {}); console.error(e, "\n", [...new Set(lines)].slice(0, 10).join("\n ")); console.log("return the money: test/rescue.ts", keyFile, me); process.exit(1); };
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const restore = async () => { await p.locator('[data-test="key-input"]').setInputFiles(keyFile); await p.locator('[data-test="go-add"]').waitFor({ state: "attached" }); await p.waitForTimeout(3000); };

log("main wallet", me, before, "SOL");
await open(true);
await restore();
let secret, fresh;
if (cut !== "out") {
await tap("go-add");
await p.getByRole("button", { name: "Connect wallet", exact: true }).locator("visible=true").first().click();
await tap("wallet-Phantom");
await p.locator("#amount").waitFor({ timeout: 40_000 });
assert.ok(await p.evaluate(() => !!localStorage.getItem("privy:token")), "signed in to Privy");
log("the account is open by its key, the wallet is signed in through Privy");
await p.locator("#amount").fill(AMOUNT);
await see("In your wallet");
await snap("add");
await p.locator('[data-test="deposit"]:enabled').click();
await at.balance(AMOUNT + " SOL", 120_000);
await snap("deposited");
log("deposited", AMOUNT);
if (cut === "cut") {
  await c.close();
  site.blocked.add("auth.privy.io");
  await open(false);
  await restore();
  await at.balance(AMOUNT + " SOL", 120_000);
  log("Privy is blocked, a clean browser, only the key file: the balance is there");
}
await at.issue();
await p.waitForFunction(() => document.querySelector("#amount")?.value);
await p.locator("#amount").fill("0.06");
await tap("issue");
await tap("now");
await p.locator('[data-test="reveal"]').waitFor({ timeout: 180_000 });
fresh = new URL(await p.getByRole("link", { name: "Open on Solscan. Try to find yourself." }).getAttribute("href")).pathname.split("/").at(-1);
await tap("use-wallet");
await tap("copy-key");
await see("Private key copied");
secret = await p.evaluate(() => navigator.clipboard.readText());
await snap("wallet");
log("fresh wallet", fresh);
await tap("send-back");
await tap("send-back-confirm");
await at.line("Sent back", 180_000);
await snap("sent-back");
log("sent back");
}
await at.home();
await tap("go-withdraw");
await p.locator('[data-test="to"]').fill(me);
await p.getByRole("button", { name: "Max" }).click();
await tap("timing");
await tap("withdraw");
await p.waitForFunction(() => /^Done$/m.test(document.body.innerText), null, { timeout: 180_000 });
await at.home();
await snap("withdrawn");
for (const h of (await at.history()).slice(0, 4)) console.log("     ", ...h);

const forms = (k) => [base58.encode(k), Buffer.from(k).toString("base64"), Buffer.from(k).toString("base64url"), Buffer.from(k).toString("hex"), [...k].join(",")];
const who = (l) => [...new Set(requests.filter((r) => l.some((x) => r.all.includes(x))).map((r) => r.host))];
if (secret) {
assert.deepEqual(who([key, ...forms(base58.decode(key.slice(3)).slice(0, 32)), secret, ...forms(base58.decode(secret)), ...forms(base58.decode(secret).slice(0, 32))]), [], "keys");
const knew = who(forms(base58.decode(fresh))), main = who(forms(user.publicKey.toBytes()));
assert.ok(!knew.some((h) => /privy|datadog/.test(h)), "Privy knows the fresh wallet");
log("account key and wallet key: nowhere | the fresh address was seen by:", knew.join(", "), "| the main wallet by:", main.join(", "));
}
log("/api:", [...new Set(site.api)].join(", "));
await p.waitForTimeout(4000);
const after = await balance();
log("main wallet", after, "SOL, spent", (before - after).toFixed(9), "| console:", [...new Set(lines)].join(" | ") || "clean");
await b.close();
process.exit(0);
