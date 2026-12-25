// Presses every visible link and button of the landing page and of an open account, one by one, and looks whether anything happened.
// Money is not moved: the account comes from a key file and must be empty.
//   node test/clicks.mjs <chrome> <key file of an empty account with history> <landing> <app> [sizes]
// ZQASH_TEST_ONLY: a regular expression, only the views with such names, for example "landing$".
// ZQASH_TEST_TABS: how many tabs work at once, 2 by default (six tabs in three parallel runs took more than 4 GB).
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { injectWallet } from "./wallet.mjs";

const [chrome, keyFile, landing, app, sizes = "1440x900,1904x1272,390x844"] = process.argv.slice(2);
readFileSync(keyFile);
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), outside = new Map(), dead = [], problems = [], covered = [], TABS = Number(process.env.ZQASH_TEST_TABS ?? 2);
let pressed = 0;
const SEL = 'a[href]:visible, button:visible, summary:visible, [role="button"]:visible, label:has(input[type=file]):visible';
const label = (e) => e.evaluate((x) => (x.getAttribute("aria-label") || x.textContent || x.outerHTML.slice(0, 60)).trim().replace(/\s+/g, " ").slice(0, 60) + (x.href ? " <" + x.getAttribute("href").slice(0, 70) + ">" : ""));
/** What a plain click cannot reach: the keyboard-only link, and the strip of terminals that never stands still. */
async function press(p, e, what, name) {
  const phone = name.startsWith("390");
  if (what.startsWith("Skip to content")) { await e.focus(); return p.keyboard.press("Enter"); }
  try { return await e.click({ timeout: 4000 }); } catch (x) {
    await e.evaluate((x) => x.scrollIntoView({ block: "center", behavior: "instant" }));
    // One lap of the strip takes 120 s.
    for (let i = 0; i < (name.endsWith(" landing") || name.endsWith("landing menu") ? 320 : 20); i++, await p.waitForTimeout(400)) {
      const at = await e.evaluate((x) => { const r = x.getBoundingClientRect(), X = r.x + r.width / 2, Y = r.y + r.height / 2; return X > 5 && X < innerWidth - 5 && Y > 0 && Y < innerHeight && x.contains(document.elementFromPoint(X, Y)) ? [X, Y] : null; });
      if (at) return phone ? p.touchscreen.tap(...at) : p.mouse.click(...at);
    }
    throw x;
  }
}
/** open: brings a fresh page to the view we examine. */
async function view(c, name, open) {
  if (process.env.ZQASH_TEST_ONLY && !new RegExp(process.env.ZQASH_TEST_ONLY).test(name)) return;
  const first = await open(), n = await first.locator(SEL).count();
  await first.close();
  let i = 0;
  const worker = async () => {
    for (let k; (k = i++) < n; ) {
      const p = await open(), e = p.locator(SEL).nth(k);
      let what = "?";
      try {
        if (!(await e.count())) { await p.close(); continue; }
        what = await label(e);
        const off = await e.evaluate((x) => x.disabled || !!x.closest("[inert]"));
        if (off) { await p.close(); continue; }
        await p.evaluate(() => {
          globalThis.__moved = 0;
          new MutationObserver((l) => (globalThis.__moved += l.length)).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
          const w = navigator.clipboard.writeText.bind(navigator.clipboard);
          navigator.clipboard.writeText = (t) => ((globalThis.__copied = t), w(t).catch(() => {}));
          addEventListener("click", (x) => (x.target.closest?.("input[type=file],label") ? (globalThis.__file = 1) : 0), true);
        });
        const url = p.url(), { blank, chosen } = await e.evaluate((x) => ({ blank: x.target === "_blank", chosen: x.getAttribute("aria-pressed") === "true" || x.hasAttribute("aria-current") }));
        const popup = p.waitForEvent("popup", { timeout: blank ? 45_000 : 1500 }).catch(() => null), download = p.waitForEvent("download", { timeout: 1500 }).catch(() => null);
        await e.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        const y0 = await p.evaluate(() => scrollY);
        await press(p, e, what, name);
        pressed++;
        const pop = await popup, dl = await download;
        if (pop) {
          const to = await e.evaluate((x) => x.href).catch(() => pop.url());
          outside.set(to, [...(outside.get(to) ?? []), name]);
          await pop.close();
        } else {
          const r = await p.evaluate(() => ({ moved: globalThis.__moved, copied: globalThis.__copied, file: globalThis.__file, y: scrollY })).catch(() => ({ moved: 1 }));
          if (p.url() === url && !dl && !r.moved && !r.copied && !r.file && Math.abs(r.y - y0) < 2) (chosen ? covered : dead).push(`${name}: ${what}${chosen ? ": already chosen" : ""}`);
          // A page of ours or somebody else's opened here: does it answer.
          if (p.url() !== url && new URL(p.url()).origin !== "null") outside.set(p.url(), [...(outside.get(p.url()) ?? []), name]);
        }
      } catch (x) {
        // Under an open menu the page is out of reach on purpose.
        (/ menu$/.test(name) && /Timeout/.test(x.message) ? covered : dead).push(`${name}: ${what}: ${x.message.split("\n")[0]}`);
      }
      await p.close();
    }
  };
  await Promise.all(Array.from({ length: TABS }, worker));
  console.log(name, "elements", n, "| in total: pressed", pressed, "dead", dead.length, "console", problems.length);
}
for (const size of sizes.split(",")) {
  const [width, height] = size.split("x").map(Number), phone = width < 820;
  const c = await b.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  c.on("console", (m) => { const u = m.location()?.url ?? ""; if (m.type() !== "log" && (!u || u.startsWith(landing) || u.startsWith(app))) problems.push(`${size} ${m.text()}`); });
  const go = (u, after) => async () => { const p = await c.newPage(); await p.goto(u); await p.waitForTimeout(500); await after?.(p); return p; };
  const burger = async (p) => { await p.locator(".burger").click(); await p.waitForTimeout(400); };
  await view(c, size + " landing", go(landing + "/"));
  if (phone) await view(c, size + " landing menu", go(landing + "/", burger));
  await view(c, size + " how it works", go(landing + "/how-it-works"));
  await injectWallet(c, Keypair.generate());
  await view(c, size + " app welcome", go(app + "/"));
  await view(c, size + " app connect", go(app + "/", async (p) => {
    // Another page of this context may have connected the wallet meanwhile, the site remembers it.
    for (let i = 0; i < 5 && !(await p.locator('[data-test="more-wallets"]').count()); i++) { await p.evaluate(() => localStorage.clear()); await p.reload(); await p.waitForTimeout(500); }
    await p.locator('[data-test="more-wallets"]').click();
    await p.waitForTimeout(300);
  }));
  await view(c, size + " app wrong key", go(app + "/", async (p) => { await p.locator('[data-test="key-text"]').fill("hello"); await p.locator('[data-test="key-submit"]').click(); await p.waitForTimeout(500); }));
  // An open account: the storage of this context keeps it for all the pages below.
  const s = await b.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  s.on("console", (m) => m.type() !== "log" && (m.location()?.url ?? app).startsWith(app) && problems.push(`${size} ${m.text()}`));
  await injectWallet(s, Keypair.generate());
  const q = await s.newPage();
  await q.goto(app);
  await q.locator('[data-test="key-input"]').setInputFiles(keyFile);
  await q.locator('#left a.row[href*="/tx/"]').first().waitFor({ state: "attached", timeout: 60_000 });
  const inside = (f) => async () => { const p = await s.newPage(); await p.goto(app); await p.locator('[data-test="balance"]').waitFor({ state: "attached" }); await p.waitForFunction(() => document.querySelector('#left a.row[href*="/tx/"]')); await p.waitForTimeout(500); await f?.(p); await p.waitForTimeout(400); return p; };
  const nav = (n) => (p) => p.getByRole("navigation", { name: "Main" }).getByRole("button", { name: n, exact: true }).click();
  const back = async (p) => phone && (await p.locator("#right .back").count()) && p.locator("#right .back").first().click();
  await view(c, size + " how it works from the app", go(app + "/how-it-works"));
  await view(s, size + " home", inside());
  await view(s, size + " menu", inside((p) => p.getByRole("button", phone ? { name: "Menu" } : { name: "In progress, 0" }).click()));
  await view(s, size + " wallets", inside(nav("Wallets")));
  await view(s, size + " wallet", inside(async (p) => { await nav("Wallets")(p); await p.locator('[data-test="wallet-item"]').first().click(); }));
  await view(s, size + " history", inside(nav("History")));
  await view(s, size + " account key", inside(nav("Account key")));
  await view(s, size + " sign out question", inside(async (p) => {
    await nav("Account key")(p);
    await p.locator('[data-test="forget"]').click();
    // The confirmation really signs out and would end the pass: it is pressed in site.mjs and zec.mjs.
    await p.locator('[data-test="forget-yes"]').evaluate((e) => e.remove());
  }));
  await view(s, size + " add funds", inside((p) => p.locator('[data-test="go-add"]').click()));
  await view(s, size + " withdraw", inside((p) => p.locator('[data-test="go-withdraw"]').click()));
  await view(s, size + " fresh wallet", inside((p) => p.locator('[data-test="go-issue"]').click()));
  await s.close();
  await c.close();
}
console.log("pressed:", pressed);
console.log("nothing happened:", dead.length, "\n  " + dead.join("\n  "));
console.log("covered by the menu or already chosen:", covered.length, "\n  " + covered.join("\n  "));
console.log("addresses:");
for (const [u, from] of outside) {
  if (!u) continue;
  const r = await fetch(u, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/150 Safari/537.36" } }).catch((e) => ({ status: e.message }));
  console.log(" ", r.status, u.slice(0, 110), `x${from.length}`);
}
console.log("console:", problems.length, [...new Set(problems)].slice(0, 10));
await b.close();
process.exit(dead.length || problems.length ? 1 : 0);
