// Stop button and numbers from the console. The admin panel writes and reads the same files.
//   ctl start | stop | set '{"opsPerDay":48}' | status | stats
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpFeed } from "../../client/index.ts";
import { readControl } from "../background.ts";
import { dataDir, env, writeAtomic } from "../config.ts";
import { computeStats } from "../stats.ts";

const own = join(dataDir(), "background"), control = env("ZQASH_BACKGROUND_CONTROL", join(own, "control.json")), ledger = join(own, "ledger.json");
const [cmd, arg] = process.argv.slice(2), mine = existsSync(ledger) ? JSON.parse(readFileSync(ledger, "utf8")) : { signatures: [], wallets: [] };
if (cmd === "start" || cmd === "stop" || cmd === "set") {
  const next = { ...readControl(control), ...(cmd === "set" ? JSON.parse(arg ?? "{}") : { enabled: cmd === "start" }) };
  writeAtomic(control, JSON.stringify(next, null, 2) + "\n", 0o600);
  console.log(JSON.stringify(readControl(control), null, 2));
} else if (cmd === "stats") console.log(JSON.stringify(computeStats(await new HttpFeed(env("ZQASH_FEED_URL")).events(0), mine), null, 2));
else {
  const { signatures, ...rest } = mine;
  console.log(JSON.stringify({ control: readControl(control), ledger: rest }, null, 2));
}
