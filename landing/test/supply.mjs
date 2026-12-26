// The public number of Dark Supply on the landing page, with the CSP of deploy/site.caddy: there when the update is on, no trace of it when it is off or the app is silent.
//   ZQASH_SUPPLY=1 ZQASH_CA=<address> node src/build.mjs && node test/supply.mjs <chrome> <screenshot folder>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const { chromium } = createRequire(new URL("../../web/package.json", import.meta.url))("playwright-core");

const [chrome, shots] = process.argv.slice(2), dist = new URL("../dist/", import.meta.url).pathname, csp = /Content-Security-Policy "([^"]+)"/.exec(fs.readFileSync(new URL("../deploy/site.caddy", import.meta.url), "utf8"))[1];
fs.mkdirSync(shots, { recursive: true });
const type = { html: "text/html", css: "text/css", js: "text/javascript", svg: "image/svg+xml", woff2: "font/woff2", png: "image/png" };
const srv = http.createServer((q, r) => { const p = new URL(q.url, "http://x").pathname, f = path.join(dist, p === "/" ? "index.html" : p); if (!f.startsWith(dist) || !fs.existsSync(f)) return r.writeHead(404).end(); r.writeHead(200, { "content-type": type[f.split(".").pop()] ?? "text/plain", "content-security-policy": csp }).end(fs.readFileSync(f)); }).listen(0, "127.0.0.1");
await new Promise((ok) => srv.once("listening", ok));
const url = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
const vault = "9nm4k5h3bA1Mnyapeq3omb4awsoQvjuZN8gXiJtVmqKp", good = { hidden: "12225342000000", supply: "973016724718054", decimals: 6, vault };
for (const [width, height] of [[1440, 900], [390, 844]]) for (const [name, answer, want] of [["on", { status: 200, json: good }, "1.26%"], ["zero", { status: 200, json: { ...good, hidden: "0" } }, null], ["under 0.01%", { status: 200, json: { ...good, hidden: "97000000000" } }, null], ["over 0.01%", { status: 200, json: { ...good, hidden: "98000000000" } }, "0.01%"], ["off", { status: 404, json: { error: "not found" } }, null], ["silent", null, null], ["strange", { status: 200, json: { ...good, vault: "javascript:alert(1)" } }, null]]) {
  const c = await b.newContext({ viewport: { width, height }, reducedMotion: "reduce" }), p = await c.newPage(), said = [];
  p.on("console", (m) => said.push(m.text()));
  p.on("pageerror", (e) => said.push(e.message));
  let asked = 0;
  await c.route("https://app.zqash.xyz/**", (r) => (asked++, answer ? r.fulfill({ ...answer, headers: { "access-control-allow-origin": "*" } }) : r.abort()));
  await p.goto(url);
  await p.waitForTimeout(1200);
  const line = p.locator("[data-supply]");
  assert.equal(asked, 1, "the page asked once and the CSP let it");
  assert.equal(await line.isVisible(), want !== null, name);
  if (want) {
    assert.equal(await line.locator("b").innerText(), want);
    assert.equal(await line.locator("a").getAttribute("href"), "https://solscan.io/account/" + vault);
  }
  assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
  assert.ok(!said.some((x) => /Content Security|supply\.js/.test(x)), said.join());
  if (name === "on") await p.screenshot({ path: `${shots}/${width}-landing.png` });
  console.log(width, name, want ?? "no line", "console:", said.length);
  await c.close();
}
await b.close();
srv.close();
