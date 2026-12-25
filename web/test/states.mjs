// Every screen at every window size: margins, overflow, console. Data comes from test/states, nothing goes to the network.
//   npx vite build --mode states && node test/states.mjs <chrome> <screenshot folder> [sizes, for example 1440x900,390x844] [states or "all"] [design page to compare with]
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";

const [chrome, shots, sizes = "1280x720,1440x900,1904x1272,2304x1296,2560x1440,390x844", only = "all", design] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const srv = await serve(0, "dist-states"), url = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const MAIN = "38xAPcdYa5WBw1Af1Sz83xpUzHcWaks11EehmNRqDPPb";
let bad = 0;
const names = only === "all" ? await (async () => { const p = await b.newPage(); await p.goto(url); const l = await p.evaluate(() => globalThis.__names); await p.close(); return l; })() : only.split(",");
const differ = design && (await b.newPage());
for (const size of sizes.split(",")) {
  const [width, height] = size.split("x").map(Number), phone = width < 820, problems = [];
  const c = await b.newContext({ viewport: { width, height }, reducedMotion: "reduce", timezoneId: "UTC", hasTouch: phone, isMobile: phone, acceptDownloads: true });
  await c.addInitScript((address) => {
    // Two wallets are found in the browser, like on the design. The clipboard is closed: then the key is shown to copy by hand.
    const add = (name) => {
      const account = { address, publicKey: new Uint8Array(32), chains: ["solana:devnet"], features: [] }, w = { version: "1.0.0", name, icon: "data:image/svg+xml;base64,", chains: ["solana:devnet"], accounts: [], features: { "standard:connect": { connect: async () => ({ accounts: [account] }) }, "solana:signTransaction": {} } };
      const register = (api) => api.register(w);
      dispatchEvent(Object.assign(new Event("wallet-standard:register-wallet"), { detail: register }));
      addEventListener("wallet-standard:app-ready", (e) => register(e.detail));
    };
    add("Phantom");
    add("Solflare");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("closed"); } } });
  }, MAIN);
  for (const name of names) {
    const p = await c.newPage();
    p.on("console", (m) => m.type() !== "log" && problems.push(`${name}: ${m.text()}`));
    p.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
    await p.goto(url + "#" + name);
    await p.waitForFunction(() => globalThis.__ready);
    const acts = await p.evaluate(() => globalThis.__state.acts ?? []);
    for (const [sel, text] of acts) {
      const x = p.locator(sel).first();
      if (text === undefined) await x.click();
      else if (/key-input/.test(sel)) await x.setInputFiles({ name: text, mimeType: "application/json", buffer: Buffer.from("{}") });
      else await x.fill(text);
    }
    await p.mouse.move(0, 0);
    await p.waitForTimeout(500);
    const m = await p.evaluate(() => {
      const box = (s) => [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height), app = document.querySelector(".app"), pad = parseFloat(getComputedStyle(app).paddingLeft), start = document.body.classList.contains("start");
      const l = box(start ? ".split,.pil .card" : "#rail .rnd,.app .card,.moto,.acard"), W = document.documentElement.clientWidth, limit = Math.max(0, (W - 2560) / 2);
      return { pad, left: Math.min(...l.map((r) => r.left)) - limit, right: W - limit - Math.max(...l.map((r) => r.right)), bottom: Math.max(innerHeight, document.documentElement.scrollHeight) - scrollY - Math.max(...l.map((r) => r.bottom)), wide: document.documentElement.scrollWidth - W, tall: document.documentElement.scrollHeight - innerHeight, start,
        cut: [...document.querySelectorAll(".btn,.pill,.fig,.big,h1,h2,.chips button,.bdg")].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => e.textContent.slice(0, 30)) };
    });
    const said = [];
    if (m.wide > 0) said.push(`wider by ${m.wide}`);
    if (Math.abs(m.left - m.pad) > 1 || Math.abs(m.right - m.pad) > 1) said.push(`side margins ${m.left.toFixed(1)} / ${m.right.toFixed(1)}, must be ${m.pad}`);
    if (!phone && !m.start && m.bottom - m.pad > 1) said.push(`bottom margin ${m.bottom.toFixed(1)}, must be ${m.pad}`);
    if (!phone && width >= 1280 && height >= 760 && m.tall > 1) said.push(`taller by ${m.tall}`);
    if (m.cut.length && name !== "home-hidden") said.push(`text cut: ${m.cut.join(" | ")}`);
    await p.screenshot({ path: `${shots}/${size}-${name}.png` });
    if (design) {
      const d = await c.newPage();
      await d.goto(`${design}?clean#${name}`);
      if (await d.evaluate((n) => globalThis.ZQ_STATES.includes(n), name)) {
        await d.addStyleTag({ content: ".demo{display:none!important}" });
        await d.waitForTimeout(400);
        await d.screenshot({ path: `${shots}/${size}-${name}.design.png` });
        const [x, y] = await Promise.all([p, d].map((q) => q.screenshot().then((s) => s.toString("base64"))));
        const part = await differ.evaluate(async ([x, y]) => {
          const read = async (s) => { const i = new Image(); i.src = "data:image/png;base64," + s; await i.decode(); const c = document.createElement("canvas"); [c.width, c.height] = [i.width, i.height]; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
          const [a, b] = [await read(x), await read(y)];
          let n = 0;
          for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++;
          return (n / a.length) * 400;
        }, [x, y]);
        if (part > 0.05) said.push(`differs from the design by ${part.toFixed(2)}%`);
      }
      await d.close();
    }
    if (said.length) (bad++, console.log(`  ${size} ${name}: ${said.join("; ")}`));
    await p.close();
  }
  if (problems.length) (bad++, console.log(`  ${size} console:`, [...new Set(problems)].slice(0, 10).join("\n    ")));
  console.log(`${size}: screens ${names.length}, console messages ${problems.length}`);
  await c.close();
}
console.log("remarks:", bad);
await b.close();
srv.close();
process.exit(0);
