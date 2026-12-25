// One sum of a return looks the same everywhere on Home, long sums stay inside their cards, the digits run without a jump.
//   npx vite build --mode states && node test/amounts.mjs <chrome> <screenshot folder> [sizes]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";

const [chrome, shots, sizes = "1280x720,1440x900,1440x1100,1904x1272,2560x1440,900x1000,820x1180,390x844,360x780"] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const srv = await serve(0, "dist-states"), url = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const SUMS = { "home-small": "0.0987", "home-mid": "12.3456", "home-long": "1,234.5678", "home-longest": "" };
let bad = 0;
const say = (t) => (bad++, console.log("  " + t));
for (const size of sizes.split(",")) {
  const [width, height] = size.split("x").map(Number), phone = width < 820;
  for (const [name, want] of Object.entries(SUMS)) {
    const c = await b.newContext({ viewport: { width, height }, reducedMotion: "reduce", timezoneId: "UTC", hasTouch: phone, isMobile: phone }), p = await c.newPage();
    await p.clock.setFixedTime(new Date("2026-12-25T12:00:00Z"));
    p.on("console", (m) => m.type() !== "log" && say(`${size} ${name} console: ${m.text()}`));
    p.on("pageerror", (e) => say(`${size} ${name}: ${e.message}`));
    await p.goto(url + "#" + name);
    await p.waitForSelector('[data-test="week"]');
    await p.waitForTimeout(700);
    const r = await p.evaluate(() => {
      const text = (s) => document.querySelector(s)?.textContent.trim(), ink = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
      const out = [], hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      for (const s of ['[data-test="balance"]', '[data-test="out"]', '[data-test="came-back"]', '[data-test="week"]', ".wk p.d", ".bar em"]) for (const e of document.querySelectorAll(s)) {
        if (!e.offsetParent) continue;
        const t = ink(e), card = e.closest(".card").getBoundingClientRect();
        if (t.right > card.right - 10 || t.left < card.left + 4) out.push(`${s} "${e.textContent}" is outside of the card by ${(t.right - card.right).toFixed(0)}`);
        if (e.matches(".wk .fig,.wk p.d") && getComputedStyle(e.closest(".wk")).flexDirection === "row" && t.right > document.querySelector(".bars").getBoundingClientRect().left - 2) out.push(`${s} "${e.textContent}" runs into the bars`);
        if (e.matches(".pair .fig")) { const g = e.closest(".card").querySelector(".bdg"); if (g.offsetParent && hit(t, g.getBoundingClientRect())) out.push(`${s} lies on the badge`); }
        if (e.matches(".wk p.d") && t.height > 20) out.push(`${s} takes two lines`);
      }
      const em = [...document.querySelectorAll(".bar em")].filter((e) => e.offsetParent).map(ink);
      em.forEach((x, i) => em.slice(i + 1).forEach((y) => hit(x, y) && out.push("sums over the bars touch each other")));
      return { out, week: text('[data-test="week"]'), back: text('[data-test="came-back"]'), day: text(".wk p.d")?.split(", ").slice(1).join(", "), bar: text(".bar em"), row: text(".gone0 .r b"), size: ['[data-test="balance"]', '[data-test="came-back"]', '[data-test="week"]'].map((s) => parseFloat(getComputedStyle(document.querySelector(s + " .v")).fontSize).toFixed(1)).join("/"), wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    r.out.forEach((t) => say(`${size} ${name}: ${t}`));
    if (r.wide > 0) say(`${size} ${name}: page wider by ${r.wide}`);
    if (want) for (const k of ["week", "back", "day", "bar", "row"]) if (r[k]?.replace(/^\+| SOL$/g, "") !== want) say(`${size} ${name}: ${k} shows ${r[k]}, must be ${want}`);
    console.log(`${size} ${name}: ${r.week}, font ${r.size}`);
    await p.screenshot({ path: `${shots}/${size}-${name}.png`, fullPage: phone });
    await c.close();
  }
}
// The digits run: this week, last week and back. In every frame the sum stays on its line and in its place.
for (const size of ["1440x900", "390x844"]) {
  const [width, height] = size.split("x").map(Number), c = await b.newContext({ viewport: { width, height }, timezoneId: "UTC" }), p = await c.newPage();
  await p.goto(url + "#home-longest");
  await p.waitForSelector('[data-test="week"]');
  await p.waitForTimeout(900);
  for (const to of ["Last week", "This week"]) {
    await p.click(".pw .pill");
    const frames = await p.evaluate(async (to) => {
      const out = [], end = performance.now() + 700, card = document.querySelector(".week"), fig = document.querySelector('[data-test="week"]');
      [...card.querySelectorAll(".pop .pi")].find((x) => x.textContent === to).click();
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame);
        const r = fig.firstChild.getBoundingClientRect(), f = fig.getBoundingClientRect(), bars = card.querySelector(".bars").getBoundingClientRect();
        out.push({ t: fig.textContent, left: r.left, right: r.right, bars: bars.left, top: f.top, h: card.getBoundingClientRect().height });
      }
      return out;
    }, to);
    const kinds = [...new Set(frames.map((f) => f.t))], one = (k) => new Set(frames.map((f) => Math.round(f[k] * 2))).size === 1;
    if (kinds.length < 4) say(`${size} ${to}: the digits did not run`);
    for (const k of ["left", "bars", "top", "h"]) if (!one(k)) say(`${size} ${to}: ${k} moves while the digits run`);
    const over = frames.filter((f) => f.right > f.bars - 1);
    if (over.length) say(`${size} ${to}: ${over.length} frames run into the bars, first ${over[0].t}`);
    console.log(`${size} ${to}: ${frames.length} frames, ${kinds.slice(0, 3).join(", ")} … ${kinds.at(-1)}`);
  }
  await c.close();
}
console.log("remarks:", bad);
await b.close();
srv.close();
process.exit(bad ? 1 : 0);
