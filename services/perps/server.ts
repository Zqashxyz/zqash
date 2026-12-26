// The few calls to GUM Perps that a browser cannot make by itself (their server does not allow other sites), and the check of the country.
// Its own process: the service that knows main wallets never sees a fresh one. Nothing is stored and nothing about a request is written down,
// so no error from here may reach the log: every failure becomes a short HttpError. An address comes only in the body, never in a URL.
import { isAddress, type Settings } from "../admin/settings.ts";
import { Limiter } from "../src/relay-http.ts";
import { HttpError, jsonServer, type Call } from "../tiers/http.ts";
import { CLOSED, type Countries } from "./country.ts";

export const GUM = "https://api.gum.ag/perps";
export const MARKETS = ["ZEC", "SOL", "BTC", "ETH", "NVDA", "SPCX"];
export interface PerpsOptions {
  settings: () => Settings;
  countries: () => Countries;
  behindProxy: boolean;
  base?: string;
  perMinute?: number;
  fetch?: typeof fetch;
}
const FIELDS = ["symbol", "baseDecimals", "baseLotSize", "quoteLotSize", "markPrice", "bestBid", "bestAsk", "maxLeverage", "maintenanceMarginRatioBps", "takerFeeBps", "liquidationFeeBps", "status"] as const;

export function perpsServer(o: PerpsOptions) {
  const limiter = new Limiter(), base = o.base ?? GUM;
  /** One try: whether to repeat is up to the browser, it looks at the balance first. */
  async function gum(path: string, owner: string | null, country: string | undefined, body?: unknown): Promise<any> {
    let r: Response, j: any;
    try {
      r = await (o.fetch ?? fetch)(base + path, {
        method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(25_000), redirect: "error",
        headers: { ...(owner && { "x-pubkey": owner }), ...(country && { "x-client-country": country }), ...(body !== undefined && { "content-type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      j = await r.json();
    } catch {
      throw new HttpError(503, "gum does not answer");
    }
    if (r.status === 429) throw new HttpError(429, "slow down");
    if (!r.ok) throw new HttpError(r.status >= 500 ? 503 : 400, /^[A-Z_]{3,40}$/.test(j?.error_code ?? "") ? j.error_code : "refused");
    return j;
  }
  const country = (c: Call) => {
    try {
      return o.countries().of(c.ip);
    } catch {
      return undefined;
    }
  };
  /** Unknown is closed. "Only me" is closed too: the site shows an update only when it is on for everybody. */
  const mayOpen = (code: string | undefined) => !!code && !CLOSED.has(code) && o.settings().flags.perps === "on";
  const gated = (f: (c: Call, code: string) => unknown) => (c: Call) => {
    const code = country(c);
    if (!mayOpen(code)) throw new HttpError(451, "not available here");
    return f(c, code!);
  };
  const owner = (c: Call): string => {
    if (!isAddress(c.body.owner)) throw new HttpError(400, "owner");
    return c.body.owner;
  };
  const mine = async (who: string, code: string | undefined): Promise<string | undefined> => (await gum("/tradingAccount", who, code)).accounts?.find((x: any) => x.subaccountId === 0 && !x.isolated)?.pubkey;
  const build = (path: "/deposit" | "/withdraw") => async (c: Call) => {
    const { account, amount } = c.body, who = owner(c);
    if (!isAddress(account) || typeof amount !== "string" || !/^[1-9]\d{0,14}$/.test(amount)) throw new HttpError(400, "format");
    return { tx: String((await gum(`${path}?amount=${amount}&trading_account=${account}`, who, country(c))).serializedTransaction) };
  };
  const send = (path: "/deposit" | "/withdraw") => async (c: Call) => {
    const { tx } = c.body, who = owner(c);
    if (typeof tx !== "string" || tx.length > 6000 || !/^[A-Za-z0-9+/]+=*$/.test(tx)) throw new HttpError(400, "format");
    return { signature: String((await gum(path, who, country(c), { serializedTransaction: tx })).signature) };
  };
  let seen: { at: number; list: Promise<unknown> } | undefined;
  const markets = () => {
    if (!seen || Date.now() - seen.at > 5000) {
      const list = gum("/markets", null, undefined).then((l: any[]) => MARKETS.flatMap((s) => { const m = l.find((x) => x.symbol === s); return m ? [Object.fromEntries(FIELDS.map((f) => [f, m[f]]))] : []; }));
      seen = { at: Date.now(), list };
      list.catch(() => (seen = undefined));
    }
    return seen.list;
  };
  return jsonServer("perps", {
    "GET /health": () => ({ ok: true }),
    "GET /v1/perps/gate": (c) => ({ open: mayOpen(country(c)) }),
    "GET /v1/perps/markets": markets,
    "POST /v1/perps/account": gated(async (c, code) => {
      const who = owner(c), have = await mine(who, code);
      return { account: have ?? String((await gum("/tradingAccount", who, code, {})).tradingAccount) };
    }),
    "POST /v1/perps/in/build": gated(build("/deposit")),
    "POST /v1/perps/in/send": gated(send("/deposit")),
    // The way out has no conditions: not the country, not the switch in the admin panel.
    "POST /v1/perps/out/build": build("/withdraw"),
    "POST /v1/perps/out/send": send("/withdraw"),
  }, {
    behindProxy: o.behindProxy, maxBody: 8192,
    before: (_, c) => {
      if (!limiter.allow(c.ip, "perps", o.perMinute ?? 90)) throw new HttpError(429, "slow down");
    },
  });
}
