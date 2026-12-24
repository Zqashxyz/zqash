// A slow or silent relayer for tests: stands between the site and a local relayer.
// A request that arrived in full is passed on even if the tab is already closed, like on a real network.
import { createServer } from "node:http";

export function front({ relay = "http://127.0.0.1:8710", feed = "http://127.0.0.1:8711", port = 0 } = {}) {
  const o = { slow: 0, down: false, log: [], port: 0, close: () => s.close() };
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
  const s = createServer(async (q, r) => {
    if (o.down) return void q.socket.destroy();
    if (q.method === "OPTIONS") return void r.writeHead(204, cors).end();
    const parts = [], isFeed = q.url.startsWith("/feed/"), e = { path: q.url, at: Date.now(), done: false };
    if (!isFeed) o.log.push(e);
    try {
      for await (const b of q) parts.push(b);
    } catch {
      return; // the tab closed before the whole request arrived
    }
    const body = Buffer.concat(parts);
    Object.assign(e, { done: true, bytes: body.length, ...(body.length < 1000 && { body: body.toString() }) });
    if (!isFeed && o.slow) await new Promise((ok) => setTimeout(ok, o.slow));
    try {
      const a = await fetch(isFeed ? feed + q.url.slice(5) : relay + q.url, { method: q.method, ...(q.method === "POST" && { body }) });
      const out = Buffer.from(await a.arrayBuffer());
      e.answer = a.status;
      r.writeHead(a.status, { ...cors, "content-type": "application/json", "cache-control": "no-store" }).end(out);
    } catch {
      r.destroy();
    }
  });
  return new Promise((ok) => s.listen(port, "127.0.0.1", () => ((o.port = s.address().port), ok(o))));
}
//   node test/front.mjs <port> [delay, ms]: relayer and pool data at one address, for test/site.mjs on localnet
if (process.argv[1]?.endsWith("front.mjs")) (await front({ port: Number(process.argv[2]) })).slow = Number(process.argv[3] ?? 0);
