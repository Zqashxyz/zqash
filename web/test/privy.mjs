// A build with Privy (VITE_LOGIN=privy, folder dist): does the sign-in open and does the account key stay away from it.
// We serve the site from dist under its real address, otherwise Privy refuses by its domain list. No money is moved.
//   node test/privy.mjs <chrome> <user key> <screenshot folder>
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { chromium } from "playwright-core";
import { AccountKey, exportKeyFile } from "../../packages/account/src/keys.ts";
import { serve } from "./server.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, userPath, shots] = process.argv.slice(2), user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), url = "https://app.zqash.xyz";
const srv = await serve(0, "dist", "privy"), key = AccountKey.generate(), path = join(mkdtempSync(join(tmpdir(), "zqprivy-")), "key.json");
writeFileSync(path, exportKeyFile(key));
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), c = await b.newContext({ viewport: { width: 1440, height: 900 } });
const requests = [], frames = [], consoleLines = [];
c.on("request", (r) => requests.push(r.url() + (r.postData() ?? "") + JSON.stringify(r.headers())));
c.on("console", (m) => consoleLines.push(m.text()));
await c.exposeFunction("__frame", (host, s) => void frames.push(host + " " + s));
// In all frames, Privy included: what the page sends to them.
await c.addInitScript(() => addEventListener("message", (e) => { try { void __frame(location.host, JSON.stringify(e.data)); } catch {} }, true));
await injectWallet(c, user, "Phantom");
await c.route(url + "/**", async (r) => {
  const x = await fetch(`http://127.0.0.1:${srv.address().port}` + new URL(r.request().url()).pathname);
  await r.fulfill({ status: x.status, headers: { "content-type": x.headers.get("content-type") ?? "", "content-security-policy": x.headers.get("content-security-policy") ?? "" }, body: Buffer.from(await x.arrayBuffer()) });
});
// Solana sign-in is off in the Privy settings for now: to check the window we replace only this flag in the answer.
let real;
await c.route(/auth\.privy\.io\/api\/v1\/apps\//, async (r) => {
  const x = await r.fetch(), j = await x.json();
  real = j.solana_wallet_auth;
  await r.fulfill({ response: x, json: { ...j, solana_wallet_auth: true } });
});
const p = await c.newPage();
await p.goto(url);
await p.locator('[data-test="have-key"]').click();
await p.locator('[data-test="key-input"]').setInputFiles(path);
await p.locator('[data-test="go-add"]').click();
await p.getByRole("button", { name: "Connect wallet" }).click();
await p.getByText("Phantom", { exact: true }).locator("visible=true").nth(0).waitFor({ timeout: 20_000 }).catch(async () => { await p.screenshot({ path: shots + "/privy-fail.png" }); console.log(consoleLines.join("\n"), await p.locator("body").innerText()); process.exit(1); });
await p.waitForTimeout(500);
await p.screenshot({ path: `${shots}/privy-modal.png` });
await p.getByText("Phantom", { exact: true }).locator("visible=true").nth(0).click();
await p.waitForTimeout(8000);
await p.screenshot({ path: `${shots}/privy-after.png` });
const raw = key.bytes(), forms = [key.toString(), base58.encode(raw), Buffer.from(raw).toString("base64"), Buffer.from(raw).toString("hex"), [...raw].join(",")];
const leak = [...requests, ...frames, ...consoleLines, await p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))].filter((x) => forms.some((f) => x.includes(f)));
assert.equal(leak.length, 0);
console.log("solana_wallet_auth in reality:", real, "| requests:", requests.length, "| of them to Privy:", requests.filter((x) => /^https:\/\/[^/]*privy/.test(x)).length, "| messages to frames:", frames.length, "| account key: nowhere");
console.log("console:", [...new Set(consoleLines)].slice(0, 8).join("\n  "));
await b.close();
srv.close();
process.exit(0);
