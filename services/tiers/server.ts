// Tiers API: site mode, wallet tier, blind tickets, reduced fee signature, buying the token.
// A separate process and a separate address from the relayer. Knows the main wallet, does not know fresh ones.
import type { Keypair } from "@solana/web3.js";
import { HoldPurpose, base64, epochAt, feePeriod, hex, holdContext, u64le, unbase64, utf8, type PoolConfig } from "../../packages/account/src/index.ts";
import { FLAG as SUPPLY, HOLD_BODY, periodStart, type HoldDesk, type Supply } from "../hold/desk.ts";
import { cached, readPool, type PoolView } from "../admin/pool-view.ts";
import { isAddress, type Plan, type Settings } from "../admin/settings.ts";
import type { RpcChain } from "../client/index.ts";
import { Limiter } from "../src/relay-http.ts";
import type { Market } from "./buy.ts";
import { Refused, cosign, readDeposit } from "./cosign.ts";
import { HttpError, jsonServer, type Call } from "./http.ts";
import type { TicketIssuerDesk } from "./issuer.ts";
import type { Sessions } from "./session.ts";
import { planFor, type TokenDesk } from "./token.ts";

export interface TiersOptions {
  settings: () => Settings;
  chain: RpcChain;
  pool: PoolConfig;
  feeSigner: Keypair;
  issuer: TicketIssuerDesk;
  sessions: Sessions;
  desk: TokenDesk;
  market: Market;
  ticketKey: Uint8Array;
  behindProxy: boolean;
  perMinute?: number;
  now?: () => number;
  /** Dark Supply: proofs of hidden tokens and the public counter. */
  hold?: HoldDesk;
  supply?: (ca: string) => Promise<Supply>;
}
const blob = (x: unknown, max: number) => {
  try {
    if (typeof x === "string" && x.length <= max) return unbase64(x);
  } catch {}
  throw new HttpError(400, "format");
};
const MIN_BUY = 1_000_000n, MAX_BUY = 1_000_000_000_000n;

export function tiersServer(o: TiersOptions) {
  const limiter = new Limiter(), now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const pool = cached(10_000, async (): Promise<PoolView> => readPool((await o.chain.accounts([o.pool.pool]))[0]!.data));
  const me = o.feeSigner.publicKey.toBase58();
  /** A fee below the regular one is possible only if the program knows our signature. */
  const fee = (bps: number, p: PoolView) => (p.feeSigner === me ? Math.min(bps, p.feeBps) : p.feeBps);
  const shown = (x: { wallets: number; feeBps: number }, p: PoolView) => ({ wallets: x.wallets, feeBps: fee(x.feeBps, p) });

  const plan = async (wallet: string) => {
    const s = o.settings(), p = await pool();
    if (!s.token.ca) return { wallets: s.beta.wallets, feeBps: fee(s.beta.feeBps, p) };
    const { decimals } = await o.desk.mint(s.token.ca), amount = await o.desk.balance(s.token.ca, wallet);
    // No tokens at all: the rate is not needed, and its failure bothers nobody.
    const usd = amount ? (Number(amount) / 10 ** decimals) * (await o.desk.price(s)) : 0, mine = planFor(s, usd);
    const next: Plan | undefined = s.plans[s.plans.indexOf(mine) + 1];
    return { name: mine.name, ...shown(mine, p), usd: Math.floor(usd * 100) / 100, tokens: String(amount), ...(next && { next: { name: next.name, minUsd: next.minUsd, ...shown(next, p) } }) };
  };
  const address = (x: unknown) => {
    if (!isAddress(x)) throw new HttpError(400, "wallet");
    return x;
  };
  /** While CA is empty these addresses do not exist, as if they never had. */
  const buying = (f: (s: Settings, b: { lamports: bigint; slippageBps: number }, c: Call) => unknown) => (c: Call) => {
    const s = o.settings(), { lamports, slippageBps = 100 } = c.body;
    if (!s.token.ca) throw new HttpError(404, "not found");
    if (typeof lamports !== "string" || !/^\d{1,15}$/.test(lamports) || BigInt(lamports) < MIN_BUY || BigInt(lamports) > MAX_BUY) throw new HttpError(400, "amount");
    if (!Number.isInteger(slippageBps) || slippageBps < 10 || slippageBps > 2000) throw new HttpError(400, "slippage");
    return f(s, { lamports: BigInt(lamports), slippageBps }, c);
  };
  /** The price we have told the browsers. A proof names the amount for the price its browser knew, and the coin may fall by several percent in the minute between: the best of the last minutes counts. */
  let told: { ca: string; usd: number; at: number }[] = [];
  const TOLD = 180, tell = (ca: string, usd: number) => ((told = [...told.filter((x) => x.ca === ca && x.at > now() - TOLD), { ca, usd, at: now() }].slice(-200)), usd);
  const best = (ca: string, usd: number) => Math.max(usd, ...told.filter((x) => x.ca === ca && x.at > now() - TOLD).map((x) => x.usd));
  /** The tier of hidden tokens. We learn "at least so much", and the amount is the threshold of the tier, the same for everybody. */
  const hiddenPlan = async (s: Settings, hold: unknown, x: { purpose: number; period: number; context: Uint8Array; by?: number }) => {
    const h = await o.hold!.check(hold, { ca: s.token.ca, now: now(), ...x }), { decimals } = await o.desk.mint(s.token.ca);
    return { tags: h.tags, plan: planFor(s, (Number(h.least) / 10 ** decimals) * best(s.token.ca, await o.desk.price(s))) };
  };
  /** While the update is off these addresses do not exist. */
  const dark = (f: (s: Settings, c: Call) => unknown) => (c: Call) => {
    const s = o.settings();
    if (!s.token.ca || s.flags[SUPPLY] !== "on" || !o.hold || !o.supply) throw new HttpError(404, "not found");
    return f(s, c);
  };
  const guard = (f: (c: Call) => unknown) => async (c: Call) => {
    try {
      return await f(c);
    } catch (e) {
      throw e instanceof Refused ? new HttpError(400, e.message) : e;
    }
  };
  return jsonServer("tiers", {
    "GET /health": () => ({ ok: true }),
    "GET /v1/config": async () => {
      const s = o.settings(), p = await pool();
      const flags = Object.keys(s.flags).filter((f) => s.flags[f] === "on");
      const common = { feeBps: p.feeBps, paused: p.paused, feeSigner: me, ticketKey: hex(o.ticketKey), assets: p.assets.map((a) => ({ asset: a.asset, minDeposit: String(a.minDeposit), room: String(a.cap > a.total ? a.cap - a.total : 0n) })), flags };
      if (!s.token.ca) return { ...common, plan: { wallets: s.beta.wallets, feeBps: fee(s.beta.feeBps, p) } };
      return { ...common, plans: s.plans.map((x) => ({ name: x.name, minUsd: x.minUsd, ...shown(x, p) })), token: { ca: s.token.ca, symbol: s.token.symbol, decimals: (await o.desk.mint(s.token.ca)).decimals, ...(await o.desk.price(s).then((usd) => ({ usd: tell(s.token.ca, usd) }), () => ({}))) } };
    },
    "POST /v1/session": ({ body }) => o.sessions.open(body, now()),
    "POST /v1/plan": ({ body }) => plan(address(body.wallet)),
    "POST /v1/tickets": guard(async ({ body, headers }) => {
      const wallet = o.sessions.wallet(headers.authorization, now());
      if (!Array.isArray(body.blinded) || body.blinded.length > 200) throw new HttpError(400, "format");
      const r = o.issuer.grant(wallet, (await plan(wallet)).wallets, body.epoch, body.blinded.map((b: unknown) => blob(b, 64)), now());
      return { evaluated: r.evaluated.map(base64), proof: base64(r.proof) };
    }),
    "POST /v1/deposit/sign": guard(async ({ body }) => {
      const r = readDeposit(blob(body.tx, 2000), o.pool, me), s = o.settings(), open = (await plan(r.wallet)).feeBps;
      if (body.hold === undefined || s.flags[SUPPLY] !== "on" || !s.token.ca || !o.hold) return { signature: base64(cosign(r, o.feeSigner, open)) };
      const hidden = await hiddenPlan(s, body.hold, { purpose: HoldPurpose.fee, period: feePeriod(r.wallet), context: holdContext("fee", utf8(r.wallet)) });
      return { signature: base64(cosign(r, o.feeSigner, Math.min(open, fee(hidden.plan.feeBps, await pool())))) };
    }),
    // No wallet and no pass here: only the notes, and they are not named.
    "POST /v1/hidden/tickets": guard(dark(async (s, { body }) => {
      const epoch = epochAt(now());
      if (body.epoch !== epoch) throw new HttpError(400, "epoch");
      if (!Array.isArray(body.blinded) || !body.blinded.length || body.blinded.length > 200) throw new HttpError(400, "format");
      const blinded = body.blinded.map((b: unknown) => blob(b, 64)) as Uint8Array[], { tags, plan } = await hiddenPlan(s, body.hold, { purpose: HoldPurpose.tickets, period: epoch, context: holdContext("tickets", u64le(BigInt(epoch)), ...blinded), by: periodStart(epoch) });
      const r = o.issuer.grantHidden(tags, plan.wallets, epoch, blinded, now());
      return { evaluated: r.evaluated.map(base64), proof: base64(r.proof) };
    })),
    "GET /v1/supply": dark((s, c) => {
      // The landing page asks too, it lives on another address.
      c.reply.setHeader("access-control-allow-origin", "*");
      return o.supply!(s.token.ca);
    }),
    "POST /v1/buy/quote": buying((s, b) => o.market.quote(s, b.lamports, b.slippageBps)),
    "POST /v1/buy/tx": guard(buying((s, b, c) => o.market.build(s, address(c.body.wallet), b.lamports, b.slippageBps))),
  }, {
    behindProxy: o.behindProxy, maxBody: (route) => (route === "POST /v1/hidden/tickets" || route === "POST /v1/deposit/sign" ? HOLD_BODY : 65_536),
    before: (route, c) => {
      if (route === "POST /v1/hidden/tickets" && !limiter.allow(c.ip, "hidden", 12)) throw new HttpError(429, "slow down");
      if (!limiter.allow(c.ip, "tiers", o.perMinute ?? 120)) throw new HttpError(429, "slow down");
    },
  });
}
