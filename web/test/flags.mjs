// Hidden updates do not leak: builds the site in every combination of flags and looks for the words of the updates that are off.
// Build it the way it is released: VITE_LOGIN=privy VITE_PRIVY_APP_ID=<id>.
//   node test/flags.mjs <empty folder for builds>
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) throw new Error("see the top of the file");
/** Screens, texts, internal names, instructions and seeds. */
const WORDS = {
  bags: /\bbags?\b|bag_vault|ZQBAG|take out|take-confirm|unsold|coins-off|no-gas|coin hidden|hidden coin|transact\/v2|takeOut|hideAndReturn|coinsOn|topup|takeFee|coinCursor|knownCoins|coins\.json|\bhid\b/gi,
  perps: /\bperps?\b|dark.?perp|gum\.ag|gum balance|\bgum:|leverage|liquidat|go long|go short|perps[A-Z]|cross_margin|lite-api\.jup\.ag\/swap\/v1\/quote|stopped:"Nothing/gi,
  supply: /dark.?supply|hold\/v1|hidden\/(tickets|claim)|supplyBalance|hideTokens|hidden tier|zqash_hold|darkCursor|v1\/supply/gi,
  orders: /dark.?order|hidden.?order|stop.?loss|take.?profit|limit order|price target|bag_order|zqash\/(limit|target|cancel)|limit\/cancel|orders\.json|order\/(share|cancel)|(place|cancel)Order|order(Fee|Min)\b|limitCursor|cancelling|orders-(off|full)|order-terms|set price|at a price|order placed|order sold|order returned|solUsd|\bunsold:/gi,
};
/** The same words inside the libraries of Privy, in their own files: a dictionary of passwords, contracts of other networks, WebAuthn. They are on the site already, and so is one class of hidden bags in the common styles. */
const LIBRARY = [[/SetWalletPasswordForm/, /\bunsoiled\.unsold\.unsolved\b|\.leverage\./g], [/accessKey|resolveError/, /`topup`/gi], [/TmmfScreen/, /\.placeOrder\(\w+\)/g], [/\/esm-/, /cancelling existing WebAuthn API call/gi], [/\/main-[^/]+\.css$/, /\.bag-n\b/g]];
const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
let bad = 0;
for (const [name, drops, bags, orders, supply, perps] of [["none", "0", "0", "0", "0", "0"], ["drops", "1", "0", "0", "0", "0"], ["bags", "0", "1", "0", "0", "0"], ["drops-bags", "1", "1", "0", "0", "0"], ["orders-alone", "0", "0", "1", "0", "0"], ["no-supply", "1", "1", "1", "0", "0"], ["supply-alone", "0", "0", "0", "1", "0"], ["no-perps", "1", "1", "1", "1", "0"], ["perps-no-supply", "1", "1", "1", "0", "1"], ["all", "1", "1", "1", "1", "1"]]) {
  const dir = join(out, name), r = spawnSync("npx", ["vite", "build", "--outDir", dir, "--emptyOutDir"], { encoding: "utf8", env: { ...process.env, VITE_NETWORK: "mainnet", VITE_DROPS: drops, VITE_BAGS: bags, VITE_ORDERS: orders, VITE_SUPPLY: supply, VITE_PERPS: perps } });
  if (r.status) throw new Error(r.stderr.slice(-2000));
  const list = files(dir), names = list.filter((f) => /bags?|orders?/i.test(f.slice(dir.length)));
  for (const [update, re] of Object.entries(WORDS)) {
    const on = update === "perps" ? perps === "1" : bags === "1" && (update === "bags" || (update === "supply" ? supply : orders) === "1"), found = [];
    for (const f of list) {
      const t = LIBRARY.reduce((x, [name, own]) => (name.test(f) ? x.replace(own, "") : x), readFileSync(f).toString("latin1"));
      for (const m of t.matchAll(re)) found.push(`${f.slice(dir.length)}: …${t.slice(Math.max(0, m.index - 30), m.index + 40).replace(/[^\x20-\x7e]/g, ".")}…`);
    }
    if (!on) bad += found.length + (update === "supply" ? list.filter((f) => /hold|supply/i.test(f.slice(dir.length))) : update === "perps" ? list.filter((f) => /\bperps?\b/i.test(f.slice(dir.length))) : names).length;
    console.log(`VITE_DROPS=${drops} VITE_BAGS=${bags} VITE_ORDERS=${orders} VITE_SUPPLY=${supply} VITE_PERPS=${perps}: words of ${update} ${found.length}${on ? " (it is on)" : ""}, in ${list.length} files${on ? "" : found.slice(0, 40).map((x) => "\n    " + x).join("")}`);
  }
}
console.log(bad ? "LEAKS: " + bad : "NO LEAKS");
process.exit(bad ? 1 : 0);
