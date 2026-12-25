// The local build together with a real terms service: static files from dist, /api goes to another address (for example an ssh tunnel).
//   VITE_NETWORK=mainnet node test/with-api.mjs <port> <http://127.0.0.1:18830>
import { createServer } from "node:http";
import { serve } from "./server.mjs";

const [port, api] = process.argv.slice(2), files = `http://127.0.0.1:${(await serve()).address().port}`;
createServer(async (q, r) => {
  const isApi = q.url.startsWith("/api/"), parts = [];
  for await (const b of q) parts.push(b);
  try {
    const a = await fetch(isApi ? api + q.url.slice(4) : files + q.url, { method: q.method, headers: Object.fromEntries(["content-type", "authorization"].filter((h) => q.headers[h]).map((h) => [h, q.headers[h]])), ...(parts.length && { body: Buffer.concat(parts) }) });
    const out = Buffer.from(await a.arrayBuffer());
    if (isApi) console.log(q.method, q.url, a.status, out.length < 400 ? out.toString() : out.length + " bytes");
    r.writeHead(a.status, Object.fromEntries(["content-type", "content-security-policy", "referrer-policy"].filter((h) => a.headers.get(h)).map((h) => [h, a.headers.get(h)]))).end(out);
  } catch (e) {
    console.log(q.method, q.url, "failed:", e.message);
    r.writeHead(502).end();
  }
}).listen(Number(port), "127.0.0.1", () => console.log("http://127.0.0.1:" + port));
