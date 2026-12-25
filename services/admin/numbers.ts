// Real numbers from the blockchain. Our background operations and our tests are counted separately and are not part of users.
// For the admin panel only: next to the chain these numbers would reveal which operations are ours.
import { base58 } from "@scure/base";
import type { SeenEvent } from "../../packages/account/src/index.ts";

export interface Group {
  /** Wallets that made deposits themselves. Fresh wallets that returned money are not counted here. */
  wallets: number;
  deposits: number;
  returns: number;
  exits: number;
  /** ZEC swap orders */
  swaps: number;
  internal: number;
  /** by asset number, smallest units */
  depositVolume: Record<number, string>;
  exitVolume: Record<number, string>;
  fees: Record<number, string>;
}
export interface Ours {
  signatures: string[];
  wallets: string[];
  /** pool operations up to and including this number are ours too */
  until?: number;
}
export function numbers(events: SeenEvent[], background: Ours, team: Ours): { users: Group; background: Group; team: Group } {
  const groups = [background, team].map((o) => ({ signatures: new Set(o.signatures), wallets: new Set(o.wallets) })), lists: SeenEvent[][] = [[], [], []];
  // A fresh wallet receives from the pool before it ever pays in. The main wallet does the opposite.
  const paid = new Set<string>(), returned = new Set<string>(), nfOwner = new Map<string, number>();
  for (const x of events) {
    const e = x.event;
    let g = groups.findIndex((o) => o.signatures.has(x.signature) || (e.type === "deposit" && o.wallets.has(base58.encode(e.depositor))));
    if (g < 0 && "rootSeq" in e && e.rootSeq <= BigInt(team.until ?? 0)) g = 1;
    if (e.type === "deposit" && paid.has(base58.encode(e.depositor))) returned.add(x.signature);
    if (e.type === "transact") {
      if (e.action === 1) paid.add(base58.encode(e.recipient));
      if (e.order?.terms.outKind === 0) paid.add(base58.encode(e.order.terms.recipient));
      nfOwner.set(String(e.nf1), g);
    } else if (e.type !== "deposit") g = nfOwner.get(String(e.nf1)) ?? g;
    lists[g < 0 ? 2 : g]!.push(x);
  }
  const count = (list: SeenEvent[]): Group => {
    const sums = { depositVolume: {} as Record<number, bigint>, exitVolume: {} as Record<number, bigint>, fees: {} as Record<number, bigint> }, from = new Set<string>();
    const n = { deposits: 0, returns: 0, exits: 0, swaps: 0, internal: 0 }, add = (m: Record<number, bigint>, k: number, v: bigint) => void (m[k] = (m[k] ?? 0n) + v);
    for (const { event: e, signature } of list) {
      if (e.type === "deposit") {
        // The fee for a coin is in SOL.
        add(sums.fees, e.asset < 256 ? e.asset : 1, e.fee);
        if (returned.has(signature)) n.returns++;
        else {
          n.deposits++;
          from.add(base58.encode(e.depositor));
          add(sums.depositVolume, e.asset, e.amount);
        }
      } else if (e.type === "transact") {
        if (e.action === 0) n.internal++;
        else {
          e.action === 2 ? n.swaps++ : n.exits++;
          add(sums.exitVolume, e.asset, e.amount);
        }
      }
    }
    const text = (m: Record<number, bigint>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, String(v)]));
    return { wallets: from.size, ...n, depositVolume: text(sums.depositVolume), exitVolume: text(sums.exitVolume), fees: text(sums.fees) };
  };
  return { background: count(lists[0]!), team: count(lists[1]!), users: count(lists[2]!) };
}
