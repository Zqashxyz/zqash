import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpFeed } from "../../client/index.ts";
import { env, loadChain, loadPool, dataDir } from "../../src/config.ts";
import { errorText, log, sleep, unix } from "../../src/log.ts";
import { TokenDesk, jupiterAccess } from "../../tiers/token.ts";
import { Auth } from "../auth.ts";
import { Journal } from "../journal.ts";
import { cached, poolHealth } from "../pool-view.ts";
import { relayerGas } from "../relayer-gas.ts";
import { adminServer } from "../server.ts";
import { FLAGS, settingsReader } from "../settings.ts";
import { beat, report } from "../status.ts";
import { Watch, relayerLine, telegram, type Facts } from "../watch.ts";

const { file, pool } = loadPool(), chain = loadChain(file.cluster), own = join(dataDir(), "admin"), settingsPath = env("ZQASH_SETTINGS"), settings = settingsReader(settingsPath);
const backgroundDir = env("ZQASH_BACKGROUND_DIR", join(dataDir(), "background")), feed = new HttpFeed(env("ZQASH_FEED_URL")), relay = env("ZQASH_RELAY_URL"), tiers = env("ZQASH_TIERS_URL");
const { ZQASH_ALERT_BOT_TOKEN: token, ZQASH_ALERT_CHAT: chat } = process.env;
const watch = new Watch(env("ZQASH_STATUS_DIR"), join(own, "watch.json"), token && chat ? telegram(token, chat, process.env.ZQASH_ALERT_API) : null);
const desk = new TokenDesk(chain, { mainnet: file.cluster === "mainnet", jupiter: jupiterAccess(process.env.JUPITER_API_KEY) });
const health = cached(5000, () => poolHealth(chain, pool)), events = cached(15_000, () => feed.events(0));
const get = async (url: string) => (await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json()) as any;
const relayer = cached(60_000, async () => String((await get(relay + "/v1/info")).relayer));
const none = () => undefined;
/** The full look asks a heavier question, so only when the bare balance is not enough. */
async function gas(address: string, line: bigint) {
  const free = await chain.balance(address);
  return free >= line ? { free, locked: 0n, deposits: 0 } : relayerGas(chain, pool.programId, address, line, { limitMs: 20_000 });
}
/** Only from a service that is alive: an old file must not raise an alarm for ever. */
function dropsAlert(): string | undefined {
  try {
    const s = JSON.parse(readFileSync(join(process.env.ZQASH_DROPS_DIR!, "state.json"), "utf8"));
    return s.alert && unix() - s.at < 600 ? s.alert : undefined;
  } catch {
    return undefined;
  }
}
async function facts(): Promise<Facts> {
  const s = settings(), drops = dropsAlert(), balance = (a?: string) => (a ? chain.balance(a).catch(none) : undefined);
  const [p, i, r, f, priceError] = await Promise.all([
    health().catch(() => null), feed.index().catch(() => null), relayer().then((a) => gas(a, relayerLine(s))).catch(none), balance(process.env.ZQASH_FILLER_ADDRESS),
    s.token.ca ? desk.price(s).then(none, errorText) : undefined,
  ]);
  return { now: unix(), settings: s, beats: watch.beats(), expected: env("ZQASH_WATCH", "tiers").split(","), pool: p, feedRoot: i && BigInt(i.rootSeq), balances: { ...(r !== undefined && { relayer: r }), ...(f !== undefined && { filler: f }) }, ...(priceError && { priceError }), ...(drops && { dropsAlert: drops }) };
}
const passwordPath = env("ZQASH_ADMIN_PASSWORD_FILE");
if (!existsSync(passwordPath)) log("admin", "no password set: node password.mjs <file>, sign-in is closed");
adminServer({
  auth: new Auth(passwordPath), journal: new Journal(join(own, "journal.jsonl")), watch, settings, settingsPath, flags: FLAGS, controlPath: join(backgroundDir, "control.json"), ledgerPath: join(backgroundDir, "ledger.json"), dropsDir: process.env.ZQASH_DROPS_DIR,
  chain, pool, cluster: file.cluster, health, events, facts, desk, feeSigner: async () => String((await get(tiers + "/v1/config")).feeSigner),
  pageDir: env("ZQASH_ADMIN_PAGE", new URL("../page", import.meta.url).pathname), behindProxy: process.env.ZQASH_BEHIND_PROXY === "1", secure: process.env.ZQASH_INSECURE_COOKIE !== "1",
}).listen(Number(env("ZQASH_ADMIN_PORT", "8731")), "127.0.0.1");
log("admin", "started", { telegram: watch.telegramOn });
for (;;) {
  await watch.step(await facts()).then(() => beat("admin"), (e) => report("admin", "check failed", errorText(e)));
  await sleep(Number(env("ZQASH_WATCH_MS", "30000")));
}
