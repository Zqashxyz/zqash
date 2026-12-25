// The Now button and a tab closed right after the click. Needs local services (node, indexer, relayer, tiers) and a build that looks at them.
//   node test/now.mjs <chrome> <key with local SOL> <390|1440> <screenshot folder> <site address> <relay port of the build> [case]
// Cases: slow (the relayer answers slowly, the tab closes at once), lost (the request never left the device), stay (the tab stays open).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { front } from "./front.mjs";
import { NET, browserArgs, injectWallet } from "./wallet.mjs";
import { ui } from "./ui.mjs";

const [chrome, bank, width, shots, url, port, only] = process.argv.slice(2), phone = width === "390", RELAY = process.env.ZQASH_TEST_RELAY_URL ?? "http://127.0.0.1:8710";
mkdirSync(shots, { recursive: true });
const rpc = new Connection(NET.rpc, "confirmed"), rich = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(bank, "utf8")))), user = Keypair.generate();
await sendAndConfirmTransaction(rpc, new Transaction().add(SystemProgram.transfer({ fromPubkey: rich.publicKey, toPubkey: user.publicKey, lamports: 3 * LAMPORTS_PER_SOL })), [rich]);
const net = await front({ port: Number(port), relay: RELAY, ...(process.env.ZQASH_TEST_FEED_URL && { feed: process.env.ZQASH_TEST_FEED_URL }) }), t0 = Date.now(), problems = [];
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "zqnow-")), { executablePath: chrome, args: browserArgs, viewport: { width: Number(width), height: phone ? 844 : 900 }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone });
process.on("uncaughtException", (e) => (console.error("FAILED", e.message), process.exit(1)));
await injectWallet(c, user);
let p, n = 0;
const open = async () => {
  p = await c.newPage();
  p.on("pageerror", (e) => problems.push(e.message));
  await p.goto(url);
};
const tap = (id) => p.locator(`[data-test="${id}"]`).click(), see = (t, timeout = 60_000) => p.getByText(t).locator("visible=true").nth(0).waitFor({ timeout });
const at = ui(() => p);
const snap = async (name) => {
  assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, name + ": overflows");
  await p.screenshot({ path: `${shots}/${width}-now-${++n}-${name}.png`, fullPage: !(await p.locator("body.sheet").count()) });
};
const state = async (nf1) => (await (await fetch(RELAY + "/v1/status", { method: "POST", body: JSON.stringify({ nf1 }) })).json()).state;
const nf1s = () => [...new Set(net.log.filter((x) => x.path === "/v1/status" && x.body).map((x) => JSON.parse(x.body).nf1))];
const wallets = [];

await open();
await tap("more-wallets");
await tap("wallet-Test Wallet");
await tap("create");
const [dl] = await Promise.all([p.waitForEvent("download"), tap("save-key")]);
await p.locator('[data-test="key-input"]').setInputFiles(await dl.path());
await tap("ready-next");
await p.locator("#amount").fill("2");
await see("In your wallet");
await tap("deposit");
await at.balance("2 SOL");
log("deposited");

/** A delayed issue that the relayer already holds. */
async function scheduled() {
  const had = new Set(nf1s());
  await at.issue();
  await p.waitForFunction(() => document.querySelector("#amount")?.value);
  await p.locator("#amount").fill("0.1");
  await tap("issue");
  await see("Your wallet is on its way");
  const due = Date.now() + 1000 * (await p.locator('[role="timer"]').innerText().then((t) => (t.includes("min") ? 60 * (parseInt(t) - 1) : parseInt(t))));
  while (!nf1s().some((x) => !had.has(x))) await sleep(100);
  const nf1 = nf1s().find((x) => !had.has(x));
  assert.equal(await state(nf1), "queued");
  return { nf1, due };
}
async function landed(due) {
  await p.locator('[data-test="reveal"]').waitFor({ timeout: 90_000 });
  assert.ok(Date.now() < due, "it went out at the scheduled time, not at once");
  const w = new URL(await p.getByRole("link", { name: /Try to find yourself/ }).getAttribute("href")).pathname.split("/").at(-1);
  wallets.push(w);
  log("wallet", w, `${((due - Date.now()) / 1000).toFixed(0)} s or more before the scheduled time`);
  await p.getByRole("button", { name: "Back to account" }).click();
}
const cases = {
  async slow() {
    const { nf1, due } = await scheduled();
    net.slow = 5000;
    // The worst moment: the account is waiting for a slow answer when the user clicks.
    const k = net.log.length;
    while (!net.log.slice(k).some((x) => x.path === "/v1/status" && x.done && !x.answer)) await sleep(20);
    await tap("now");
    await p.close();
    const at = Date.now();
    await sleep(1000);
    log("slow: clicked Now and closed the tab; requests around the click:", net.log.slice(k).map((x) => `${x.path} ${x.bytes ?? "cut"}`).join(", "));
    while (Date.now() - at < 40_000 && (await state(nf1)) !== "sent") await sleep(500);
    const s = await state(nf1);
    log("slow: the tab is closed, the relayer says:", s);
    assert.equal(s, "sent", "the Now choice was lost: the request still waits for the scheduled time");
    net.slow = 0;
    await open();
    await landed(due);
  },
  async lost() {
    const { nf1, due } = await scheduled();
    // The account worker is stuck on a slow answer and the network is gone: only the page knows about the click.
    net.slow = 5000;
    const k = net.log.length;
    while (!net.log.slice(k).some((x) => x.path === "/v1/status" && x.done && !x.answer)) await sleep(20);
    net.down = true;
    await tap("now");
    await p.close();
    net.down = false;
    await sleep(4000);
    assert.equal(await state(nf1), "queued", "nothing reached the relayer");
    log("lost: the click never left the device, the tab is closed");
    net.slow = 3000;
    await open();
    await see("Sending your request…", 15_000);
    await snap("finishing-after-reopen");
    log("lost: opened again, the app is finishing it by itself");
    net.slow = 0;
    await landed(due);
  },
  async stay() {
    const { due } = await scheduled();
    await snap("scheduled");
    net.slow = 4000;
    await tap("now");
    await see("Sending your request…", 1500);
    await snap("sending-request");
    assert.equal(await p.getByText("Sending on Solana…").count(), 0);
    await see("Sending on Solana…", 40_000);
    log("stay: the screen changed only after the relayer confirmed");
    await snap("confirmed");
    net.slow = 0;
    // Two tabs: the second one does not send anything twice.
    const second = await c.newPage();
    await second.goto(url);
    await landed(due);
    await second.close();
  },
};
for (const [name, f] of Object.entries(cases)) if (!only || only === name) await f();
await sleep(3000);
for (const w of wallets) {
  assert.equal((await rpc.getSignaturesForAddress(new PublicKey(w))).length, 1, "one payment per wallet");
  assert.equal(await rpc.getBalance(new PublicKey(w)), 0.1 * LAMPORTS_PER_SOL);
}
assert.equal(new Set(wallets).size, wallets.length);
assert.deepEqual(problems, []);
log("ALL OK, one payment per wallet:", wallets.length, "| requests to the relayer:", JSON.stringify(net.log.reduce((a, x) => ((a[x.path] = (a[x.path] ?? 0) + 1), a), {})));
await c.close();
process.exit(0);
