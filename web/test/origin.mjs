// The local build under its real address https://app.zqash.xyz, in any browser: Privy answers only to its list of domains.
// A small proxy: the app's address goes to the local build (with the CSP from deploy/app.caddy), its /api to the real service, everything else passes through.
// With `stand` everything, /api included, goes to that local address instead (test/stand.mjs).
// `own`: an update that production does not have yet. Its service is local, and its flags are added to the real terms.
// It also writes down every host, workers included, and can cut a host off.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "./server.mjs";

export async function origin(host = "app.zqash.xyz", stand, own) {
  const files = stand ?? `http://127.0.0.1:${(await serve()).address().port}`, dir = mkdtempSync(join(tmpdir(), "zqcert-")), hosts = new Map(), blocked = new Set(), api = [], sent = [];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=" + host, "-addext", "subjectAltName=DNS:" + host, "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" });
  const site = https.createServer({ key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) }, async (q, r) => {
    const mine = own && q.url.startsWith("/api/v1/perps/"), real = !mine && !stand && q.url.startsWith("/api/"), parts = [];
    for await (const b of q) parts.push(b);
    try {
      const a = await fetch((mine ? own.perps : real ? "https://" + host : files) + q.url, { method: q.method, headers: Object.fromEntries(["content-type", "authorization"].filter((h) => q.headers[h]).map((h) => [h, q.headers[h]])), ...(parts.length && { body: Buffer.concat(parts) }) });
      if (mine) sent.push({ method: q.method, url: q.url, body: Buffer.concat(parts).toString(), status: a.status });
      if (real) api.push(`${q.method} ${q.url} ${a.status}`);
      r.writeHead(a.status, Object.fromEntries(["content-type", "content-security-policy", "referrer-policy"].filter((h) => a.headers.get(h)).map((h) => [h, a.headers.get(h)]))).end(real && own ? withFlags(Buffer.from(await a.arrayBuffer()), own.flags) : Buffer.from(await a.arrayBuffer()));
    } catch { r.writeHead(502).end(); }
  });
  await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
  const proxy = http.createServer((q, r) => r.writeHead(502).end());
  proxy.on("connect", (q, s) => {
    const [h, p] = q.url.split(":");
    hosts.set(h, (hosts.get(h) ?? 0) + 1);
    s.on("error", () => {});
    if (blocked.has(h)) return s.destroy();
    const to = h === host ? net.connect(site.address().port, "127.0.0.1") : net.connect(Number(p), h);
    to.on("error", () => s.destroy());
    to.on("connect", () => (s.write("HTTP/1.1 200 OK\r\n\r\n"), to.pipe(s), s.pipe(to)));
    s.on("close", () => to.destroy());
  });
  await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
  // args: ignoreHTTPSErrors alone does not reach a worker inside a worker once the connection is opened again, and the proof never starts.
  return { url: "https://" + host, args: ["--no-sandbox", "--ignore-certificate-errors"], options: { proxy: { server: `http://127.0.0.1:${proxy.address().port}` }, ignoreHTTPSErrors: true }, hosts, blocked, api, sent };
}
function withFlags(b, flags) {
  try {
    const j = JSON.parse(b);
    if (!Array.isArray(j.flags)) return b;
    j.flags = [...new Set([...j.flags, ...flags])];
    return Buffer.from(JSON.stringify(j));
  } catch { return b; }
}
