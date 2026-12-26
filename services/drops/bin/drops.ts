import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { mintOf, ZEC } from "../../../packages/account/src/index.ts";
import { FLAGS, settingsReader } from "../../admin/settings.ts";
import { HttpFeed, MAINNET_GENESIS } from "../../client/index.ts";
import { dataDir, env, loadChain, loadPool, writeAtomic } from "../../src/config.ts";
import { fault, forever, log, sleep, unix } from "../../src/log.ts";
import { SOL_MINT, TokenDesk, jupiterAccess } from "../../tiers/token.ts";
import { HoldDesk } from "../../hold/desk.ts";
import { Book, isDark } from "../book.ts";
import { readDropsControl } from "../control.ts";
import { Drops } from "../engine.ts";
import { RpcNet } from "../net.ts";
import { dropsServer } from "../server.ts";
import { jupiterBuyer } from "../swap.ts";

const { file, pool } = loadPool(), chain = loadChain(file.cluster), net = new RpcNet(chain), own = join(dataDir(), "drops"), keyPath = env("ZQASH_DROPS_KEY");
// The treasury holds the money of the owner: a missing key is an error, a new one is never made. Readable by others: we do not start.
if (statSync(keyPath).mode & 0o077) throw new Error("the treasury key must be readable by the service only: chmod 600");
const treasury = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, "utf8"))));
if (treasury.publicKey.toBase58() !== env("ZQASH_DROPS_WALLET")) throw new Error("the treasury key is of another wallet than ZQASH_DROPS_WALLET");
const secretPath = join(own, "pass.key");
if (!existsSync(secretPath)) writeAtomic(secretPath, randomBytes(32), 0o600);

const book = new Book(join(own, "drops.sqlite")), settings = settingsReader(env("ZQASH_SETTINGS"), FLAGS), shared = env("ZQASH_DROPS_DIR"), control = () => readDropsControl(join(shared, "control.json"));
const desk = new TokenDesk(chain, { mainnet: file.cluster === "mainnet", jupiter: jupiterAccess(process.env.JUPITER_API_KEY) });
const mint = (ca: string) => desk.mint(ca), price = (s: ReturnType<typeof settings>) => desk.price(s);
const hold = new HoldDesk(new HttpFeed(env("ZQASH_FEED_URL")));
const engine = new Drops({
  hold, book, net, treasury, pool, control, settings, mint, price, feed: new HttpFeed(env("ZQASH_FEED_URL")), microLamports: Number(env("ZQASH_PRIORITY", "20000")), gap: env("ZQASH_DROPS_GAP", "5-60").split("-").map(Number) as [number, number], fault,
  buyer: jupiterBuyer(mintOf(pool, ZEC), net.tables, { ...(process.env.ZQASH_JUPITER_URL && { base: process.env.ZQASH_JUPITER_URL }), ...(process.env.JUPITER_API_KEY && { key: process.env.JUPITER_API_KEY }), ...(process.env.ZQASH_JUPITER_DEXES && { dexes: process.env.ZQASH_JUPITER_DEXES }) }),
  ...(file.cluster === "mainnet" && { fair: async (lamports: bigint) => {
    const [sol, zec] = await Promise.all([SOL_MINT, mintOf(pool, ZEC).toBase58()].map((m) => desk.market(m)));
    return BigInt(Math.floor(((Number(lamports) / 1e9) * sol!) / zec! * 1e8));
  } }),
  ...(process.env.ZQASH_DROPS_DAY && file.genesis !== MAINNET_GENESIS && { day: Number(process.env.ZQASH_DROPS_DAY) }),
  ours: env("ZQASH_DROPS_OURS", "").split(",").filter(Boolean), log: (m, x) => log("drops", m, x),
});
dropsServer({
  hold, book, net, control, settings, mint, price, scope: { cluster: pool.cluster, pool: pool.pool.toBytes() }, site: env("ZQASH_SITE", "app.zqash.xyz"), secret: readFileSync(secretPath), treasury: engine.address,
  excluded: (s, c) => engine.excluded(s, c), behindProxy: process.env.ZQASH_BEHIND_PROXY === "1", perMinute: Number(env("ZQASH_DROPS_PER_MIN", "60")),
}).listen(Number(env("ZQASH_DROPS_PORT", "8732")), "127.0.0.1");
/** For the admin panel. Holders and sums are here, drop addresses are not: the panel never learns them. */
const publish = () => {
  const { note, alert, till, plan } = engine.status, holders = book.holders(), t = book.totals(), p = plan && { ...plan, weights: undefined, lines: plan.lines.slice(0, 2000).map((l) => (isDark(l.wallet) ? { ...l, wallet: "Hidden holder" } : l)) };
  writeAtomic(join(shared, "state.json"), JSON.stringify({ at: unix(), treasury: engine.address, note, alert, why: book.get("why") ?? "", till, plan: p, connected: holders.filter((h) => h.active).length, saved: book.owed(), snaps: book.freshSnaps().length, runs: book.runs(20), sent: book.payouts(50), ...t }, (_, v) => (typeof v === "bigint" ? String(v) : v)), 0o640);
};
log("drops", "started", { treasury: engine.address });
const every = Number(env("ZQASH_POLL_MS", "5000"));
await forever("drops", every, async () => {
  try {
    while (await engine.step()) {
      publish();
      await sleep(Math.min(every, 1500));
    }
  } finally {
    publish();
  }
});
