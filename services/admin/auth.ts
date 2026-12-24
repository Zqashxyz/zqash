// Admin sign-in: password under scrypt, attempt limit, sessions in memory only.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeAtomic } from "../src/config.ts";
import { HttpError } from "../tiers/http.ts";

const N = 2 ** 17, HOUR = 3600;
const derive = (password: string, salt: Buffer) => scryptSync(password.normalize("NFKC"), salt, 32, { N, r: 8, p: 1, maxmem: 256 << 20 });
export function writePassword(path: string, password: string) {
  if (password.length < 14) throw new Error("password: 14 characters or more");
  const salt = randomBytes(16);
  writeAtomic(path, JSON.stringify({ salt: salt.toString("base64"), hash: derive(password, salt).toString("base64") }) + "\n", 0o600);
}
const id = (token: string) => createHash("sha256").update(token).digest("hex");

export class Auth {
  readonly #path: string;
  readonly #now: () => number;
  #sessions = new Map<string, { until: number; idle: number }>();
  #fails = new Map<string, number[]>();
  constructor(path: string, now = () => Math.floor(Date.now() / 1000)) {
    this.#path = path;
    this.#now = now;
  }
  /** 5 failures from one address or 30 from all in 15 minutes: wait. The right password is not accepted during this time either. */
  #blocked(who: string, max: number) {
    const from = this.#now() - 900, list = (this.#fails.get(who) ?? []).filter((t) => t > from);
    list.length ? this.#fails.set(who, list) : this.#fails.delete(who);
    return list.length >= max;
  }
  login(ip: string, password: unknown): string {
    if (this.#blocked(ip, 5) || this.#blocked("*", 30)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.");
    // The failure is recorded before the check: parallel attempts do not get around the limit.
    for (const who of [ip, "*"]) this.#fails.set(who, [...(this.#fails.get(who) ?? []), this.#now()]);
    let ok = false;
    if (existsSync(this.#path) && typeof password === "string" && password.length <= 200) {
      const { salt, hash } = JSON.parse(readFileSync(this.#path, "utf8"));
      ok = timingSafeEqual(derive(password, Buffer.from(salt, "base64")), Buffer.from(hash, "base64"));
    }
    if (!ok) throw new HttpError(401, "Wrong password");
    this.#fails.delete(ip);
    const token = randomBytes(32).toString("base64url");
    this.#sessions.set(id(token), { until: this.#now() + 12 * HOUR, idle: this.#now() + 2 * HOUR });
    return token;
  }
  check(token: string | undefined) {
    const s = token && this.#sessions.get(id(token)), now = this.#now();
    if (!s || s.until < now || s.idle < now) throw new HttpError(401, "Sign in");
    s.idle = now + 2 * HOUR;
  }
  logout(token: string | undefined) {
    if (token) this.#sessions.delete(id(token));
  }
  logoutAll = () => this.#sessions.clear();
}
