// Dark orders inside the account worker: the list for the screens and the state of the pool they wait for.
import { limits, ordersOpen, poolRoom, type Account, type PoolConfig } from "../../../packages/account/src/index.ts";
import type { RpcChain } from "../../../services/client/index.ts";
import type { Market, OrderView } from "./types.ts";

export class OrdersDesk {
  readonly #o: { chain: RpcChain; pool: PoolConfig };
  #at = 0;
  market?: Market;
  constructor(o: { chain: RpcChain; pool: PoolConfig }) {
    this.#o = o;
  }
  /** The account of the pool, the same for everyone. */
  async refresh(needed: boolean) {
    if (!needed || Date.now() - this.#at < 30_000) return;
    this.#at = Date.now();
    const [p] = await this.#o.chain.accounts([this.#o.pool.pool]).catch(() => [null]);
    if (p) this.market = { open: ordersOpen(p.data), room: poolRoom(p.data) };
    else this.#at = Date.now() - 22_000;
  }
  list = (a: Account): OrderView[] =>
    limits.list(a).map((o) => ({
      id: o.nf1, asset: o.asset, amount: o.amount, deadline: o.deadline, time: o.time, state: o.state, cancelling: o.cancelling, ...(o.back !== undefined && { back: o.back }),
      parts: o.parts.map((p) => ({ amount: p.amount, minOut: p.minOut, ...(p.got !== undefined && { got: p.got }), ...(p.signature && { signature: p.signature }) })),
    }));
}
