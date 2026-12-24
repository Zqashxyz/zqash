// Opens terminals without logging in: are they alive, which login methods are visible. node terminals.mjs <chrome> <folder>
import { chromium } from "playwright-core";
const [chrome, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
for (const [n, u] of Object.entries({ axiom: "https://axiom.trade/", terminal: "https://terminal.pump.fun/", trojan: "https://trojan.com/terminal", gmgn: "https://gmgn.ai/?chain=sol", photon: "https://photon-sol.tinyastro.io/", bullx: "https://neo.bullx.io/", jupiter: "https://jup.ag/", bloom: "https://bloombot.app/", fomo: "https://fomo.family/", telemetry: "https://telemetry.io/", raydium: "https://raydium.io/swap/", pump: "https://pump.fun/", axiomdocs: "https://docs.axiom.trade/getting-started/multi-wallet", nova: "https://nova.trade/", vector: "https://vector.fun/" })) {
  const p = await ctx.newPage();
  try {
    const r = await p.goto(u, { timeout: 30000, waitUntil: "domcontentloaded" });
    await p.waitForTimeout(7000);
    const t = (await p.locator("body").innerText()).replace(/\s+/g, " ");
    console.log(`\n${n} | ${r?.status()} | ${p.url()} | ${await p.title()}\n  ${t.slice(0, 260)}\n  login: ${[...new Set(t.match(/(log ?in|sign ?up|sign ?in|connect[^.]{0,18}|import[^.]{0,20}|suspend[^.]{0,60}|paused[^.]{0,60})/gi) ?? [])].slice(0, 9).join(" ; ")}`);
    await p.screenshot({ path: `${out}/site-${n}.png` });
  } catch (e) { console.log(`\n${n} | ${e.message.split("\n")[0]}`); }
  await p.close();
}
await b.close();
