// A trade on mainnet through Jupiter, signed by the given key. Without an amount: everything the wallet has of that token.
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base58 } from "@scure/base";

const API = "https://api.jup.ag/swap/v1", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(path, body) {
  for (let i = 0; ; i++) {
    const r = await fetch(API + path, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    if (i > 5) throw new Error(`jupiter ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    await sleep(1500 * (i + 1));
  }
}
/** Public nodes refuse the search by owner: we ask for the two possible addresses directly. */
export async function held(rpc, owner, mint) {
  const l = await rpc.getMultipleAccountsInfo([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((p) => getAssociatedTokenAddressSync(new PublicKey(mint), owner, true, p)), "confirmed");
  return l.reduce((n, a) => n + (a ? a.data.readBigUInt64LE(64) : 0n), 0n);
}
export async function trade(rpc, k, inputMint, outputMint, amount) {
  for (let i = 0; !amount && i < 20; i++) (amount = await held(rpc, k.publicKey, inputMint)) || (await sleep(1000));
  if (!amount) throw new Error("nothing to sell");
  for (let n = 0; n < 4; n++) {
    const q = await ask("/quote?" + new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: "300" }));
    const { swapTransaction, lastValidBlockHeight } = await ask("/swap", { quoteResponse: q, userPublicKey: k.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 20_000 });
    const t = VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
    t.sign([k]);
    const raw = t.serialize(), id = base58.encode(t.signatures[0]);
    for (let i = 0; ; i++, await sleep(1500)) {
      if (i % 3 === 0) await rpc.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
      const st = (await rpc.getSignatureStatuses([id]).catch(() => ({ value: [] }))).value[0];
      if (st?.err) { console.log("  the trade failed, once more", id, JSON.stringify(st.err)); break; }
      if (st && st.confirmationStatus !== "processed") return id;
      if (i > 20 && (await rpc.getBlockHeight("confirmed")) > lastValidBlockHeight + 5) break;
    }
  }
  throw new Error("the trade did not go through");
}
