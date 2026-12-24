import { base58 } from "@scure/base";
import type { SeenEvent } from "../../packages/account/src/index.ts";

export interface Totals {
  deposits: number;
  exits: number;
  internal: number;
  /** different wallets that made deposits; returns from fresh wallets cannot be told apart from them */
  depositors: number;
  /** by asset number, in smallest units */
  volume: Record<number, string>;
}
/** Real numbers: our background operations are counted separately and are not part of users.
 *  For the admin panel. Do not show users on the site in real time: comparing with the chain, anyone could tell which operations are ours. */
export function computeStats(events: SeenEvent[], own: { signatures: string[]; wallets: string[] }) {
  const mine = new Set(own.signatures), wallets = new Set(own.wallets);
  const count = (list: SeenEvent[]): Totals => {
    const v: Record<number, bigint> = {}, from = new Set<string>(), t = { deposits: 0, exits: 0, internal: 0 };
    for (const { event: e } of list) {
      if (e.type === "deposit") {
        t.deposits++;
        from.add(base58.encode(e.depositor));
      } else if (e.type === "transact") e.action === 0 ? t.internal++ : t.exits++;
      if (e.type === "deposit" || (e.type === "transact" && e.action !== 0)) v[e.asset] = (v[e.asset] ?? 0n) + e.amount;
    }
    return { ...t, depositors: from.size, volume: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) };
  };
  const ours = (x: SeenEvent) => mine.has(x.signature) || (x.event.type === "deposit" && wallets.has(base58.encode(x.event.depositor)));
  return { users: count(events.filter((x) => !ours(x))), background: count(events.filter(ours)) };
}
