import { readFileSync, statSync } from "node:fs";
import { settingsReader } from "../../admin/settings.ts";
import { env } from "../../src/config.ts";
import { log } from "../../src/log.ts";
import { Countries } from "../country.ts";
import { perpsServer } from "../server.ts";

const path = env("ZQASH_COUNTRIES", "/countries/countries.csv");
let have: { mark: string; list: Countries } | undefined;
/** Read again when the file changes. Without a file nobody can open anything, closing still works. */
const countries = () => {
  const s = statSync(path), mark = `${s.mtimeMs}/${s.size}`;
  if (have?.mark !== mark) have = { mark, list: new Countries(readFileSync(path, "utf8")) };
  return have.list;
};
let ready = true;
try {
  countries();
} catch {
  ready = false;
}
perpsServer({ settings: settingsReader(env("ZQASH_SETTINGS")), countries, behindProxy: process.env.ZQASH_BEHIND_PROXY === "1", ...(process.env.ZQASH_GUM && { base: process.env.ZQASH_GUM }) }).listen(Number(env("ZQASH_PERPS_PORT", "8733")), "127.0.0.1");
log("perps", "started", { countries: ready });
