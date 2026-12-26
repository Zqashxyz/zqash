// Only for the copy of mainnet, where Jupiter does not exist: stands for the purchase. The holder gives the coin, the buyer gives the SOL.
//   node scripts/supply-give.ts <local rpc> <holder key> <buyer key> <tokens> <SOL>
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Rpc, RpcChain } from "../client/index.ts";
import { readKey, send } from "./_common.ts";

const [url, from, to, tokens, sol] = process.argv.slice(2);
if (!sol || !url!.startsWith("http://127.0.0.1:")) throw new Error("only a local node, see the top of the file");
const a = readKey(from!), b = readKey(to!), coin = new PublicKey("67xChm6KNRBuWXrW74Xarp3VayzYgC4x2Eiug9qpump"), of = (k: PublicKey) => getAssociatedTokenAddressSync(coin, k, true, TOKEN_2022_PROGRAM_ID);
await send(new RpcChain(new Rpc([url!], { paceMs: 0 })), "instead of a purchase", [b, a], [
  createAssociatedTokenAccountIdempotentInstruction(b.publicKey, of(b.publicKey), b.publicKey, coin, TOKEN_2022_PROGRAM_ID),
  createTransferCheckedInstruction(of(a.publicKey), coin, of(b.publicKey), a.publicKey, BigInt(Math.round(Number(tokens) * 1e6)), 6, [], TOKEN_2022_PROGRAM_ID),
  SystemProgram.transfer({ fromPubkey: b.publicKey, toPubkey: a.publicKey, lamports: Math.round(Number(sol) * 1e9) }),
]);
process.exit(0);
