// Relayer API. A separate address, no sign-in. Client cookies and headers are not read, requests are not logged.
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { decode, encode } from "../../packages/account/src/index.ts";
import { Rejected } from "./check.ts";
import { errorText, log } from "./log.ts";
import type { Relayer } from "./relayer.ts";

const MAX_BODY = 200_000;
class Http extends Error {
  readonly code: number;
  constructor(code: number) {
    super(String(code));
    this.code = code;
  }
}
/** Request limit. The address lives only in memory, under a key that changes every minute together with the counters. */
export class Limiter {
  #key = randomBytes(32);
  #hits = new Map<string, number>();
  #until = 0;
  allow(ip: string, kind: string, perMinute: number): boolean {
    if (Date.now() > this.#until) {
      this.#key = randomBytes(32);
      this.#hits.clear();
      this.#until = Date.now() + 60_000;
    }
    const k = createHmac("sha256", this.#key).update(kind + "/" + ip).digest("base64"), n = (this.#hits.get(k) ?? 0) + 1;
    this.#hits.set(k, n);
    return n <= perMinute;
  }
}
async function body(q: IncomingMessage): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const b of q) {
    if ((n += b.length) > MAX_BODY) throw new Http(413);
    parts.push(b);
  }
  return Buffer.concat(parts);
}
/** routes: extra addresses, body and answer in the same encoding. */
export function relayServer(relayer: Pick<Relayer, "info" | "submit" | "status" | "hurry">, o: { behindProxy: boolean; submits: number; reads: number; routes?: Record<string, (x: any) => Promise<unknown>> }) {
  const limiter = new Limiter();
  const send = (r: ServerResponse, code: number, j?: unknown) => {
    r.writeHead(code, {
      "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400",
      "cache-control": "no-store", "content-type": "application/json", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    });
    r.end(j === undefined ? undefined : JSON.stringify(j));
  };
  const s = createServer({ requestTimeout: 30_000, maxHeaderSize: 16_384 }, async (q, r) => {
    try {
      if (q.method === "OPTIONS") return send(r, 204);
      // Our Caddy appended the last address in the list, the client could have made up the rest.
      const ip = (o.behindProxy && String(q.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()) || q.socket.remoteAddress || "";
      const route = `${q.method} ${q.url}`, heavy = route === "POST /v1/submit";
      if (!limiter.allow(ip, heavy ? "submit" : "read", heavy ? o.submits : o.reads)) throw new Http(429);
      if (route === "GET /v1/info") return send(r, 200, relayer.info());
      if (route === "GET /health") return send(r, 200, { ok: true });
      const extra = o.routes && Object.hasOwn(o.routes, route) ? o.routes[route] : undefined;
      if (!extra && !["POST /v1/submit", "POST /v1/status", "POST /v1/now"].includes(route)) throw new Http(404);
      let x: any;
      try {
        x = decode(await body(q));
      } catch (e) {
        throw e instanceof Http ? e : new Rejected("format");
      }
      if (extra) return send(r, 200, JSON.parse(new TextDecoder().decode(encode(await extra(x)))));
      if (heavy) return send(r, 200, await relayer.submit(x));
      // nf1 comes in the body, not in the address: request addresses tend to end up in foreign logs.
      if (typeof x?.nf1 !== "string" || !/^[0-9a-f]{64}$/.test(x.nf1)) throw new Rejected("format");
      return send(r, 200, route === "POST /v1/now" ? relayer.hurry(x.nf1) : relayer.status(x.nf1));
    } catch (e) {
      if (e instanceof Rejected) return send(r, 400, { state: "rejected", reason: e.message });
      if (e instanceof Http) return send(r, e.code, { error: e.code });
      log("relayer", "request not served", { error: errorText(e) });
      send(r, 503, { error: 503 });
    }
  });
  // Broken HTTP: we close it silently so that nothing about the client gets into the log.
  s.on("clientError", (_, c) => c.destroy());
  return s;
}
