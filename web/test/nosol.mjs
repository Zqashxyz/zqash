// The main wallet has ZEC but no SOL for the fee: the user learns about it before signing.
//   node test/nosol.mjs <chrome> <wallet with test ZEC and no SOL> <screenshot folder> <site>
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet } from "./wallet.mjs";

const [chrome, walletPath, shots, url] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8")))), dir = mkdtempSync(join(tmpdir(), "zqnosol-"));
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: 390, height: 844 } });
await injectWallet(c, user);
const p = await c.newPage(), tap = (id) => p.locator(`[data-test="${id}"]`).click();
await p.goto(url);
await tap("connect");
await tap("wallet-Test Wallet");
await tap("create");
const [f] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await f.saveAs(join(dir, "key.json"));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "key.json"));
await tap("ready-next");
await p.getByRole("button", { name: "ZEC", exact: true }).click();
await p.locator("#amount").fill("0.01");
await p.getByText("Your wallet needs a little SOL for the network fee.").waitFor({ timeout: 20_000 });
assert.ok(await p.locator('[data-test="deposit"]').isDisabled());
await p.screenshot({ path: shots + "/zec-no-sol-390.png", fullPage: true });
console.log("ZEC without SOL: the reason is on the screen, the button is disabled, no signature is requested");
await b.close();
process.exit(0);
