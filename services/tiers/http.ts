// A small JSON server for tiers and the admin panel. The client address lives only in memory, for the request limit.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { errorText, log } from "../src/log.ts";

export class HttpError extends Error {
  readonly code: number;
  constructor(code: number, reason: string) {
    super(reason);
    this.code = code;
  }
}
export interface Call {
  body: any;
  ip: string;
  headers: IncomingMessage["headers"];
  reply: ServerResponse;
}
export type Routes = Record<string, (c: Call) => unknown>;
const json = (_: string, x: unknown) => (typeof x === "bigint" ? String(x) : x);

export function jsonServer(service: string, routes: Routes, o: { behindProxy: boolean; maxBody?: number | ((route: string) => number); before?: (route: string, c: Call) => void; other?: (path: string, r: ServerResponse) => boolean }) {
  const s = createServer({ requestTimeout: 30_000, maxHeaderSize: 16_384 }, async (q, r) => {
    const send = (code: number, x: unknown) => {
      if (r.headersSent) return;
      r.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      r.end(JSON.stringify(x ?? {}, json));
    };
    try {
      const path = (q.url ?? "/").split("?")[0]!, route = `${q.method} ${path}`, f = Object.hasOwn(routes, route) ? routes[route] : undefined;
      if (!f) {
        if (q.method === "GET" && o.other?.(path, r)) return;
        throw new HttpError(404, "not found");
      }
      // Our Caddy appended the last address in the list, the client could have made up the rest.
      const ip = (o.behindProxy && String(q.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()) || q.socket.remoteAddress || "";
      const c: Call = { body: null, ip, headers: q.headers, reply: r };
      o.before?.(route, c);
      if (q.method === "POST") {
        const parts: Buffer[] = [];
        const most = typeof o.maxBody === "function" ? o.maxBody(route) : (o.maxBody ?? 65_536);
        let n = 0;
        for await (const b of q) {
          if ((n += b.length) > most) throw new HttpError(413, "too large");
          parts.push(b);
        }
        try {
          c.body = JSON.parse(Buffer.concat(parts).toString("utf8"));
        } catch {}
        if (!c.body || typeof c.body !== "object") throw new HttpError(400, "bad request");
      }
      send(200, await f(c));
    } catch (e) {
      if (e instanceof HttpError) return send(e.code, { error: e.message });
      log(service, "request not served", { error: errorText(e) });
      send(503, { error: "try again" });
    }
  });
  s.on("clientError", (_, c) => c.destroy());
  return s;
}
