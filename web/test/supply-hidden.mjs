// The live site as everybody sees it, nothing is replaced: the old pages work and Dark Supply is nowhere. Spends nothing.
//   node test/supply-hidden.mjs <chrome> <wallet key> <account key file> <screenshots>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet, signIn } from "./wallet.mjs";
const [chrome, wallet, keyFile, shots] = process.argv.slice(2), b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), lines = [];
mkdirSync(shots, { recursive: true });
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const c = await b.newContext({ viewport: { width, height }, isMobile: width < 820, hasTouch: width < 820, timezoneId: "UTC" });
  await injectWallet(c, Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(wallet, "utf8")))), "Phantom");
  c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(width + " " + m.text()));
  c.on("weberror", (e) => lines.push(width + " pageerror " + e.error().message));
  c.on("response", (r) => r.status() >= 400 && lines.push(`${width} ${r.status()} ${r.url()}`));
  const p = await c.newPage(), at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first();
  p.setDefaultTimeout(60_000);
  await p.goto("https://app.zqash.xyz/");
  await p.getByText("Create your account").first().waitFor();
  await signIn(p);
  await at("create").waitFor();
  await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
  await at("balance").waitFor();
  await p.waitForTimeout(8000);
  const look = async (name) => { await p.waitForTimeout(2500); const t = await p.locator("body").innerText(); assert.ok(!/Dark Supply|Hide \$?ZQASH/.test(t), name + ": the update is visible"); assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0); await p.screenshot({ path: `${shots}/${width}-${name}.png` }); console.log(width, name, t.length, "letters, ok"); };
  await look("home");
  for (const name of ["Wallets", "History", "Drops"]) { await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name, exact: true }).click(); await look(name.toLowerCase()); }
  await p.goto("https://app.zqash.xyz/");
  await at("balance").waitFor();
  if (width < 820) await p.getByRole("button", { name: "Menu" }).click();
  await at("tier").click();
  await look("tiers");
  assert.equal(await p.locator('[data-test="supply"]').count(), 0);
  await c.close();
}
console.log("console and answers 4xx/5xx:", lines.length, [...new Set(lines)].join("\n"));
await b.close();
