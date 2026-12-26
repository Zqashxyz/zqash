// Serves the build with the same CSP as on the server: takes them from deploy/app.caddy.
//   node test/server.mjs [port] [dist]
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".woff2": "font/woff2", ".png": "image/png", ".txt": "text/plain" };
export const serve = (port = 0, dir = "dist", page = "page") =>
  new Promise((ok) => {
    const file = readFileSync(root + "deploy/app.caddy", "utf8"), caddy = process.env.VITE_NETWORK === "mainnet" ? file.replaceAll("https://api.devnet.solana.com", "https://solana-rpc.publicnode.com https://solana.api.pocket.network") : file;
    const more = process.env.VITE_PERPS === "1" ? " " + readFileSync(root + "deploy/perps.csp", "utf8").trim() : "";
    const csp = (n) => caddy.match(new RegExp(`header @${n} Content-Security-Policy "([^"]+)"`))[1] + (n === "worker" ? more : "");
    const s = createServer((q, r) => {
      let p = new URL(q.url, "http://x").pathname;
      if (p === "/") p = dir === "dist-states" ? "/test/states.html" : "/index.html";
      if (!extname(p)) p += ".html";
      const f = root + dir + p;
      if (p.includes("..") || !existsSync(f)) return r.writeHead(404).end();
      r.writeHead(200, { "content-type": type[extname(p)] ?? "application/octet-stream", "referrer-policy": "no-referrer", "content-security-policy": csp(p.startsWith("/worker/") ? "worker" : page) }).end(readFileSync(f));
    }).listen(port, "127.0.0.1", () => ok(s));
  });
if (process.argv[1]?.endsWith("server.mjs")) console.log("http://127.0.0.1:" + (await serve(Number(process.argv[2] ?? 4173), process.argv[3])).address().port);
