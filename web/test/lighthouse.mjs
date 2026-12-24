// Lighthouse for both pages, phone and desktop.  node test/lighthouse.mjs <chrome> <site address>
import { launch } from "chrome-launcher";
import lighthouse, { desktopConfig } from "lighthouse";

const [chromePath, url] = process.argv.slice(2);
const chrome = await launch({ chromePath, chromeFlags: ["--headless=new", "--no-sandbox"] });
for (const path of ["/", "/how-it-works"]) {
  for (const [name, config] of [["phone", undefined], ["desktop", desktopConfig]]) {
    const { lhr } = await lighthouse(url + path, { port: chrome.port, logLevel: "error" }, config), a = lhr.audits;
    console.log(path, name, "|", Object.values(lhr.categories).map((c) => `${c.title} ${Math.round(c.score * 100)}`).join(", "), "| LCP", a["largest-contentful-paint"].displayValue, "| TBT", a["total-blocking-time"].displayValue, "| CLS", a["cumulative-layout-shift"].displayValue);
    for (const c of Object.values(lhr.categories)) for (const r of c.auditRefs) {
      const x = a[r.id];
      if (r.weight && x.score !== null && x.score < 0.9) console.log("   below 90:", r.id, x.displayValue ?? "", (x.details?.items ?? []).slice(0, 3).map((i) => i.node?.snippet ?? i.url ?? "").join(" ").slice(0, 240));
    }
  }
}
await chrome.kill();
