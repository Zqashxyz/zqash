// Pages, links, console and widths.  node test/landing.mjs <chrome> <screenshot folder> [address]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "../../web/node_modules/playwright-core/index.mjs";
import { serve } from "./server.mjs";
const [chrome, shots, remote] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const srv = remote ? null : await serve(), url = remote ?? `http://127.0.0.1:${srv.address().port}`, own = new URL(url).host;
const b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), APP = "https://app.zqash.xyz/", X = "https://x.com/Zqashxyz", GIT = "https://github.com/Zqashxyz/zqash";
const TERMINALS = ["https://axiom.trade/", "https://gmgn.ai/", "https://trade.padre.gg/", "https://basedbot.app/"];
const files = new Set();
for (const width of [1440, 390]) {
  const phone = width === 390, problems = [], outside = new Set();
  const c = await b.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1 });
  c.on("console", (m) => m.type() !== "log" && problems.push(`${m.type()}: ${m.text()}`));
  c.on("weberror", (e) => problems.push("pageerror: " + e.error().message));
  c.on("response", (r) => { if (new URL(r.url()).host !== own) outside.add(r.url()); else if (r.status() >= 400) problems.push(r.status() + " " + r.url()); });
  const p = await c.newPage();
  for (const path of ["/", "/how-it-works", "/how-it-works.html", "/preview.html"]) {
    await p.goto(url + path);
    await p.waitForTimeout(600);
    const l = await p.evaluate(() => ({ app: [...document.querySelectorAll("[data-app]")].map((a) => a.href), openApp: [...document.querySelectorAll("a")].filter((a) => /^\s*open app\s*$/i.test(a.textContent)).map((a) => a.href), x: [...document.querySelectorAll("[data-x]")].map((a) => a.href), all: [...document.querySelectorAll("[href],[src]")].map((e) => e.href?.baseVal === undefined ? e.href || e.src : "").filter((h) => h?.startsWith("http")), robots: document.querySelector("meta[name=robots]")?.content ?? "", og: document.querySelector('meta[property="og:image"]').content, ids: [...document.querySelectorAll("[id]")].map((e) => e.id) }));
    assert.ok(l.app.length >= 2 && [...l.app, ...l.openApp].every((h) => h === APP), path + " Open app: " + l.openApp);
    assert.ok(l.x.length >= 3 && l.x.every((h) => h === X), path + " X");
    assert.equal(l.all.filter((h) => h === GIT).length, 1, path + " GitHub");
    await p.locator(".foot").screenshot({ path: `${shots}/${width}-footer.png` });
    assert.equal(l.robots, path === "/preview.html" ? "noindex" : ""); assert.equal(l.og, "https://zqash.xyz/assets/og.png");
    for (const h of l.all) { const u = new URL(h); if (u.host === own) files.add(u.pathname + u.search); else assert.ok(h === APP || h === X || h === GIT || h.startsWith("https://pump.fun/coin/") || TERMINALS.includes(h) || h === "https://db-ip.com/", "unknown link " + h); }
    // Scroll through, so that everything appears
    for (let y = 0, h = await p.evaluate(() => document.documentElement.scrollHeight); y < h; y += 500) { await p.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y); await p.waitForTimeout(90); }
    await p.waitForTimeout(700);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path + " overflows at " + width);
    await p.evaluate(() => scrollTo({ top: 0, behavior: "instant" })); await p.waitForTimeout(500);
    if (!path.endsWith("works.html")) await p.screenshot({ path: `${shots}/${width}${path === "/" ? "-home" : path.replace("/", "-").replace(".html", "")}-top.png` });
    if (path === "/how-it-works") await p.screenshot({ path: `${shots}/${width}-how-it-works-full.png`, fullPage: true });
  }
  // Menu links from How it works lead to the sections of the landing page
  for (const id of ["features", "privacy", "quantum", "terminals", "faq"]) {
    await p.goto(url + "/how-it-works");
    if (phone) await p.locator(".burger").click();
    await p.locator(`${phone ? ".mnav" : ".menu"} a[href="index.html#${id}"]`).click();
    await p.waitForURL((u) => u.hash === "#" + id);
    await p.waitForTimeout(2200);
    const top = await p.evaluate((id) => document.getElementById(id).getBoundingClientRect().top, id);
    assert.ok(Math.abs(top) < 200, `${width} #${id}: section is at ${top}`);
    console.log(width, "How it works, menu", id, "| section top", Math.round(top));
  }
  // Every How it works anchor used on the landing page exists
  await p.goto(url + "/");
  const anchors = await p.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="how-it-works.html#"]')].map((a) => a.hash.slice(1)))]);
  await p.goto(url + "/how-it-works");
  for (const a of anchors) assert.ok(await p.locator("#" + a).count(), "no anchor " + a);
  await p.waitForTimeout(5000);
  assert.deepEqual(problems, []); assert.deepEqual([...outside], []);
  console.log(width, "console is clean, no outside requests, anchors:", anchors.join(", "));
  await c.close();
}
files.add("/assets/og.png");
for (const f of files) { const r = await fetch(url + f); assert.equal(r.status, 200, f); }
console.log("200:", files.size, "own addresses:", [...files].join(" "));
await b.close(); srv?.close();
