// How much SOL the relayer really has. While an operation runs, most of its wallet sits in the rent deposit of the proof buffer
// and comes back in the last transaction, so the bare balance looks like a shortage every time somebody withdraws.
import type { PublicKey } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { utf8 } from "../../packages/account/src/index.ts";
import type { RpcChain } from "../client/index.ts";

export interface RelayerGas {
  /** lamports on the wallet right now */
  free: bigint;
  /** lamports in the buffers of running operations; null: the nodes did not say */
  locked: bigint | null;
  /** how many buffers are open */
  deposits: number;
}
export const gasState = (g: RelayerGas, line: bigint): "ok" | "low" | "unknown" => (g.free + (g.locked ?? 0n) >= line ? "ok" : g.locked === null ? "unknown" : "low");

/** One look. The wallet and the buffers come in ONE answer, from one slot: a deposit cannot be counted twice or lost on its way back. */
async function look(chain: RpcChain, program: string, relayer: string): Promise<RelayerGas> {
  const list = await chain.rpc.call<{ pubkey: string }[]>("getProgramAccounts", [program, {
    commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 },
    filters: [{ memcmp: { offset: 0, bytes: base58.encode(utf8("ZQPROOF1")) } }, { memcmp: { offset: 8, bytes: relayer } }],
  }]);
  const [me, ...all] = await chain.accounts([relayer, ...list.slice(0, 20).map((x) => x.pubkey)]), open = all.filter((a) => a?.owner === program);
  return { free: me?.lamports ?? 0n, locked: open.reduce((s, a) => s + a!.lamports, 0n), deposits: open.length };
}
/** The client itself waits longer and longer while a node is silent. Here there is an end to it. */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, no) => (t = setTimeout(() => no(new Error("no answer in time")), ms)))]).finally(() => clearTimeout(t));
}
/** "Low" is said only after several looks spread over time: between the list and the balance a new operation may have taken its deposit.
 *  Throws only if even the balance cannot be read. */
export async function relayerGas(chain: RpcChain, program: PublicKey | string, relayer: string, line: bigint, o: { looks?: number; pauseMs?: number; limitMs?: number } = {}): Promise<RelayerGas> {
  const { looks = 3, pauseMs = 3000, limitMs = 60_000 } = o, until = Date.now() + limitMs, step = limitMs / 4;
  let free: bigint | undefined, lows = 0;
  for (;;) {
    // The bare balance goes first: after a refused list the client makes this node rest, and every next question waits.
    free = await within(step, chain.balance(relayer)).catch(() => free);
    try {
      const g = await within(step, look(chain, String(program), relayer));
      if (gasState(g, line) === "ok" || ++lows >= looks) return g;
    } catch {
      // The list is not served right now. A full wallet needs no list.
      if (free !== undefined && free >= line) return { free, locked: null, deposits: 0 };
    }
    if (Date.now() + pauseMs > until) {
      if (free === undefined) throw new Error("the nodes do not return the relayer balance");
      return { free, locked: null, deposits: 0 };
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}
