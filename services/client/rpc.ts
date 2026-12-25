/** A node answered with a real error. The node address does not get into the text: it may contain a key. */
export class RpcError extends Error {
  readonly code: number;
  readonly data: any;
  constructor(method: string, code: number, message: string, data?: unknown) {
    super(`${method}: ${message}`);
    this.code = code;
    this.data = data;
  }
}
/** The nodes do not answer right now. This is always temporary. */
export class RpcDown extends Error {}
/** None of the nodes serves this method. */
export class RpcRefused extends Error {
  constructor(method: string) {
    super(`${method}: no node serves it`);
  }
}

interface Host {
  url: string;
  nextAt: number;
  coolUntil: number;
  strikes: number;
  /** methods this node does not serve: public nodes close the heavy ones */
  refused: Set<string>;
}
/** It lags, is overloaded or keeps no history: we ask another node. */
const ROTATE = new Set([-32004, -32005, -32007, -32014, -32016, 429]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** JSON-RPC over a list of nodes. The order matters: the next one is used only while the previous one rests after a 429 or a failure. */
export class Rpc {
  readonly #hosts: Host[];
  readonly #o: { paceMs: number; timeoutMs: number; tries: number };
  /** How many times each node was asked and how many times it asked to wait. */
  readonly stats: { calls: number; limited: number }[];
  constructor(urls: string[], { without = [], ...o }: { paceMs?: number; timeoutMs?: number; tries?: number; /** methods we know these nodes refuse: we do not even ask */ without?: string[] } = {}) {
    if (!urls.length) throw new Error("rpc: there are no nodes");
    this.#hosts = urls.map((url) => ({ url, nextAt: 0, coolUntil: 0, strikes: 0, refused: new Set(without) }));
    this.#o = { paceMs: 120, timeoutMs: 15_000, tries: 8, ...o };
    this.stats = urls.map(() => ({ calls: 0, limited: 0 }));
  }
  async call<T = any>(method: string, params: unknown[] = []): Promise<T> {
    let last = "";
    for (let i = 0; i < this.#o.tries; i++) {
      const now = Date.now(), able = this.#hosts.filter((h) => !h.refused.has(method));
      if (!able.length) throw new RpcRefused(method);
      const best = able.find((h) => h.coolUntil <= now) ?? able.reduce((a, h) => (h.coolUntil < a.coolUntil ? h : a));
      const n = this.#hosts.indexOf(best);
      const h = this.#hosts[n]!, at = Math.max(now, h.nextAt, h.coolUntil);
      h.nextAt = at + this.#o.paceMs;
      if (at > now) await sleep(at - now);
      this.stats[n]!.calls++;
      let r: Response, j: any;
      try {
        r = await fetch(h.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(this.#o.timeoutMs),
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        j = await r.json().catch(() => null);
      } catch {
        last = "no answer";
        this.#cool(h, 2000);
        continue;
      }
      const code = j?.error?.code, limited = r.status === 429 || code === 429;
      // Not a limit but a refusal of this very method: waiting does not help, the other methods of this node work.
      if (r.status === 403 && code !== undefined && code !== 403 && !limited) {
        h.refused.add(method);
        i--;
        continue;
      }
      if (!r.ok || !j || ROTATE.has(code)) {
        last = `HTTP ${r.status} ${code ?? ""}`;
        if (limited) this.stats[n]!.limited++;
        this.#cool(h, limited ? Math.max(2000, 1000 * (Number(r.headers.get("retry-after")) || 0)) : 1000);
        continue;
      }
      h.strikes = 0;
      if (j.error) throw new RpcError(method, code, String(j.error.message), j.error.data);
      return j.result as T;
    }
    throw new RpcDown(`${method}: nodes do not answer (${last})`);
  }
  #cool(h: Host, ms: number) {
    h.coolUntil = Date.now() + Math.min(60_000, ms * 2 ** Math.min(h.strikes++, 5));
  }
}
