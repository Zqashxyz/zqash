// Rehearsal of the program upgrade on a local node with the program that is on mainnet now. Mainnet is only read: the code, the rent, the wallet balance.
//   node scripts/upgrade-cost.ts <new mainnet zqash.so> <deployer address>
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { Rpc, type PoolFile } from "../client/index.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex } from "../../packages/account/src/index.ts";
import { sleep } from "../src/log.ts";
import { loadKey } from "../src/config.ts";

const [so, deployer] = process.argv.slice(2) as [string, string];
if (!deployer) throw new Error("see the top of the file");
const root = new URL("../", import.meta.url).pathname, run = join(root, ".run/upgrade"), MAIN = process.env.ZQASH_MAINNET_RPC ?? "https://api.mainnet.solana.com", LOCAL = "http://127.0.0.1:8899", HEAD = 45, BUFFER = 37;
rmSync(run, { recursive: true, force: true });
mkdirSync(run, { recursive: true });
const id = (JSON.parse(readFileSync(join(root, "deploy/pool.mainnet.json"), "utf8")) as PoolFile).program, authority = loadKey(join(run, "authority.json")), old = join(run, "old.so");
const cli = (...args: string[]) => {
  const r = spawnSync("solana", args, { encoding: "utf8" });
  assert.equal(r.status, 0, `solana ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
};
const main = new Rpc([MAIN], { paceMs: 500 }), local = new Rpc([LOCAL], { paceMs: 0 }), sol = (x: number) => (x / 1e9).toFixed(6) + " SOL";
cli("program", "dump", "-u", MAIN, id, old);
const was = statSync(old).size, now = statSync(so).size, more = now - was;
assert.ok(more > 0);
const node = spawn("solana-test-validator", ["--reset", "--quiet", "--ledger", join(run, "ledger"), "--mint", authority.publicKey.toBase58(), "--upgradeable-program", id, old, authority.publicKey.toBase58()], { stdio: "ignore" });
process.on("exit", () => node.kill("SIGKILL"));
for (let i = 0; !(await local.call<number>("getBlockHeight", []).then((h) => h > 3, () => false)); i++, await sleep(500)) assert.ok(i < 200, "the node did not start");
const key = join(run, "authority.json"), at = ["-u", LOCAL, "-k", key], balance = () => local.call<{ value: number }>("getBalance", [authority.publicKey.toBase58(), { commitment: "finalized" }]).then((r) => r.value), rent = (rpc: Rpc, n: number) => rpc.call<number>("getMinimumBalanceForRentExemption", [n]);
const settled = async () => (await sleep(20_000), balance());
// The wallet keeps the rent of the buffer and a little for fees, and nothing for the extension: the lamports of the buffer must pay for it.
const localBuffer = await rent(local, BUFFER + now), spare = 3_000_000;
cli("transfer", ...at, "--allow-unfunded-recipient", PublicKey.unique().toBase58(), String(((await settled()) - localBuffer - spare - 5000) / 1e9));
const b0 = await settled();
assert.ok(b0 <= localBuffer + spare, "the wallet has more than it should");
console.log(cli("program", "deploy", ...at, "--program-id", id, "--use-rpc", so));
const b2 = await settled(), check = join(run, "check.so");
cli("program", "dump", "-u", LOCAL, id, check);
assert.equal(hex(sha256(readFileSync(check))), hex(sha256(readFileSync(so))), "the code on the node is the new one");
const localExtend = (await rent(local, HEAD + now)) - (await rent(local, HEAD + was)), fees = b0 - b2 - localExtend;
assert.ok(fees > 0 && fees < 20_000_000, `fees ${fees}`);
const extend = (await rent(main, HEAD + now)) - (await rent(main, HEAD + was)), buffer = await rent(main, BUFFER + now), wallet = (await main.call<{ value: number }>("getBalance", [new PublicKey(deployer).toBase58()])).value, keep = await rent(main, 0);
console.log(`REHEARSAL on a local node, nothing was sent to mainnet
program on mainnet: ${was} bytes, sha256 ${hex(sha256(readFileSync(old)))}
new program: ${now} bytes, sha256 ${hex(sha256(readFileSync(so)))}, ${more} bytes more
upgrade on the local node: passed, the code matches
network fees without priority: ${sol(fees)}
mainnet rent of the extension, does not come back: ${sol(extend)}
mainnet rent of the buffer, comes back at the end: ${sol(buffer)}
spent for good: ${sol(extend + fees)} and priority fees
the wallet had only the rent of the buffer and ${sol(spare)}: enough, the buffer pays for the extension
needed on the wallet at the same time: ${sol(buffer + fees + keep)}
on the wallet ${deployer} now: ${sol(wallet)}
short by: ${sol(Math.max(0, buffer + fees + keep - wallet))}`);
process.exit(0);
