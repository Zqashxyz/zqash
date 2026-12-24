// A purchase through the real Jupiter on mainnet, simulation only: we sign and send nothing.
//   node tiers/jupiter-check.ts <mint> [mint ...]
import { VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { unbase64, view } from "../../packages/account/src/bytes.ts";
import { DEFAULTS } from "../admin/settings.ts";
import { Rpc, RpcChain } from "../client/index.ts";
import { JupiterMarket } from "./buy.ts";
import { TokenDesk, jupiterAccess, planFor } from "./token.ts";

const chain = new RpcChain(new Rpc(["https://api.mainnet.solana.com", "https://solana-rpc.publicnode.com"], { paceMs: 300 })), jupiter = jupiterAccess(process.env.JUPITER_API_KEY), desk = new TokenDesk(chain, { mainnet: true, jupiter }), market = new JupiterMarket(jupiter);
// A public wallet of a stranger with SOL: we only simulate on its behalf.
const wallet = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9", lamports = 4_000_000_000n;
for (const ca of process.argv.slice(2)) {
  const s = { ...DEFAULTS, token: { ...DEFAULTS.token, ca } }, m = await desk.mint(ca), price = await desk.price(s), had = await desk.balance(ca, wallet), b = await market.build(s, wallet, lamports, 200);
  const tx = VersionedTransaction.deserialize(unbase64(b.tx)), ata = getAssociatedTokenAddressSync(new PublicKey(ca), new PublicKey(wallet), true, new PublicKey(m.program)).toBase58();
  const r = (await chain.rpc.call("simulateTransaction", [b.tx, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [ata] } }])).value;
  if (r.err) throw new Error(JSON.stringify(r.err) + "\n" + r.logs.slice(-5).join("\n"));
  const got = view(unbase64(r.accounts[0].data[0])).getBigUint64(64, true) - had, usd = (Number(got) / 10 ** m.decimals) * price;
  if (tx.message.staticAccountKeys[0]!.toBase58() !== wallet || got < BigInt(b.minOut)) throw new Error("does not add up");
  console.log(`${ca} (${m.program.slice(0, 9)}, ${m.decimals} decimals, $${price}): for ${Number(lamports) / 1e9} SOL received ${Number(got) / 10 ** m.decimals}, that is $${usd.toFixed(2)}, price impact ${b.impactPct.toFixed(2)}%, ${r.unitsConsumed} CU, tx ${unbase64(b.tx).length} bytes; tier ${planFor(s, usd).name}`);
}
