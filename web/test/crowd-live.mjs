// How many others hide a coin, on the live site: the real pool data cut at an event where the account still had its coin hidden and everybody else had left.
// Moves nothing: requests to the relayer and proofs of holding are stopped here, the wallet refuses to sign.
//   node test/crowd-live.mjs <chrome> <wallet key> <account key> <events to keep> <screenshots> <alone|crowd> [a new build: it takes the place of the site after the account is saved] [its answer]
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { chromium } from "playwright-core";
import { decode, encode } from "../../packages/account/src/index.ts";
import { injectWallet, signIn } from "./wallet.mjs";

const [chrome, wallet, keyFile, keep, shots, want, dist, wantNew] = process.argv.slice(2), count = Number(keep), APP = "https://app.zqash.xyz", TYPE = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".woff2": "font/woff2", ".png": "image/png" };
mkdirSync(shots, { recursive: true });
const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(wallet, "utf8")))), b = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] }), one = (t) => t.replace(/\s*\n+\s*/g, " | ");
let bad = 0;
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const phone = width < 820, lines = [], stopped = [], c = await b.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, timezoneId: "UTC" });
  let local = false;
  c.on("console", (m) => ["error", "warning"].includes(m.type()) && lines.push(m.text()));
  c.on("weberror", (e) => lines.push("pageerror " + e.error().message));
  await c.route(APP + "/**", async (r) => {
    const { pathname } = new URL(r.request().url());
    // Without the switch of Dark Supply the account builds no proof about coins it no longer has.
    if (pathname === "/api/v1/config") { const a = await r.fetch(), j = await a.json(); return r.fulfill({ response: a, json: { ...j, flags: j.flags.filter((x) => x !== "supply") } }); }
    if (r.request().method() === "POST" && /hidden|claim/.test(pathname)) return (stopped.push(pathname), r.abort());
    if (!local || pathname.startsWith("/api/")) return r.continue();
    const f = join(dist, pathname === "/" ? "index.html" : pathname);
    if (!existsSync(f)) return r.continue();
    // The headers of the real site stay, with its CSP. The files of the workers have their own.
    const own = pathname.startsWith("/worker/") ? "worker" : "page";
    return r.fulfill({ status: 200, headers: { ...headers[own], "content-type": TYPE[extname(f)] ?? "application/octet-stream" }, body: readFileSync(f) });
  });
  await c.route("https://relay.zqash.xyz/**", async (r) => {
    const { pathname } = new URL(r.request().url());
    if (r.request().method() === "POST") return (stopped.push(pathname), r.abort());
    if (pathname.endsWith("/feed/index.json")) { const a = await r.fetch(), j = await a.json(); return r.fulfill({ response: a, json: { ...j, count } }); }
    if (/\/feed\/\d{6}\.json$/.test(pathname)) { const a = await r.fetch(), n = parseInt(pathname.slice(-11, -5), 10) * 256; return r.fulfill({ response: a, body: Buffer.from(encode(decode(new Uint8Array(await a.body())).slice(0, Math.max(0, count - n)))) }); }
    return r.continue();
  });
  const headers = {}, clean = (h) => Object.fromEntries([...h].filter(([k]) => !/^(content-(encoding|length)|etag|last-modified|date)$/.test(k)));
  c.on("response", async (r) => { const { pathname } = new URL(r.url()); if (!local && r.url().startsWith(APP) && (pathname === "/" || pathname.startsWith("/worker/"))) headers[pathname === "/" ? "page" : "worker"] = clean(Object.entries(await r.allHeaders())); });
  await injectWallet(c, user, "Phantom");
  await c.addInitScript(() => { globalThis.__deny = true; });
  const p = await c.newPage(), at = (id) => p.locator(`[data-test="${id}"]`).locator("visible=true").first();
  p.setDefaultTimeout(60_000);
  const look = async (name, want) => {
    await at("bag").waitFor();
    await p.waitForTimeout(12_000);
    console.log(width, name, "bag:", one(await at("bag").innerText()));
    await at("take").click();
    const seen = await Promise.race(["alone", "crowd"].map((x) => at(x).waitFor().then(() => x)));
    await p.getByRole("button", { name: "Max" }).locator("visible=true").first().click();
    await p.waitForTimeout(1500);
    await p.screenshot({ path: `${shots}/${width}-${name}-take.png` });
    console.log(width, name, seen, "|", await at(seen).innerText(), "|", one(await p.locator("#right").innerText()).match(/Now \| About 15 seconds|In 10 to 60 minutes/)?.[0], "| can be pressed:", await at("take-confirm").isEnabled());
    if (seen !== want) (bad++, console.log(width, name, "WRONG, expected", want));
    await p.goto(APP);
    await at("bag").waitFor();
    await at("set-price").click();
    await at("order-truth").scrollIntoViewIfNeeded();
    await p.waitForTimeout(1000);
    await p.screenshot({ path: `${shots}/${width}-${name}-price.png` });
    console.log(width, name, "set price:", await at("order-truth").innerText());
  };
  await p.goto(APP);
  await p.getByText("Create your account").first().waitFor();
  await signIn(p);
  await at("create").waitFor();
  await p.locator('[data-test="key-input"]').setInputFiles(keyFile);
  await look("site", want);
  if (dist) {
    assert.ok(headers.page?.["content-security-policy"] && headers.worker?.["content-security-policy"]);
    local = true;
    await p.goto(APP);
    assert.ok((await p.content()).includes(readFileSync(join(dist, "index.html"), "utf8").match(/assets\/main-[\w-]+\.js/)[0]), "the new build is open");
    await look("new", wantNew);
  }
  console.log(width, "stopped:", stopped.length, stopped.join(" "), "console:", lines.length, [...new Set(lines)].join("\n"));
  // The account asks for the tickets of its old wallets by itself, nothing else may leave.
  if (lines.length || stopped.some((x) => !x.endsWith("/v1/ticket/return"))) bad++;
  await c.close();
}
console.log(bad ? "FAILED: " + bad : "CROWD CHECK DONE");
await b.close();
process.exit(bad ? 1 : 0);
