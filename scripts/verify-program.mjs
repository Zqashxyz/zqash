// Compares the local build with the program that is really on chain. Needs only Node, reads one public RPC node.
//   node scripts/verify-program.mjs mainnet | devnet
//   node scripts/verify-program.mjs [path to zqash.so] [program address] [rpc]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const args = process.argv.slice(2), net = args[0] === "mainnet" || args[0] === "devnet" ? args.shift() : "devnet", main = net === "mainnet";
const pool = JSON.parse(readFileSync(new URL(`services/deploy/pool.${net}.json`, root), "utf8"));
const file = args[0] ?? new URL(`program/target/${main ? "mainnet" : "deploy"}/zqash.so`, root);
const program = args[1] ?? pool.program;
const rpc = args[2] ?? (main ? "https://solana-rpc.publicnode.com" : "https://api.devnet.solana.com");

const account = async (address, encoding) => {
  const r = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding, commitment: "finalized" }] }),
  });
  const j = await r.json();
  if (!j.result?.value) throw new Error(`no account ${address}: ${JSON.stringify(j.error ?? null)}`);
  return j.result.value;
};
const sha = (b) => createHash("sha256").update(b).digest("hex");

const local = readFileSync(file);
const { programData } = (await account(program, "jsonParsed")).data.parsed.info;
// Loader header of the program data account: 4 bytes of type, 8 bytes of slot, 33 bytes of upgrade authority.
const chain = Buffer.from((await account(programData, "base64")).data[0], "base64").subarray(45);
// The account may be longer than the program, the rest is zeros.
const same = chain.length >= local.length && chain.subarray(local.length).every((b) => b === 0);
const code = same ? chain.subarray(0, local.length) : chain;

console.log(`program   ${program}`);
console.log(`data      ${programData}`);
console.log(`local     ${sha(local)}  ${local.length} bytes`);
console.log(`on chain  ${sha(code)}  ${code.length} bytes`);
const ok = sha(local) === sha(code);
console.log(ok ? "MATCH" : "DIFFERENT");
process.exit(ok ? 0 : 1);
