// Who asks for tickets: a signature of the main wallet, then a short pass without cookies. Privy will replace only the signature window.
import { createHmac, timingSafeEqual } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { utf8 } from "../../packages/account/src/bytes.ts";
import { HttpError } from "./http.ts";

const DAYS = 7;
export const signInText = (site: string, wallet: string, time: number) => `${site} wants you to sign in.\n\nThis is free and moves no money.\n\nWallet: ${wallet}\nTime: ${new Date(time * 1000).toISOString()}`;

export class Sessions {
  readonly #secret: Uint8Array;
  readonly #site: string;
  constructor(secret: Uint8Array, site: string) {
    this.#secret = secret;
    this.#site = site;
  }
  #mac = (s: string) => createHmac("sha256", this.#secret).update("zqash/session/v1/" + s).digest();
  open(x: { wallet?: unknown; time?: unknown; signature?: unknown }, now: number): { token: string; until: number } {
    const { wallet, time, signature } = x;
    let ok = false;
    try {
      ok = typeof wallet === "string" && Number.isInteger(time) && Math.abs(now - (time as number)) <= 300 && typeof signature === "string" &&
        ed25519.verify(base58.decode(signature), utf8(signInText(this.#site, wallet, time as number)), base58.decode(wallet));
    } catch {}
    if (!ok) throw new HttpError(401, "signature");
    const until = now + DAYS * 86_400, body = `${wallet}.${until}`;
    return { token: `${body}.${this.#mac(body).toString("base64url")}`, until };
  }
  wallet(authorization: string | undefined, now: number): string {
    const [wallet, until, mac] = (authorization ?? "").replace(/^Bearer /, "").split(".");
    const want = this.#mac(`${wallet}.${until}`), have = Buffer.from(mac ?? "", "base64url");
    if (!wallet || have.length !== want.length || !timingSafeEqual(have, want) || Number(until) < now) throw new HttpError(401, "sign in");
    return wallet;
  }
}
