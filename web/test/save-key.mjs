// The account key is saved in every kind of browser: a usual one, one that opens the file instead of saving it, the browsers inside wallet apps. No money is moved.
//   VITE_NETWORK=mainnet node test/save-key.mjs <chrome> <screenshots> [sizes] [live]
// Without "live" the build in dist is opened. ZQASH_TEST_ENGINE: chromium (default), firefox or webkit. ZQASH_TEST_BEFORE=1: only show what happens, do not check.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import * as playwright from "playwright-core";
import { origin } from "./origin.mjs";
import { injectWallet } from "./wallet.mjs";

const [chrome, shots, sizes = "1440x900,390x844", live] = process.argv.slice(2), ENGINE = process.env.ZQASH_TEST_ENGINE ?? "chromium", CR = ENGINE === "chromium", BEFORE = !!process.env.ZQASH_TEST_BEFORE;
mkdirSync(shots, { recursive: true });
const site = await origin("app.zqash.xyz", live && "https://app.zqash.xyz");
// Without Privy the wallet connects directly: nothing is asked from anybody.
site.blocked.add("auth.privy.io");
const br = await playwright[ENGINE].launch({ ...(CR && { executablePath: chrome, args: site.args }), proxy: site.options.proxy });
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)", DROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36";
/** Every kind of browser. `opens`: the mark "download" is not supported, the link is followed in the same tab. */
const KINDS = {
  usual: {},
  opens: { opens: true },
  "opens-dark": { opens: true, dark: true },
  "phantom-ios": { ua: IOS + " Mobile/15E148 Phantom/ios/25.40.0.30000", opens: true, dark: true, share: "ok" },
  "phantom-ios-no-share": { ua: IOS + " Mobile/15E148 Phantom/ios/25.40.0.30000", opens: true, dark: true, share: "none" },
  "phantom-ios-refused": { ua: IOS + " Mobile/15E148 Phantom/ios/25.40.0.30000", opens: true, share: "refused" },
  "solflare-ios": { ua: IOS + " Mobile/15E148", wallet: "Solflare", opens: true, dark: true, share: "ok" },
  // The app says it is Safari: the wallet on the page gives it away.
  "backpack-ios": { ua: IOS + " Version/18.0 Mobile/15E148 Safari/604.1", wallet: "Backpack", opens: true, dark: true, share: "none" },
  "ipad": { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", touch: true, opens: true, share: "ok" },
  "phantom-ios-share-breaks": { ua: IOS + " Mobile/15E148 Phantom/ios/25.40.0.30000", opens: true, share: "breaks" },
  "phantom-android": { ua: DROID + " Phantom/android/25.40.0.30000", drops: true, dark: true, share: "none", clipboard: "closed" },
};
let c, p, lines, name, size, went;
const q = (id) => p.locator(`[data-test="${id}"]`), tap = (id) => q(id).click(), see = (t, timeout = 20_000) => p.getByText(t).locator("visible=true").first().waitFor({ timeout });
const snap = async (n) => { await p.waitForTimeout(500); await p.screenshot({ path: `${shots}/${CR ? "" : ENGINE + "-"}${size}-${name}-${n}.png` }).catch((e) => console.log("no picture:", e.message.split("\n")[0])); };
async function open(k) {
  const [width, height] = size.split("x").map(Number), phone = width < 820;
  c = await br.newContext({ ignoreHTTPSErrors: true, viewport: { width, height }, hasTouch: phone, ...(ENGINE !== "firefox" && { isMobile: phone }), acceptDownloads: true, colorScheme: k.dark ? "dark" : "light", ...(k.ua && { userAgent: k.ua }) });
  lines = [];
  c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
  c.on("weberror", (e) => lines.push("pageerror: " + e.error().message));
  await injectWallet(c, Keypair.generate(), [k.wallet ?? "Phantom"]);
  await c.addInitScript((k) => {
    globalThis.__copied = [];
    globalThis.__shared = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (s) => { if (k.clipboard === "closed") throw new Error("closed"); __copied.push(s); } } });
    if (k.opens) Object.defineProperty(HTMLAnchorElement.prototype, "download", { set() {}, get: () => "" });
    if (k.drops) { const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (!this.href.startsWith("blob:")) click.call(this); }; }
    const has = !!k.share && k.share !== "none";
    if (k.touch) Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
    if (k.share) {
      Object.defineProperty(navigator, "canShare", { value: has ? (d) => !!d.files?.length : undefined });
      Object.defineProperty(navigator, "share", { value: has ? async (d) => { if (!navigator.userActivation?.isActive && navigator.userActivation) throw new DOMException("late", "NotAllowedError"); if (k.share === "breaks") throw new DOMException("no", "NotAllowedError"); if (k.share === "refused" && !globalThis.__agree) throw new DOMException("closed", "AbortError"); __shared.push([d.files[0].name, await d.files[0].text()]); } : undefined });
    }
  }, k);
  p = await c.newPage();
  went = [];
  p.on("framenavigated", (f) => went.push((f === p.mainFrame() ? "page " : "frame ") + f.url().split("/").slice(0, 3).join("/")));
  await p.goto("https://app.zqash.xyz");
  await see("Create your account");
  await tap("wallet-" + (k.wallet ?? "Phantom"));
  await tap("create");
  await see("Lose this key, lose the account.");
}
process.on("unhandledRejection", async (e) => { await p?.screenshot({ path: `${shots}/${size}-${name}-failed.png` }).catch(() => {}); console.error(name, size, e, lines); process.exit(1); });

/** What a person sees after the press: where the page is, what is on it, what a reload gives. */
async function look(k) {
  await snap("1-key");
  const file = p.waitForEvent("download", { timeout: 5000 }).then((d) => d.suggestedFilename(), () => "no file");
  await tap("save-key");
  const got = await file;
  await snap("2-after");
  const at = await p.evaluate(() => ({ url: location.protocol, html: getComputedStyle(document.documentElement).backgroundColor, text: document.body?.innerText.replace(/"[^"]{20,}"/g, '"***"').slice(0, 90) })).catch((e) => ({ dead: e.message.split("\n")[0] }));
  console.log(`${ENGINE} ${size} ${name}: ${got}, page ${JSON.stringify(at)}, went ${went.join(", ")}`);
  if (at.url === "https:") return;
  await p.reload().catch((e) => console.log("   reload:", e.message.split("\n")[0]));
  await snap("3-reload");
  console.log("   reload:", p.url().slice(0, 30));
  await p.goto("https://app.zqash.xyz");
  await see("Save your account key");
  await snap("4-opened-again");
  console.log("   opened again: the same screen, Save key file is there:", await q("save-key").isVisible());
}
/** The whole way: the page stays, a press alone opens nothing, the saved copy opens the account, the same on the Account key page. */
async function check(k) {
  const home = async () => assert.equal(await p.evaluate(() => location.href), "https://app.zqash.xyz/", "the page stays"), locked = () => p.locator(".sg-st li").nth(1).evaluate((e) => e.inert);
  assert.equal(await locked(), true);
  await snap("1-key");
  const share = k.share && k.share !== "none", app = !!k.ua, copyOnly = app && !share;
  let copy;
  if (!app) {
    const file = p.waitForEvent("download", { timeout: 4000 }).catch(() => null);
    await tap("save-key");
    const d = await file;
    await home();
    assert.equal(!!d, !k.opens);
    assert.equal(await p.locator(".sg-st .ok").count(), 0, "a press is not a saved key");
    if (d) copy = { file: await d.path() };
    // Nothing was saved: the key can still be copied.
    else (await tap("copy-account-key"), await see("Key copied."), copy = { text: await p.evaluate(() => __copied.at(-1)) });
  } else if (share) {
    await see("Tap the button, then choose Save to Files.");
    await tap("save-key");
    if (k.share === "refused") {
      await p.waitForTimeout(500);
      assert.equal(await locked(), true, "the share sheet was closed: nothing is saved");
      assert.equal(await p.locator(".sg-err").count(), 0);
      await p.evaluate(() => (globalThis.__agree = true));
      await tap("save-key");
    }
    if (k.share === "breaks") {
      await see("Anyone who has it can spend your whole balance.");
      copy = { text: await q("key-shown").inputValue() };
    } else {
      await see("Save again");
      const [n, text] = await p.evaluate(() => __shared.at(-1));
      assert.equal(n, "zqash-account-key.json");
      copy = { json: text };
    }
  } else {
    assert.equal(await q("save-key").count(), 0);
    await tap("copy-account-key");
    await see(k.clipboard === "closed" ? "Select the key and copy it." : "Key copied.");
    copy = { text: await q("key-shown").inputValue() };
    if (k.clipboard !== "closed") assert.equal(await p.evaluate(() => __copied.at(-1)), copy.text);
  }
  await home();
  await snap("2-after");
  // A tab closed here: the account is the same, the key still has to be saved.
  await p.reload();
  await see("Save your account key");
  assert.equal(await locked(), true, "after a reload the key is not saved yet");
  assert.equal(await q("go-add").count(), 0, "no way to add funds");
  if (copyOnly || k.share === "breaks" || copy.text) await tap(k.share === "breaks" ? "save-key" : "copy-account-key"); else { if (k.share === "refused") await p.evaluate(() => (globalThis.__agree = true)); await tap("save-key"); }
  if (copy.text) {
    await q("key-text").fill(copy.text);
    await tap("key-submit");
  } else await q("key-input").setInputFiles(copy.file ? copy.file : { name: "zqash-account-key.json", mimeType: "application/json", buffer: Buffer.from(copy.json) });
  await see("Your private account is ready");
  await tap("ready-next");
  await p.waitForFunction(() => !document.body.classList.contains("start"));
  await p.evaluate(() => dispatchEvent(new PopStateEvent("popstate", { state: { page: "key" } })));
  await q("save-again").waitFor();
  if (k.share === "refused") await p.evaluate(() => (globalThis.__agree = true));
  const again = p.waitForEvent("download", { timeout: 3000 }).then(() => true, () => false);
  await tap("save-again");
  assert.equal(await again, !app && !k.opens);
  await home();
  if (copyOnly || k.share === "breaks") assert.equal(await q("key-shown").inputValue(), copy.text);
  else await see("Check that the file is there");
  await q("save-again").scrollIntoViewIfNeeded();
  await snap("3-key-page");
  const bad = [...new Set(lines)].filter((x) => !/auth\.privy\.io|Privy is not available|Failed to load resource|Cross-Origin|frame-src|Content.Security.Policy|Refused to load|not Mobile|user-scalable/i.test(x));
  if (name === "usual" || name === "phantom-ios") {
    await p.evaluate(() => dispatchEvent(new PopStateEvent("popstate", { state: { page: "home", get panel() { throw new Error("test"); } } })));
    await see("This page stopped working");
    await snap("4-broken");
    await tap("reload");
    await q("go-add").waitFor({ state: "attached" });
  }
  assert.deepEqual(hosts().filter((h) => !/zqash\.xyz|publicnode|pocket|privy/.test(h)), [], "no other addresses");
  console.log(`${ENGINE} ${size} ${name}: ok, by ${copy.text ? "copying" : copy.json ? "the share sheet" : "a download"} | ${bad.join(" | ") || "console clean"}`);
}
/** Chrome talks to its own services by itself. */
const hosts = () => [...site.hosts.keys()].filter((h) => !/(google|googleapis|gstatic|gvt1|mozilla|firefox)\.(com|net|org)$/.test(h));
for (size of sizes.split(",")) for (name of (process.env.ZQASH_TEST_KINDS ?? Object.keys(KINDS).join(",")).split(",")) {
  const k = KINDS[name];
  await open(k);
  await (BEFORE ? look : check)(k);
  await c.close();
}
await br.close();
process.exit(0);
