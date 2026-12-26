import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beat } from "../../admin/status.ts";
import { settingsReader } from "../../admin/settings.ts";
import { dataDir, env, loadChain, loadKey, loadPool, writeAtomic } from "../../src/config.ts";
import { log } from "../../src/log.ts";
import { HttpFeed } from "../../client/index.ts";
import { HoldDesk, supplyReader } from "../../hold/desk.ts";
import { JupiterMarket, TestMarket } from "../buy.ts";
import { TicketIssuerDesk } from "../issuer.ts";
import { loadTicketKey } from "../keys.ts";
import { tiersServer } from "../server.ts";
import { Sessions } from "../session.ts";
import { TokenDesk, jupiterAccess } from "../token.ts";

const { file, pool } = loadPool(), chain = loadChain(file.cluster), keys = env("ZQASH_TIERS_KEYS"), mainnet = file.cluster === "mainnet";
const secret = join(keys, "session.key");
if (!existsSync(secret)) writeAtomic(secret, randomBytes(32), 0o600);
const ticketKey = loadTicketKey(env("ZQASH_TICKET_KEY")), jupiter = jupiterAccess(process.env.JUPITER_API_KEY), desk = new TokenDesk(chain, { mainnet, jupiter }), feeSigner = loadKey(join(keys, "fee-signer.json"));
const market = mainnet ? new JupiterMarket(jupiter) : new TestMarket(chain, desk, loadKey(join(keys, "test-market.json")));
tiersServer({
  settings: settingsReader(env("ZQASH_SETTINGS")), chain, pool, feeSigner, market, desk, ticketKey: ticketKey.public, issuer: new TicketIssuerDesk(join(dataDir(), "tickets.sqlite"), ticketKey),
  ...(process.env.ZQASH_FEED_URL && { hold: new HoldDesk(new HttpFeed(process.env.ZQASH_FEED_URL)), supply: supplyReader(chain, pool) }),
  sessions: new Sessions(readFileSync(secret), env("ZQASH_SITE", "app.zqash.xyz")), behindProxy: process.env.ZQASH_BEHIND_PROXY === "1", perMinute: Number(env("ZQASH_TIERS_PER_MIN", "120")),
}).listen(Number(env("ZQASH_TIERS_PORT", "8730")), "127.0.0.1");
log("tiers", "started", { feeSigner: feeSigner.publicKey.toBase58() });
beat("tiers");
setInterval(() => beat("tiers"), 15_000);
