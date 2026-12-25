// Serves dist with the same CSP as on the server: takes it from deploy/site.caddy.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
const root = new URL("..", import.meta.url).pathname;
const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain" };
export const serve = (port = 0) => new Promise((ok) => {
  const csp = readFileSync(root + "deploy/site.caddy", "utf8").match(/Content-Security-Policy "([^"]+)"/)[1];
  const s = createServer((q, r) => {
    let p = new URL(q.url, "http://x").pathname;
    if (p === "/") p = "/index.html";
    if (!extname(p)) p += ".html";
    const f = root + "dist" + p;
    if (p.includes("..") || !existsSync(f)) return r.writeHead(404).end();
    r.writeHead(200, { "content-type": type[extname(p)] ?? "application/octet-stream", "content-security-policy": csp }).end(readFileSync(f));
  }).listen(port, "127.0.0.1", () => ok(s));
});
