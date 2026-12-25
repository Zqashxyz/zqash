// The full user path in the interface, on real devnet, closing the tab at every step.
//   node test/site.mjs <chrome> <user key> <390|1440|1904> <screenshot folder> [site address]
// Without an address it serves dist locally with the same CSP. The wallet in the page is a test one, but the signature and transactions are real.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import * as playwright from "playwright-core";
import { serve } from "./server.mjs";
import { NET, browserArgs, injectWallet } from "./wallet.mjs";
import { ui } from "./ui.mjs";

// ZQASH_TEST_ENGINE: chromium (default), firefox or webkit from playwright, <chrome> is ignored for the last two.
const ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", chromium = playwright[ENGINE], CR = ENGINE === "chromium";
const [chrome, userPath, width, shots, remote] = process.argv.slice(2), phone = width === "390";
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(userPath, "utf8")))), me = user.publicKey.toBase58();
const srv = remote ? null : await serve(), url = remote ?? `http://127.0.0.1:${srv.address().port}`;
const rpc = new Connection(NET.rpc, "confirmed");
const dir = mkdtempSync(join(tmpdir(), "zqsite-")), t0 = Date.now(), txs = {}, problems = [], requests = [], texts = new Set();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5), ...a);
// One more word that must not appear on the screens can be passed from outside: ZQASH_INTERNAL_NAME='word.word'.
const INTERNAL = process.env.ZQASH_INTERNAL_NAME && new RegExp(process.env.ZQASH_INTERNAL_NAME, "i");
const BANNED = /100% anonymous|untraceable|\bmixer\b|official zcash|\bfirst\b|→|\b0 users\b/i;
// How much to deposit: 0.2 SOL by default, at least 0.12.
const AMOUNT = process.env.ZQASH_TEST_DEPOSIT ?? "0.2";
const FORCED = process.env.PRIVY_FORCED === "1";

const DOWN = Number(process.env.ZQASH_TEST_NODE_DOWN ?? 0), SPARE = "solana.api.pocket.network";
let c, p, shot = 0;
async function start(o = {}) {
  c = await chromium.launchPersistentContext(dir, {
    ...(CR && { executablePath: chrome, args: browserArgs }), viewport: { width: Number(width), height: phone ? 844 : width === "1904" ? 1272 : 900 }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, ...(ENGINE !== "firefox" && { isMobile: phone }), acceptDownloads: true, ...o,
    ...(phone && { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" }),
  });
  if (CR) await c.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  // Only Chromium lets a test read the clipboard: elsewhere we listen to what the page writes there.
  else await c.addInitScript(() => { const w = navigator.clipboard?.writeText; if (w) navigator.clipboard.writeText = (t) => ((globalThis.__copied = t), Promise.resolve()); });
  c.on("request", (r) => requests.push({ url: r.url(), body: r.postData() ?? "", headers: JSON.stringify(r.headers()) }));
  c.on("console", (m) => m.type() !== "log" && problems.push(`${m.type()}: ${m.text()} ${m.location()?.url ?? ""}`));
  // ZQASH_TEST_NODE_DOWN=429 (or 403): the main node refuses everything, the whole path goes through the spare one.
  if (DOWN) await c.route(NET.rpc + "/**", (r) => r.fulfill({ status: DOWN, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: DOWN, message: "refused" } }) }));
  await injectWallet(c, user);
  await page();
}
async function page() {
  p = await c.newPage();
  p.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  await p.goto(url);
}
/** Close the tab and open the site again, the storage is the same. */
async function reopen(why) {
  const old = p;
  await page();
  await old.close();
  log("tab closed and opened again:", why);
}
async function snap(name) {
  await p.waitForTimeout(250);
  const t = await p.locator("body").innerText(), wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  texts.add(t);
  assert.ok(!INTERNAL || !INTERNAL.test(t), `extra forbidden word on screen ${name}`);
  // On a wide screen the guide says "Sell your tokens first": an order of steps, not a claim.
  assert.ok(!BANNED.test(t.replaceAll("Sell your tokens first", "")), `forbidden word on screen ${name}: ${t.match(BANNED)?.[0]}`);
  if (/^welcome$/.test(name)) assert.ok(/zcash/i.test(t) && /quantum/i.test(t), `Zcash and Quantum on screen ${name}`);
  assert.ok(wide <= 0, `${name}: overflows by ${wide}px`);
  await p.screenshot({ path: `${shots}/${CR ? "" : ENGINE + "-"}${DOWN ? "spare-" : ""}${width}-${String(++shot).padStart(2, "0")}-${name}.png`, fullPage: !(await p.locator("body.sheet").count()) });
}
const tap = (id) => p.locator(`[data-test="${id}"]`).click();
const see = (text, timeout = 90_000) => p.getByText(text, { exact: false }).locator("visible=true").nth(0).waitFor({ timeout });
/** Public nodes have no reliable subscription: we ask for the status and send again until it lands. */
async function sendAndPoll(t, [k]) {
  const { blockhash } = await rpc.getLatestBlockhash("confirmed");
  t.recentBlockhash = blockhash;
  t.feePayer = k.publicKey;
  t.sign(k);
  const raw = t.serialize(), id = base58.encode(t.signature);
  for (let i = 0; i < 30; i++) {
    if (i % 4 === 0) await rpc.sendRawTransaction(raw, { skipPreflight: i > 0, preflightCommitment: "confirmed" });
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([id])).value[0];
    if (st?.err) throw new Error("trade: " + JSON.stringify(st.err));
    if (st && st.confirmationStatus !== "processed") return id;
  }
  throw new Error("trade was not confirmed " + id);
}
const at = ui(() => p);
const deny = (b) => p.evaluate((b) => void (globalThis.__deny = b), b);

process.on('uncaughtException', async (e) => (await p?.screenshot({ path: `${shots}/${CR ? "" : ENGINE + "-"}${DOWN ? "spare-" : ""}${width}-failed.png` }).catch(() => {}), console.error(e), console.log('money of the run: node test/rescue.ts', join(dir, 'key.json'), me), process.exit(1)));
await start();
log(c.browser()?.version() ?? "", url, width);
// 1. Sign-in and the key
await see("Quantum Zcash for Solana");
await snap("welcome");
if (phone) { await p.getByRole("button", { name: "Menu" }).click(); await see("X (Twitter)"); await snap("menu"); await p.keyboard.press("Escape"); }
await tap("connect");
await see("Test Wallet");
await snap("connect");
await tap("wallet-Test Wallet");
await tap("create");
await see("Lose this key, lose the account.");
await snap("save-key");
await reopen("key created, file not saved");
await see("Lose this key, lose the account.");
assert.equal(await p.locator('[data-test="go-add"]').count(), 0, "no deposit without the file");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
const keyFile = join(dir, "key.json");
await dl.saveAs(keyFile);
const key = JSON.parse(readFileSync(keyFile, "utf8")).key;
assert.ok(key.startsWith("zq1"));
writeFileSync(join(dir, "wrong.json"), JSON.stringify({ format: "zqash-account-key", version: 1, key: key.slice(0, -1) + (key.at(-1) === "a" ? "b" : "a") }));
await p.locator('[data-test="key-input"]').setInputFiles(join(dir, "wrong.json"));
await see("The key is incomplete or changed");
await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
await see("Your private account is ready");
await snap("ready");
// 2. Deposit
await tap("ready-next");
await p.locator("#amount").fill("0.05");
await see("Minimum is 0.1 SOL");
await p.locator("#amount").fill("99999");
// Mainnet has a limit for one deposit, devnet does not.
await p.getByText(/Up to 5 SOL at a time|Your wallet has/).nth(0).waitFor();
if (process.env.ZQASH_TEST_LIMIT) await see("Up to 5 SOL at a time");
await p.locator("#amount").fill("4.5");
await see("Your wallet has");
await p.locator("#amount").fill(AMOUNT);
await see("In your wallet");
await snap("add");
await deny(true);
await tap("deposit");
await see("You declined it");
await snap("declined");
await deny(false);
await reopen("deposit not signed");
await see("Nothing has been sent yet");
// A crash at the worst moment: the wallet signed and sent by itself, the tab closed before the answer.
await p.evaluate(() => void (globalThis.__selfSend = true));
await p.locator('[data-test="continue"]:enabled').click();
await p.waitForFunction(() => globalThis.__sent === true, null, { timeout: 60_000 });
await reopen("the wallet sent the deposit, the site did not learn about it");
await at.balance(AMOUNT + " SOL");
log("the deposit was found by itself");
await snap("balance");
// 4. Issue: default delay, a closed tab, Now
await at.issue();
await see("In a few minutes");
await p.waitForFunction(() => document.querySelector("#amount")?.value);
const picked = await p.locator("#amount").inputValue();
assert.ok(Number(picked) >= 0.05 && picked !== AMOUNT, "suggested amount " + picked);
await snap("issue");
await tap("issue");
await see("Building quantum-safe proof…", 5000).then(() => snap("proof"), () => log("the proof screen flashed by"));
await see("Your wallet is on its way");
await snap("scheduled");
await reopen("the issue waits for its time");
await see("Your wallet is on its way");
await tap("now");
await reopen("issue on the way");
await p.locator('[data-test="reveal"]').waitFor({ timeout: 120_000 });
await see("Your main wallet: not found");
await snap("reveal");
const solscan = await p.getByRole("link", { name: "Open on Solscan. Try to find yourself." }).getAttribute("href");
const fresh = new URL(solscan).pathname.split("/").at(-1);
await reopen("the wallet is ready, the screen is open");
await p.locator('[data-test="reveal"]').waitFor();
// 5. Wallet
await tap("use-wallet");
await see("Copy private key");
await snap("wallet");
await tap("copy-key");
await see("Private key copied");
const secret = await p.evaluate((cr) => (cr ? navigator.clipboard.readText() : globalThis.__copied), CR), k = Keypair.fromSecretKey(base58.decode(secret));
assert.equal(k.publicKey.toBase58(), fresh, "the key opens this very wallet");
// ZQASH_TEST_TRADE=<mint>: a real purchase and sale through Jupiter, mainnet only. =self: a transfer to itself, nothing is given away.
const TRADE = process.env.ZQASH_TEST_TRADE;
if (TRADE && TRADE !== "self") {
  const { trade } = await import("./trade.mjs");
  txs.buy = await trade(rpc, k, "So11111111111111111111111111111111111111112", TRADE, 10_000_000n);
  log("bought on the fresh wallet", txs.buy);
  txs.sell = await trade(rpc, k, TRADE, "So11111111111111111111111111111111111111112");
  log("sold everything", txs.sell);
} else txs.trade = await sendAndPoll(new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }), SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: TRADE ? k.publicKey : Keypair.generate().publicKey, lamports: 0.002 * LAMPORTS_PER_SOL })), [k]);
log("fresh wallet", fresh, "sent a transfer by itself");
await at.home();
await snap("home");
// 6. Return
await p.locator('[data-test="wallet-item"]').click();
await tap("send-back");
await see("returns to your hidden balance");
await snap("send-back");
await tap("send-back-confirm");
await reopen("return on the way");
await at.line("Sent back");
await snap("returned");
await at.home();
// Another device: a clean profile, only the file
const other = await chromium.launch(CR ? { executablePath: chrome, args: browserArgs } : {}), op = await other.newPage();
await op.goto(url);
await op.locator('[data-test="have-key"]').click();
await op.locator('[data-test="key-input"]').setInputFiles(keyFile);
await ui(() => op).line("Sent back");
const [here, there] = await Promise.all([p, op].map((x) => x.locator('[data-test="balance"]').innerText()));
assert.equal(there, here);
log("second device:", there);
await other.close();
// 7. Withdrawal
await tap("go-withdraw");
await p.locator('[data-test="to"]').fill("not an address");
await see("This isn't a Solana address");
await p.locator('[data-test="to"]').fill(me);
await p.getByRole("button", { name: "Max" }).click();
await tap("timing");
await snap("withdraw");
const beforeWithdraw = requests.length;
await tap("withdraw");
await reopen("withdrawal on the way");
await p.waitForFunction(() => /^Done$/m.test(document.body.innerText) || /Withdrawn/.test(document.body.innerText), null, { timeout: 150_000 });
await snap("done");
await at.home();
await see("Withdrawn");
await snap("history");
for (const [i, h] of (await at.history()).entries()) txs[`${i} ${h[0]}`] = h[1];

// Leaks: neither the account key nor the wallet key went anywhere, only the node and the relayer saw the fresh address.
// We search for every value as text, base58, base64 and hex: the relayer receives bytes in base64.
const forms = (b) => [base58.encode(b), Buffer.from(b).toString("base64"), Buffer.from(b).toString("base64url"), Buffer.from(b).toString("hex"), [...b].join(",")];
const keyBytes = base58.decode(key.slice(3)).slice(0, 32), secretBytes = base58.decode(secret);
const hits = (list, f) => list.filter((r) => f.some((x) => (r.url + r.body + r.headers).includes(x)));
const has = (f) => hits(requests, f).map((r) => new URL(r.url).host);
assert.deepEqual([has([key, ...forms(keyBytes)]), has([secret, ...forms(secretBytes), ...forms(secretBytes.slice(0, 32))])], [[], []]);
const relayed = (list) => list.filter((r) => new URL(r.url).host === NET.relay && r.url.endsWith("/v1/submit"));
// Firefox and WebKit do not show requests of workers to the test: there is nothing to search in, the check stays with Chromium.
const visible = relayed(requests).length >= 2;
assert.ok(visible || !CR, "requests to the relayer are in the test log");
if (!visible) log("requests of the workers are not visible in", ENGINE);
const hosts = [...new Set(requests.map((r) => new URL(r.url).host).filter(Boolean))], knew = [...new Set(has(forms(k.publicKey.toBytes())))].sort();
// The spare node of the site is asked only when the main one does not answer.
const allowed = [new URL(url).host, NET.relay, new URL(NET.rpc).host, SPARE];
if (!FORCED) assert.deepEqual(hosts.filter((h) => !allowed.includes(h)), []);
if (visible) assert.deepEqual(knew.filter((h) => DOWN || h !== SPARE), [new URL(NET.rpc).host, NET.relay, ...(DOWN ? [SPARE] : [])].sort());
const mine = forms(user.publicKey.toBytes()), toRelay = (l) => hits(l.filter((r) => r.url.includes(NET.relay)), mine).length;
assert.equal(toRelay(requests.slice(0, beforeWithdraw)), 0, "before the withdrawal the relayer did not see the main wallet");
if (visible) assert.ok(toRelay(requests) > 0, "and as the withdrawal address it did: the search works");
const store = await p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href, history.state]));
assert.ok(![key, secret, fresh, ...forms(keyBytes)].some((s) => store.includes(s)), "page storage");
log("network:", hosts.join(", "), "| the fresh address was seen by:", knew.join(", "), "| page storage:", store.slice(0, 160));
// History of the fresh wallet from the network
const seen = new Set();
for (const s of await rpc.getSignaturesForAddress(k.publicKey)) for (const a of (await rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 1, commitment: "confirmed" })).transaction.message.staticAccountKeys ?? (await rpc.getTransaction(s.signature)).transaction.message.accountKeys) seen.add(String(a));
assert.ok(seen.size > 5 && !seen.has(me), "the main wallet is not in the history of the fresh one");
log("addresses in the history of the fresh wallet:", seen.size, "the main one is not among them");
assert.deepEqual(problems.filter((x) => !DOWN || !x.includes(new URL(NET.rpc).host)), [], "console");
log("clean console, screens:", shot);
console.log(JSON.stringify({ fresh, txs }, null, 1));
await c.close();
srv?.close();
process.exit(0);
