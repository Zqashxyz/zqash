// Filler of ZEC to SOL orders. It has no state of its own: open orders are visible in the pool data, and the network decides whether an order is closed.
// An order is filled or refunded by one transaction and closed in the same one, so it cannot be paid twice.
// Any swap failure leaves the ZEC in the order. Deadline passed: we return it to the user account ourselves.
import { ComputeBudgetProgram, Keypair, PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { SOL, hex, vaultAddress, type SeenEvent, type Statement } from "../../packages/account/src/index.ts";
import { SwapError, decodeOrder, orderAddresses, refundIx, type FillOrder, type OrderProgram } from "../../packages/swap/src/index.ts";
import { poolConfig, type PoolFile, type RpcChain } from "../client/index.ts";
import type { Exchange } from "./exchange.ts";
import { errorText, fault, log, unix } from "./log.ts";
import { deliver, legacyTx } from "./tx.ts";

type Terms = NonNullable<Statement["order"]>["terms"];
interface Open {
  nf1: Uint8Array;
  asset: number;
  terms: Terms;
  tries: number;
  /** failed on chain: every such attempt costs a fee */
  failed: number;
  notBefore: number;
  /** last waiting reason: the same one is not logged twice */
  reason?: string;
}
export interface FillerOptions {
  chain: RpcChain;
  key: Keypair;
  pool: PoolFile;
  feed: { events(from: number): Promise<SeenEvent[]> };
  exchange: Exchange;
  parallel?: number;
}
const MAX_FAILED = 5;
export class Filler {
  readonly #o: Required<FillerOptions>;
  #cursor = 0;
  #open = new Map<string, Open>();
  #running = new Map<string, Promise<void>>();
  /** Jupiter asked to wait: refunds go on, swaps stand still. */
  #pausedUntil = 0;
  #checked = false;
  constructor(o: FillerOptions) {
    this.#o = { parallel: 4, ...o };
  }
  get open() {
    return this.#open.size;
  }
  idle = () => Promise.all(this.#running.values());

  /** Starts everything that is due. Does not wait for the end: one stuck order does not hold the rest. */
  async step() {
    const { chain, pool, parallel } = this.#o;
    if (!this.#checked) {
      if ((await chain.rpc.call<string>("getGenesisHash")) !== pool.genesis) throw new Error("the node is from another network");
      this.#checked = true;
    }
    // Pool data is unavailable: known orders are still filled and refunded.
    const down = await this.#read().then(() => null, (e: unknown) => e);
    // Those with the closest deadline go ahead.
    const list = [...this.#open].sort(([, a], [, b]) => (a.terms.deadline < b.terms.deadline ? -1 : 1));
    for (const [k, o] of list) {
      if (this.#running.size >= parallel) break;
      if (this.#running.has(k) || o.notBefore > unix()) continue;
      const p = this.#handle(k, o)
        .catch((e) => {
          if (e instanceof SwapError && e.kind === "limited") this.#pausedUntil = unix() + Math.max(5, e.wait);
          const error = errorText(e);
          if (error !== o.reason) log("filler", "order waits, retrying", { reason: e instanceof SwapError ? e.kind : "error", error });
          o.reason = error;
        })
        .finally(() => {
          // 5, 10, 20, then every 30 seconds.
          o.notBefore = unix() + Math.min(30, 5 * 2 ** o.tries++);
          this.#running.delete(k);
        });
      this.#running.set(k, p);
    }
    if (down) throw down;
  }
  async #read() {
    const list = await this.#o.feed.events(this.#cursor);
    for (const { event: e } of list) {
      if (e.type === "transact" && e.order) this.#open.set(hex(e.nf1), { nf1: e.nf1, asset: e.asset, terms: e.order.terms, tries: 0, failed: 0, notBefore: 0 });
      if (e.type === "settled" || e.type === "refunded") this.#open.delete(hex(e.nf1));
    }
    this.#cursor += list.length;
  }
  async #handle(k: string, o: Open) {
    const { chain, key, pool: file, exchange } = this.#o, { nf1, asset, terms: t } = o, pool = poolConfig(file), me = key.publicKey;
    const program: OrderProgram = { programId: pool.programId, takeTag: 11, settleTag: 12, refundTag: 13 };
    const [a] = await chain.accounts([orderAddresses(pool.programId, nf1).order]);
    const order = a && a.owner === file.program ? decodeOrder(a.data) : null;
    // Already closed, the event has just not arrived yet.
    if (!order) return;
    const extra = [pool.pool, pool.tree].map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })), solVault = vaultAddress(pool, SOL), now = BigInt(unix());
    if (now > t.deadline) {
      // The network clock is slightly behind ours.
      if (now <= t.deadline + 3n) return void (o.tries = 0);
      const ix = refundIx(program, { nullifier: nf1, vault: vaultAddress(pool, asset), rentPayer: order.rentPayer, extra });
      const tx = legacyTx(await chain.blockhash(), [key], [ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 }), ix]);
      const s = await deliver(chain, tx);
      return log("filler", "order refunded to the pool", { result: s, signature: tx.signature });
    }
    // Close to the deadline we do not start a swap; a postponed retry must not delay the refund.
    if (now > t.deadline - 20n) return void (o.tries = 0);
    if (o.failed >= MAX_FAILED || unix() < this.#pausedUntil) return;
    const fill: FillOrder = { nullifier: nf1, amountIn: t.amountIn, minOut: t.minOut, recipient: t.outKind ? solVault : new PublicKey(t.recipient), rentPayer: order.rentPayer };
    if ((await chain.balance(me.toBase58())) < exchange.needs(fill)) return log("filler", "the filler is low on SOL: top it up, otherwise the order is refunded at its deadline");
    const bh = await chain.blockhash();
    const tx = await exchange.build({ program, order: fill, filler: me, mint: pool.mints[asset - 2]!, solVault, blockhash: bh.blockhash, extra });
    tx.sign([key]);
    const signed = { raw: tx.serialize(), signature: base58.encode(tx.signatures[0]!), last: bh.lastValidBlockHeight };
    fault("filler:signed");
    // A dry run on the node is free: a moved rate is filtered out here.
    await chain.send(signed.raw);
    fault("filler:sent");
    const s = await deliver(chain, signed);
    if (s === "failed") o.failed++;
    fault("filler:landed");
    log("filler", s === "ok" ? "order filled" : "fill did not go through", { exchange: exchange.name, result: s, signature: signed.signature });
  }
}
