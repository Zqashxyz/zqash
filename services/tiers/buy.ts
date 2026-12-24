// Buying the token with SOL. The server only builds the transaction, the user wallet signs it.
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { base64 } from "../../packages/account/src/bytes.ts";
import type { Settings } from "../admin/settings.ts";
import type { RpcChain } from "../client/index.ts";
import { Refused } from "./cosign.ts";
import { SOL_MINT, jupiter, type JupiterAccess, type TokenDesk } from "./token.ts";

export interface BuyQuote {
  /** in the smallest units of the token */
  out: string;
  minOut: string;
  impactPct: number;
}
export interface BuyTx extends BuyQuote {
  /** base64, without the buyer signature */
  tx: string;
  lastValidBlockHeight: number;
}
export interface Market {
  quote(s: Settings, lamports: bigint, slippageBps: number): Promise<BuyQuote>;
  build(s: Settings, wallet: string, lamports: bigint, slippageBps: number): Promise<BuyTx>;
}
export class JupiterMarket implements Market {
  readonly #j: JupiterAccess;
  constructor(j: JupiterAccess) {
    this.#j = j;
  }
  #ask = (s: Settings, lamports: bigint, slippageBps: number) =>
    jupiter(this.#j, "/swap/v1/quote?" + new URLSearchParams({ inputMint: SOL_MINT, outputMint: s.token.ca, amount: String(lamports), slippageBps: String(slippageBps), restrictIntermediateTokens: "true" }));
  #short = (q: any): BuyQuote => ({ out: String(q.outAmount), minOut: String(q.otherAmountThreshold), impactPct: Math.abs(Number(q.priceImpactPct)) * 100 });
  async quote(s: Settings, lamports: bigint, slippageBps: number) {
    return this.#short(await this.#ask(s, lamports, slippageBps));
  }
  async build(s: Settings, wallet: string, lamports: bigint, slippageBps: number) {
    const q = await this.#ask(s, lamports, slippageBps);
    const r = await jupiter(this.#j, "/swap/v1/swap", {
      quoteResponse: q, userPublicKey: wallet, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 1_000_000, priorityLevel: "high" } },
    });
    if (r.simulationError) throw new Refused(/insufficient|0x1\b/i.test(JSON.stringify(r.simulationError)) ? "not enough SOL" : "swap would fail, try again");
    return { ...this.#short(q), tx: r.swapTransaction as string, lastValidBlockHeight: Number(r.lastValidBlockHeight) };
  }
}
/** Where there is no Jupiter: we sell the test token from our own wallet at the rate from the admin panel. */
export class TestMarket implements Market {
  readonly #chain: RpcChain;
  readonly #desk: TokenDesk;
  readonly #seller: Keypair;
  constructor(chain: RpcChain, desk: TokenDesk, seller: Keypair) {
    this.#chain = chain;
    this.#desk = desk;
    this.#seller = seller;
  }
  async quote(s: Settings, lamports: bigint, slippageBps: number) {
    const { decimals } = await this.#desk.mint(s.token.ca), out = BigInt(Math.floor((Number(lamports) / 1e9) * ((await this.#desk.solPrice(s)) / (await this.#desk.price(s))) * 10 ** decimals));
    return { out: String(out), minOut: String((out * BigInt(10_000 - slippageBps)) / 10_000n), impactPct: 0 };
  }
  async build(s: Settings, wallet: string, lamports: bigint, slippageBps: number) {
    const q = await this.quote(s, lamports, slippageBps), m = await this.#desk.mint(s.token.ca), mint = new PublicKey(s.token.ca), to = new PublicKey(wallet), program = new PublicKey(m.program), seller = this.#seller.publicKey;
    const ata = (o: PublicKey) => getAssociatedTokenAddressSync(mint, o, true, program), bh = await this.#chain.blockhash();
    const t = new Transaction({ feePayer: to, ...bh }).add(
      SystemProgram.transfer({ fromPubkey: to, toPubkey: seller, lamports }),
      createAssociatedTokenAccountIdempotentInstruction(to, ata(to), to, mint, program),
      createTransferCheckedInstruction(ata(seller), mint, ata(to), seller, BigInt(q.out), m.decimals, [], program),
    );
    t.partialSign(this.#seller);
    return { ...q, tx: base64(new Uint8Array(t.serialize({ requireAllSignatures: false }))), lastValidBlockHeight: bh.lastValidBlockHeight };
  }
}
