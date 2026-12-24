import { join } from "node:path";
import { relayFees, settingsReader } from "../../admin/settings.ts";
import { TicketGate } from "../../tiers/gate.ts";
import { loadTicketKey } from "../../tiers/keys.ts";
import { dataDir, env, fees, loadChain, loadKey, loadPool } from "../config.ts";
import { forever, log } from "../log.ts";
import { RelayDb } from "../relay-db.ts";
import { relayServer } from "../relay-http.ts";
import { Relayer } from "../relayer.ts";
import { loadWasm } from "../wasm.ts";

const { file, pool } = loadPool(), key = loadKey(env("ZQASH_RELAYER_KEY")), wasm = await loadWasm();
const chain = loadChain(file.cluster), db = new RelayDb(join(dataDir(), "relay.sqlite"));
// The admin panel changes the fee and the maximum delay without a restart. No settings file: numbers from the environment.
const settings = process.env.ZQASH_SETTINGS ? settingsReader(process.env.ZQASH_SETTINGS) : null, tickets = process.env.ZQASH_TICKET_KEY;
const rules = {
  pool, relayer: key.publicKey, params: file.params, verify: wasm.verify,
  get fees() { return settings ? relayFees(settings()) : fees(); },
  get maxDelay() { return settings ? settings().relay.maxDelayMin * 60 : Number(env("ZQASH_MAX_DELAY", "86400")); },
};
const relayer = new Relayer({
  chain,
  db,
  key,
  rules,
  parallel: Number(env("ZQASH_PARALLEL", "2")),
  microLamports: Number(env("ZQASH_PRIORITY", "0")),
});
const gate = tickets ? new TicketGate({ path: join(dataDir(), "spent-tickets.sqlite"), key: loadTicketKey(tickets), chain, pool, jobs: db }) : null;
relayServer(gate ? gate.wrap(relayer) : relayer, { ...(gate && { routes: { "POST /v1/ticket/return": gate.giveBack } }), behindProxy: process.env.ZQASH_BEHIND_PROXY === "1", submits: Number(env("ZQASH_SUBMITS_PER_MIN", "20")), reads: Number(env("ZQASH_READS_PER_MIN", "240")) })
  .listen(Number(env("ZQASH_RELAY_PORT", "8710")), "127.0.0.1");
log("relayer", "started", { address: relayer.address });
let ready = false;
await forever("relayer", 1000, async () => {
  if (!ready) await relayer.prepare();
  ready = true;
  await relayer.step();
});
