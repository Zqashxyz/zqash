// API of the drops for the site: sign-up with a signature of the holder, public numbers. While the update is off these addresses do not exist.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { parseDropAddress, utf8, view, type Scope } from "../../packages/account/src/index.ts";
import { cached } from "../admin/pool-view.ts";
import { isAddress, type Settings } from "../admin/settings.ts";
import { Limiter } from "../src/relay-http.ts";
import { HttpError, jsonServer, type Call } from "../tiers/http.ts";
import type { Book } from "./book.ts";
import type { DropsControl } from "./control.ts";
import { FLAG } from "./engine.ts";
import type { DropsNet } from "./net.ts";
import { joinText } from "./text.ts";

const LIFE = 600, MAX_HOLDERS = 20_000, MAX_NONCES = 20_000;
export interface DropsServerOptions {
  book: Book;
  net: DropsNet;
  scope: Scope;
  site: string;
  secret: Uint8Array;
  treasury: string;
  settings: () => Settings;
  control: () => DropsControl;
  mint: (ca: string) => Promise<{ program: string; decimals: number }>;
  price: (s: Settings) => Promise<number>;
  excluded: (s: Settings, c: DropsControl) => Promise<Set<string>>;
  behindProxy: boolean;
  perMinute?: number;
  now?: () => number;
}
export const previewPass = (secret: Uint8Array) => createHmac("sha256", secret).update("zqash/drops/preview/v1").digest("base64url");
export function dropsServer(o: DropsServerOptions) {
  const limiter = new Limiter(), now = o.now ?? (() => Math.floor(Date.now() / 1000)), { book } = o;
  /** Given to whoever signed for the wallet: lets the site show the state and leave, nothing more. */
  const pass = (wallet: string) => createHmac("sha256", o.secret).update("zqash/drops/pass/v1/" + wallet).digest("base64url");
  const known = (c: Call) => {
    const { wallet, pass: p } = c.body, want = Buffer.from(isAddress(wallet) ? pass(wallet) : ""), have = Buffer.from(typeof p === "string" ? p : "");
    if (!want.length || have.length !== want.length || !timingSafeEqual(have, want)) throw new HttpError(401, "connect");
    return wallet as string;
  };
  /** "Only me": the same addresses, but only for a request with this pass. It is made from the secret of the service and is never given out. */
  const preview = Buffer.from(previewPass(o.secret));
  const on = (f: (c: Call, s: Settings) => unknown) => (c: Call) => {
    const s = o.settings(), have = Buffer.from(String(c.headers["x-zqash-preview"] ?? "")), mine = s.flags[FLAG] === "admin" && have.length === preview.length && timingSafeEqual(have, preview);
    if ((s.flags[FLAG] !== "on" && !mine) || !s.token.ca) throw new HttpError(404, "not found");
    return f(c, s);
  };
  const worth = async (s: Settings, wallet: string) => {
    const m = await o.mint(s.token.ca), ata = getAssociatedTokenAddressSync(new PublicKey(s.token.ca), new PublicKey(wallet), true, new PublicKey(m.program)), [a] = await o.net.accounts([ata]);
    const amount = a?.owner === m.program ? view(a.data).getBigUint64(64, true) : 0n;
    return amount ? (Number(amount) / 10 ** m.decimals) * (await o.price(s)) : 0;
  };
  const numbers = cached(5000, async () => {
    const t = book.totals();
    return { received: t.received, receivedZec: t.receivedZec, distributed: t.distributed, payouts: t.payouts, income: book.income(20), swaps: book.runs(20).filter((r) => r.sig), sent: book.payouts(50) };
  });
  const state = (wallet: string) => {
    const h = book.holder(wallet);
    return { connected: !!h?.active, ...(h?.active && { since: h.since, saved: h.owed }) };
  };
  return jsonServer("drops", {
    "GET /health": () => ({ ok: true }),
    "GET /v1/drops": on(async () => ({ treasury: o.treasury, minHoldUsd: o.control().minHoldUsd, ...(await numbers()) })),
    "POST /v1/drops/nonce": on(({ body }) => {
      if (!isAddress(body.wallet)) throw new HttpError(400, "wallet");
      if (book.nonces() >= MAX_NONCES) throw new HttpError(503, "try again");
      const nonce = randomBytes(16).toString("hex"), until = now() + LIFE;
      book.addNonce(nonce, body.wallet, until, now());
      return { nonce, until };
    }),
    "POST /v1/drops/join": on(async ({ body }, s) => {
      const { wallet, address, nonce, signature } = body;
      if (!isAddress(wallet) || typeof nonce !== "string" || typeof signature !== "string" || typeof address !== "string") throw new HttpError(400, "format");
      try {
        parseDropAddress(address, o.scope);
      } catch {
        throw new HttpError(400, "address");
      }
      // Taken before the check: a nonce works for one try, whatever its result.
      const until = book.takeNonce(nonce, wallet, now());
      let ok = false;
      try {
        ok = until !== null && ed25519.verify(base58.decode(signature), utf8(joinText({ site: o.site, wallet, address, nonce, until })), base58.decode(wallet));
      } catch {}
      if (!ok) throw new HttpError(401, "signature");
      const c = o.control();
      // An address without a key can not sign, but a program account must not get here in any way.
      if (!PublicKey.isOnCurve(base58.decode(wallet)) || (await o.excluded(s, c)).has(wallet)) throw new HttpError(403, "excluded");
      const have = book.holder(wallet);
      if (!have?.active) {
        if ((await worth(s, wallet)) < c.minHoldUsd) throw new HttpError(403, "holding");
        if (book.holders().length >= MAX_HOLDERS) throw new HttpError(503, "try again");
      }
      book.join(wallet, address, now());
      return { pass: pass(wallet), ...state(wallet) };
    }),
    "POST /v1/drops/me": on((c) => state(known(c))),
    "POST /v1/drops/leave": on((c) => (book.leave(known(c)), { connected: false })),
  }, {
    behindProxy: o.behindProxy, maxBody: 4096,
    before: (_, c) => {
      if (!limiter.allow(c.ip, "drops", o.perMinute ?? 60)) throw new HttpError(429, "slow down");
    },
  });
}
