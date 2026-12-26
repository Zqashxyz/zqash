// Coins inside the account worker: names, prices, what is on a fresh wallet and what can be hidden.
import { AccountLayout } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { BAG_SPACE, bagAddress, bagRules, coinLabel, coins, isFinal, limits, plainCoin, readBag, type Account, type Op, type PoolConfig } from "../../../packages/account/src/index.ts";
import type { HttpFeed, RpcChain } from "../../../services/client/index.ts";
import type { CoinFile } from "../../../services/src/coins.ts";
import type { OpView, Step } from "../protocol.ts";
import type { BagView, CoinLabel, WalletCoin } from "./types.ts";

/** From the least advanced: a joint operation is where its slower half is. */
const ORDER: Step[] = ["proof", "asking", "scheduled", "sending", "done"];
export class BagsDesk {
  readonly #o: { chain: RpcChain; feed: HttpFeed; pool: PoolConfig };
  #file: CoinFile = {};
  #at = 0;
  /** Seen on a wallet: for the time until the coin has a number. */
  #seen = new Map<string, CoinLabel>();
  constructor(o: { chain: RpcChain; feed: HttpFeed; pool: PoolConfig }) {
    this.#o = o;
  }
  /** The same file for everyone: the server does not learn which coin is ours. */
  async refresh(a: Account) {
    if ((!coins.list(a).length && !(__ORDERS__ && limits.list(a).length)) || Date.now() - this.#at < 60_000) return;
    this.#at = Date.now();
    this.#file = await this.#o.feed.file("coins").catch(() => ((this.#at = Date.now() - 50_000), this.#file));
  }
  #label(asset: number, c: { mint: Uint8Array; decimals: number }): CoinLabel {
    const mint = base58.encode(c.mint), l = this.#file[asset] ?? this.#seen.get(mint);
    return { mint, decimals: c.decimals, symbol: l?.symbol || mint.slice(0, 4), name: l?.name ?? "" };
  }
  bags = (a: Account): BagView[] =>
    coins.list(a).map(({ t22: _, ...c }) => ({ ...c, ...this.#label(c.asset, c), ...(this.#file[c.asset]?.usd !== undefined && { usd: this.#file[c.asset]!.usd! }) }))
      .sort((x, y) => worth(y) - worth(x) || x.asset - y.asset);
  /** Dollars by number, SOL is 1. */
  usd = (asset: number) => this.#file[asset]?.usd;
  /** Every coin the screens may mention: from the history and from running operations. */
  labels(a: Account): Record<number, CoinLabel> {
    const out: Record<number, CoinLabel> = {}, known = coins.known(a);
    for (const x of [...a.history, ...a.operations]) if (known[x.asset]) out[x.asset] = this.#label(x.asset, known[x.asset]!);
    return out;
  }
  /** The parts of a joint operation are not shown one by one. */
  hidden = (o: Op) => (__ORDERS__ && o.kind === "limit") || (o.kind === "hide" && !(__SUPPLY__ && o.walletIndex === undefined)) || o.kind === "take" || o.kind === "topup";
  join(a: Account, o: Op, v: OpView, view: (o: Op) => OpView): OpView {
    if ("outs" in o && o.pays) {
      const take = a.operations.find((x) => x.id === o.pays);
      if (!take) return v;
      const t = view(take), step = v.step === "cancelled" || t.step === "cancelled" ? (v.step === "done" ? "done" : "cancelled") : ORDER[Math.min(...[v, t].map((x) => Math.max(0, ORDER.indexOf(x.step))))]!;
      const { problem: _, ...rest } = v, problem = v.problem ?? t.problem;
      if (__ORDERS__ && o.kind === "fee") return { ...rest, kind: "limit", step: t.step === "cancelled" ? "cancelled" : step, asset: take.asset, amount: (take as { amount: bigint }).amount, canCancel: !isFinal(o) && v.canCancel, ...(problem && !isFinal(take) && { problem }) };
      // The coin was not sent: what came is a wallet with SOL only.
      if (step === "done" && t.step === "cancelled") return rest;
      return { ...rest, step, asset: take.asset, amount: (take as { amount: bigint }).amount, gas: o.amount, canCancel: !isFinal(o) && v.canCancel, ...(problem && { problem }) };
    }
    if (!("after" in o) || !o.after) return v;
    const parts = o.after.map((id) => a.operations.find((x) => x.id === id)!).filter((x) => x && x.state !== "cancelled"), stuck = parts.map(view).find((x) => x.problem);
    const known = Object.entries(coins.known(a));
    return {
      ...v, ...(stuck && { problem: stuck.problem! }), canCancel: v.canCancel && parts.every((c) => isFinal(c) || c.state === "planned"),
      coins: parts.map((c) => {
        const mint = "mint" in c ? c.mint! : "", l = this.#seen.get(mint), n = known.find(([, k]) => base58.encode(k.mint) === mint);
        return { ...(n ? this.#label(Number(n[0]), n[1]) : (l ?? { mint, decimals: 0, symbol: mint.slice(0, 4), name: "" })), amount: ("amount" in c && c.amount) || 0n, done: c.state === "done" };
      }),
    };
  }
  /** The node of the user is asked about the coins on this wallet. It was asked about the wallet itself a moment ago. */
  async on(a: Account, index: number): Promise<WalletCoin[]> {
    const { chain, pool } = this.#o, owner = a.walletKey(index).address, sums = new Map<string, bigint>();
    for (const t of await chain.tokenAccounts(owner)) {
      if (t.data.length < AccountLayout.span) continue;
      const d = AccountLayout.decode(t.data);
      if (d.amount) sums.set(d.mint.toBase58(), (sums.get(d.mint.toBase58()) ?? 0n) + d.amount);
    }
    const mints = [...sums.keys()].slice(0, 40), out: WalletCoin[] = [];
    if (!mints.length) return out;
    const [p, ...rest] = await chain.accounts([pool.pool, ...mints, ...mints.map((m) => bagAddress(pool, new PublicKey(m)))]), rules = bagRules(p!.data);
    const rent = (await Promise.all(BAG_SPACE.map((n) => chain.rent(n)))).reduce((x, y) => x + y, 0);
    mints.forEach((mint, i) => {
      const m = rest[i], key = new PublicKey(mint), record = readBag(rest[mints.length + i], pool), l = m && coinLabel(m.data);
      const label = { mint, decimals: m?.data[44] ?? 0, symbol: l?.symbol || mint.slice(0, 4), name: l?.name ?? "" };
      this.#seen.set(mint, label);
      out.push({ ...label, amount: sums.get(mint)!, plain: !!plainCoin(m, key), open: rules.open, others: (record && coins.known(a)[record.number]?.others.length) || 0, cost: rules.fee + (record ? 0n : BigInt(rent)) });
    });
    return out;
  }
}
const worth = (b: BagView) => (Number(b.total) / 10 ** b.decimals) * (b.usd ?? 0);
