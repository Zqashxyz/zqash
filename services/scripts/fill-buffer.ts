// Writes the program into a buffer that is already created, slowly, through several RPC nodes: public nodes drop the burst of "solana program deploy".
// Safe to repeat: only the parts that differ are sent.   ZQASH_MAINNET=yes node scripts/fill-buffer.ts <rpc,rpc> <buffer address> <authority key> <zqash.so>
import { readFileSync } from "node:fs";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { base64 } from "../../packages/account/src/index.ts";
import { Rpc, RpcChain } from "../client/index.ts";
import { sleep } from "../src/log.ts";
import { legacyTx } from "../src/tx.ts";
import { PRIORITY, readKey, say } from "./_common.ts";

const [urls, address, keyPath, so] = process.argv.slice(2);
if (!so || process.env.ZQASH_MAINNET !== "yes") throw new Error("see the top of the file");
const nodes = urls!.split(",").map((u) => new Rpc([u], { paceMs: 120 })), chain = new RpcChain(new Rpc(urls!.split(","), { paceMs: 150 })), key = readKey(keyPath!), buffer = new PublicKey(address!), code = readFileSync(so), loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"), PART = 950, HEAD = 37;
const [first] = await chain.accounts([buffer]);
if (!first || first.owner !== loader.toBase58() || first.data.length !== HEAD + code.length || !Buffer.from(first.data.subarray(5, 37)).equals(key.publicKey.toBuffer())) throw new Error("this is not our buffer for this file");
for (let round = 1; round <= 20; round++) {
  const [now] = await chain.accounts([buffer]), have = Buffer.from(now!.data).subarray(HEAD), left: number[] = [];
  for (let at = 0; at < code.length; at += PART) if (!have.subarray(at, at + PART).equals(code.subarray(at, at + PART))) left.push(at);
  say(`round ${round}: ${left.length} parts to write`);
  if (!left.length) process.exit(0);
  const bh = await chain.blockhash();
  let bad = "";
  await Promise.all(nodes.map(async (rpc, n) => {
    for (let i = n; i < left.length; i += nodes.length) {
      const at = left[i]!, bytes = code.subarray(at, at + PART), head = Buffer.alloc(16);
      head.writeUInt32LE(1, 0), head.writeUInt32LE(at, 4), head.writeBigUInt64LE(BigInt(bytes.length), 8);
      const t = legacyTx(bh, [key], [new TransactionInstruction({ programId: loader, keys: [{ pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: key.publicKey, isSigner: true, isWritable: false }], data: Buffer.concat([head, bytes]) })], 5_000, PRIORITY);
      await rpc.call("sendTransaction", [base64(t.raw), { encoding: "base64", skipPreflight: true, maxRetries: 5 }]).catch((e) => void (bad = String(e.message)));
    }
  }));
  if (bad) say("  a node refused:", bad.slice(0, 160));
  await sleep(6000);
}
process.exit(1);
