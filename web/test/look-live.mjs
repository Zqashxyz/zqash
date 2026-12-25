// The live site under a test account, only looking: sums of returns agree, hidden bags, orders and drops are there, the console is empty. Moves no money.
//   node test/look-live.mjs <chrome> <wallet key> <account key> <1440|390> <screenshots>
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet, signIn } from "./wallet.mjs";

const [chrome, userPath, keyFile, width, shots, url = "https://app.zqash.xyz"] = process.argv.slice(2), phone = width === "390", lines = [];
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8"))));
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: Number(width), height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, timezoneId: "UTC" });
c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
await injectWallet(c, user, ["Phantom", "Solflare", "Backpack"]);
const p = await c.newPage();
p.setDefaultTimeout(90_000);
const text = async (s) => (await p.locator(s).allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim());
const snap = async (n) => { await p.waitForTimeout(800); await p.screenshot({ path: `${shots}/live-${width}-${n}.png`, fullPage: phone }); console.log(n, "wider by", await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)); };
try {
  await p.goto(url);
  await p.getByText("Create your account").locator("visible=true").first().waitFor();
  await signIn(p);
  await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
  await p.locator('[data-test="week"]').waitFor();
  await p.waitForTimeout(25_000);
  for (const s of ['[data-test="balance"]', '[data-test="balance-2"]', '[data-test="came-back"]', '[data-test="week"]', ".wk p.d", ".bar em", ".gone0 .r b", '[data-test="bag"]', '[data-test="set-price"]', '[data-test="order"]']) console.log(s, JSON.stringify((await text(s)).slice(0, 6)));
  console.log("returns in History", JSON.stringify((await text(".hist .row")).filter((x) => /Sent back/.test(x)).slice(0, 6)));
  await snap("home");
  await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Drops", exact: true }).click();
  await p.locator("#h-dr").waitFor();
  await p.waitForTimeout(4000);
  console.log("drops", JSON.stringify(await text(".dr .rw")), JSON.stringify((await text(".dr-tx .row")).slice(0, 4)));
  await snap("drops");
} catch (e) {
  await p.screenshot({ path: `${shots}/live-${width}-failed.png` });
  console.log("FAILED", e.message);
}
console.log("console:", lines.length, [...new Set(lines)].slice(0, 8).join("\n "));
await b.close();
process.exit(0);
