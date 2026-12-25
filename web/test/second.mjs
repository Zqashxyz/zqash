// A second account with the same main wallet: the other one has the tickets. The warning must come before the deposit is signed.
//   node test/second.mjs <chrome> <wallet whose tickets another account already took> <screenshot folder> <site>
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet } from "./wallet.mjs";

const [chrome, walletPath, shots, url] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8")))), rpc = new Connection("https://api.devnet.solana.com", "confirmed");
const dir = mkdtempSync(join(tmpdir(), "zqsecond-")), c = await chromium.launchPersistentContext(dir, { executablePath: chrome, args: ["--no-sandbox"], viewport: { width: 390, height: 844 }, acceptDownloads: true });
const api = [];
c.on("response", async (r) => r.url().includes("/api/v1/") && !r.url().includes("config") && api.push(r.status() + " " + r.url() + " " + (r.status() >= 400 ? await r.text().catch(() => "") : "")));
await injectWallet(c, user);
const p = await c.newPage(), tap = (id) => p.locator(`[data-test="${id}"]`).click();
await p.goto(url);
await tap("more-wallets");
await tap("wallet-Test Wallet");
await tap("create");
const [f] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await f.saveAs(join(dir, "key.json"));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "key.json"));
await tap("ready-next");
await p.locator("#amount").fill("0.1");
const had = await rpc.getBalance(user.publicKey);
await tap("deposit");
const ok = await p.getByText("Another account already took").first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
await p.waitForTimeout(3000);
const now = await rpc.getBalance(user.publicKey);
await p.screenshot({ path: shots + "/second-account-390.png", fullPage: true });
console.log("warning:", ok, "| the money is in place:", now === had, "| key:", join(dir, "key.json"));
console.log(api.join("\n"));
if (!ok) console.log(await p.locator("body").innerText());
await c.close();
assert.ok(ok && now === had);
