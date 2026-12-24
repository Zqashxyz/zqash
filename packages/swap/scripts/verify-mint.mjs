// ZEC check: mint over RPC, mint authority = PDA of the bridge, bridge registry on NEAR. node verify-mint.mjs
import { PublicKey } from "@solana/web3.js";
const MINT = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS";
const BRIDGE = new PublicKey("dahPEoZGXfyV58JqqH85okdHmpN8U2q8owgPUXSCPxe");
const rpc = async (url, method, params) => {
  const j = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
};
const SOL = "https://api.mainnet.solana.com", NEAR = "https://free.rpc.fastnear.com";
const near = async (contract, method, args) => {
  const r = await rpc(NEAR, "query", { request_type: "call_function", finality: "final", account_id: contract, method_name: method, args_base64: Buffer.from(JSON.stringify(args)).toString("base64") });
  return JSON.parse(Buffer.from(r.result).toString());
};
const a = (await rpc(SOL, "getAccountInfo", [MINT, { encoding: "jsonParsed" }])).value;
console.log("mint", MINT, a.data.parsed.info, "program", a.owner);
const pda = PublicKey.findProgramAddressSync([Buffer.from("authority")], BRIDGE)[0].toBase58();
console.log("authority PDA of the bridge", BRIDGE.toBase58(), pda, pda === a.data.parsed.info.mintAuthority ? "EQUALS mintAuthority" : "does NOT match");
const prog = (await rpc(SOL, "getAccountInfo", [BRIDGE.toBase58(), { encoding: "jsonParsed" }])).value;
console.log("bridge program executable", prog?.executable);
for (const [m, args] of [["get_token_id", { address: `sol:${MINT}` }], ["get_bridged_token", { address: `sol:${MINT}`, chain: "Near" }]]) {
  try { console.log("omni.bridge.near", m, JSON.stringify(await near("omni.bridge.near", m, args))); } catch (e) { console.log(m, String(e).slice(0, 300)); }
}
