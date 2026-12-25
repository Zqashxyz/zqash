// Admin panel. A separate process: Caddy exposes it as /admin.
// There is no data here that could link a user to their wallets: none of the files the admin panel reads has it.
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Transaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { base64, unbase64, type PoolConfig, type SeenEvent } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";
import { controlProblem, readDropsControl } from "../drops/control.ts";
import { readControl, type LedgerFile } from "../src/background.ts";
import { writeAtomic } from "../src/config.ts";
import { errorText } from "../src/log.ts";
import { HttpError, jsonServer, type Call } from "../tiers/http.ts";
import type { TokenDesk } from "../tiers/token.ts";
import type { Auth } from "./auth.ts";
import { poolChangeTx } from "./chain-tx.ts";
import { changes, type Journal } from "./journal.ts";
import { numbers } from "./numbers.ts";
import type { PoolHealth } from "./pool-view.ts";
import { SettingsError, checkSettings, type Settings } from "./settings.ts";
import type { Facts, Watch } from "./watch.ts";

export interface AdminOptions {
  auth: Auth;
  journal: Journal;
  watch: Watch;
  settings: () => Settings;
  settingsPath: string;
  flags?: readonly string[];
  controlPath: string;
  ledgerPath: string;
  /** shared with the drops service. Absent: there is no such service here */
  dropsDir?: string | undefined;
  chain: RpcChain;
  pool: PoolConfig;
  cluster: string;
  health: (() => Promise<PoolHealth>) & { forget?(): void };
  events: () => Promise<SeenEvent[]>;
  facts: () => Promise<Facts>;
  desk: TokenDesk;
  /** the key the tier service uses to sign the reduced fee */
  feeSigner: () => Promise<string | null>;
  pageDir: string;
  behindProxy: boolean;
  /** https: cookie over TLS only */
  secure: boolean;
}
const COOKIE = "zqash_admin", SECTIONS = ["token", "plans", "slackPct", "beta", "relay", "flags", "team", "alerts"] as const;
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const cookie = (c: Call) => new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(c.headers.cookie ?? "")?.[1];

export function adminServer(o: AdminOptions) {
  const ledger = (): LedgerFile | null => (existsSync(o.ledgerPath) ? JSON.parse(readFileSync(o.ledgerPath, "utf8")) : null);
  /** What the drops service shows: holders of the dry run and sums. It does not write drop addresses there. */
  const drops = () => {
    if (!o.dropsDir) return null;
    const path = join(o.dropsDir, "state.json");
    return { control: readDropsControl(join(o.dropsDir, "control.json")), state: existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null };
  };
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  const set = (c: Call, value: string, age: number) => c.reply.setHeader("set-cookie", `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${age}${o.secure ? "; Secure" : ""}`);
  const save = (next: Settings) => (writeAtomic(o.settingsPath, JSON.stringify(next, null, 2) + "\n", 0o640), o.settings());
  const wrap = (f: (c: Call) => unknown) => async (c: Call) => {
    try {
      return await f(c);
    } catch (e) {
      throw e instanceof SettingsError ? new HttpError(400, e.message) : e;
    }
  };
  /** We never show a single operation: only sums by group. */
  const state = async () => {
    const s = o.settings(), l = ledger(), [pool, events, feeSigner] = await Promise.all([soft(o.health()), soft(o.events()), soft(o.feeSigner())]);
    return {
      cluster: o.cluster, settings: s, flags: o.flags ?? [], pool, feeSigner, control: readControl(o.controlPath), drops: drops(),
      background: l && { heldSol: l.heldSol, feesTodaySol: l.feesTodaySol, opsToday: l.opsToday, ops: l.ops, pending: l.pending, nextAt: l.nextAt, wallets: l.wallets },
      numbers: events && numbers(events, l ?? { signatures: [], wallets: [] }, s.team),
      services: o.watch.beats(), problems: o.watch.problems, errors: o.watch.errors, telegram: { on: o.watch.telegramOn, error: o.watch.lastNotifyError }, journal: o.journal.last(),
    };
  };
  return jsonServer("admin", {
    "GET /health": () => ({ ok: true }),
    "POST /admin/api/login": (c) => {
      let token;
      try {
        token = o.auth.login(c.ip, c.body.password);
      } catch (e) {
        o.journal.add(e instanceof HttpError && e.code === 429 ? "login blocked: too many attempts" : "login failed");
        throw e;
      }
      set(c, token, 12 * 3600);
      o.journal.add("login");
      return { ok: true };
    },
    "POST /admin/api/logout": (c) => (o.auth.logout(cookie(c)), set(c, "", 0), { ok: true }),
    "GET /admin/api/state": state,
    /** One section at a time. rev: the settings the admin saw; a second tab does not overwrite the changes of another. */
    "POST /admin/api/settings": wrap(async ({ body }) => {
      const was = o.settings(), { section, value, rev } = body;
      if (!SECTIONS.includes(section)) throw new HttpError(400, "section");
      if (rev !== was.rev) throw new HttpError(409, "Settings changed in another tab. Reload.");
      const next = checkSettings({ ...was, [section]: value, rev: was.rev + 1 }, o.flags);
      if (section === "token" && next.token.ca && next.token.ca !== was.token.ca) await o.desk.mint(next.token.ca).catch(() => { throw new HttpError(400, "CA: no such token on this network"); });
      const diff = changes({ [section]: was[section as keyof Settings] }, { [section]: next[section as keyof Settings] });
      if (!diff) return { settings: was };
      const saved = save(next);
      o.journal.add("settings: " + section, diff.before[section], diff.after[section]);
      return { settings: saved };
    }),
    "POST /admin/api/background": ({ body }) => {
      const was = readControl(o.controlPath), next = { ...was, ...Object.fromEntries(Object.entries(body).filter(([k]) => k in was)) };
      const probe = o.controlPath + ".check";
      writeAtomic(probe, JSON.stringify(next), 0o600);
      // Checked by the same code that will read it: a service would take a bad value as "stop".
      if (JSON.stringify(readControl(probe)) !== JSON.stringify(next)) throw new HttpError(400, "Numbers must be 0 or more, minimum amount above 0 and not above maximum, up to 2000 a day");
      writeAtomic(o.controlPath, JSON.stringify(next, null, 2) + "\n", 0o600);
      const diff = changes(was, next);
      if (diff) o.journal.add("background operations", diff.before, diff.after);
      return { control: next };
    },
    /** Only the changed fields come. A dry run is approved by its id: the service will not run any other. */
    "POST /admin/api/drops": ({ body }) => {
      const dir = o.dropsDir;
      if (!dir) throw new HttpError(404, "not found");
      const path = join(dir, "control.json"), was = readDropsControl(path), next = { ...was, ...Object.fromEntries(Object.entries(body).filter(([k]) => k in was)) }, problem = controlProblem(next);
      if (problem) throw new HttpError(400, problem);
      if (next.approve && next.approve !== was.approve && next.approve !== drops()?.state?.plan?.id) throw new HttpError(409, "The dry run has changed. Reload and look again.");
      writeAtomic(path, JSON.stringify(next, null, 2) + "\n", 0o640);
      const diff = changes(was, next);
      if (diff) o.journal.add("drops", diff.before, diff.after);
      return { control: next };
    },
    "POST /admin/api/errors/seen": () => (o.watch.acknowledge(), { ok: true }),
    "POST /admin/api/notify/test": async () => {
      await o.watch.test().catch((e) => { throw new HttpError(400, errorText(e)); });
      return { ok: true };
    },
    "POST /admin/api/pool/prepare": wrap(async ({ body }) => {
      const p = await o.health(), signer = body.kind === "configure" ? body.feeSigner ?? p.feeSigner : p.feeSigner;
      const { tx, text } = poolChangeTx(o.pool, p, { ...body, feeSigner: signer }, await o.chain.blockhash());
      return { tx: base64(new Uint8Array(tx.serialize({ requireAllSignatures: false }))), admin: p.admin, text };
    }),
    /** We send only a change of our own pool and only with the signature of its admin. */
    "POST /admin/api/pool/send": wrap(async ({ body }) => {
      let tx: Transaction;
      try {
        tx = Transaction.from(unbase64(body.tx));
      } catch {
        throw new HttpError(400, "format");
      }
      if (!tx.verifySignatures() || !tx.instructions.some((i) => i.programId.equals(o.pool.programId))) throw new HttpError(400, "transaction");
      const signature = base58.encode(tx.signature!), before = await o.health();
      for (let i = 0; i < 60; i++) {
        await o.chain.send(new Uint8Array(tx.serialize())).catch((e) => { throw new HttpError(400, errorText(e)); });
        const s = await o.chain.status(signature);
        if (s === "failed") throw new HttpError(400, "Transaction failed");
        if (s === "ok") {
          // Nodes lag behind each other: we answer once the new state is visible.
          const look = (h: PoolHealth) => [h.feeBps, h.paused, h.feeSigner, h.bags.open, h.bags.orders, h.bags.fee, ...h.assets.flatMap((a) => [a.cap, a.minDeposit, a.fees])].join();
          for (let n = 0; n < 8; n++) {
            o.health.forget?.();
            if (look(await o.health()) !== look(before)) break;
            await new Promise((r) => setTimeout(r, 700));
          }
          o.journal.add("pool: " + String(body.text).slice(0, 200), { feeBps: before.feeBps, paused: before.paused, assets: before.assets.map((a) => ({ asset: a.asset, cap: String(a.cap), minDeposit: String(a.minDeposit) })) }, { signature });
          return { signature };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new HttpError(400, "Not confirmed. Check the network and try again.");
    }),
  }, {
    behindProxy: o.behindProxy, maxBody: 262_144,
    before: (route, c) => {
      if (route === "GET /health") return;
      // A foreign page cannot send this: a custom header needs a permission we do not give.
      if (route.startsWith("POST") && (c.headers["x-zqash-admin"] !== "1" || !/^application\/json/.test(c.headers["content-type"] ?? ""))) throw new HttpError(403, "forbidden");
      if (route !== "POST /admin/api/login") o.auth.check(cookie(c));
    },
    other: (path, r) => {
      if (path === "/admin") return r.writeHead(302, { location: "/admin/" }).end(), true;
      const name = path === "/admin/" ? "index.html" : /^\/admin\/([a-z0-9.-]+)$/.exec(path)?.[1], type = name && TYPES[extname(name)];
      if (!type || !existsSync(join(o.pageDir, name))) return false;
      r.writeHead(200, {
        "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow",
        "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      r.end(readFileSync(join(o.pageDir, name)));
      return true;
    },
  });
}
