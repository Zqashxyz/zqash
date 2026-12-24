// An in-memory pool, relayer, network and wallet by the rules of SPEC.md. The real proof is replaced by a direct check of the same conditions.
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { base58 } from "@scure/base";
import {
  Account, AccountKey, MemoryStore, SOL, Tree, ZEC, ZERO, base64, commitment, compress, concat, contextHash, decode, digestBytes, encode, equal, hex, nullifier, partialOf, publicValues,
  readDigest, view, type AccountOptions, type Digest, type MainWallet, type PoolConfig, type PoolEvent, type Ports, type RelayStatus, type SeenEvent, type Statement, type Store, type TokenAccount, type Witness,
} from "../src/index.ts";

export class Crash extends Error {
  override name = "Crash";
}
/** A crash at point k: before the action or right after it. */
export class Crasher {
  count = 0;
  at = -1;
  after = false;
  names: string[] = [];
  wrap<T extends object>(o: T, label: string): T {
    const self = this;
    return new Proxy(o, {
      get(t, p) {
        const f = Reflect.get(t, p, t);
        if (typeof f !== "function") return f;
        return async (...a: unknown[]) => {
          const n = self.count++;
          self.names[n] = `${label}.${String(p)}`;
          if (n === self.at && !self.after) throw new Crash();
          const r = await f.apply(t, a);
          if (n === self.at && self.after) throw new Crash();
          return r;
        };
      },
    });
  }
}

export const FEE = { [SOL]: 200_000n, [ZEC]: 2_000n };
export const RATE = 126n; // lamports per smallest unit of ZEC
const ROOTS = 512n;

export class World implements Ports {
  cfg: PoolConfig = { programId: new PublicKey(new Uint8Array(32).fill(7)), pool: new PublicKey(new Uint8Array(32).fill(8)), tree: new PublicKey(new Uint8Array(32).fill(9)), cluster: new Uint8Array(32).fill(10), mints: [new PublicKey("A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS")] };
  time = 1_800_000_000;
  height = 100;
  sol = new Map<string, bigint>();
  zec = new Map<string, bigint>();
  tokens = new Map<string, TokenAccount>();
  vault = { [SOL]: 0n, [ZEC]: 0n } as Record<number, bigint>;
  relayer = Keypair.generate().publicKey;
  paidOut = new Map<string, number>();
  networkFees = 0n;
  // chain
  tree = new Tree();
  seq = 0n;
  roots = new Map<bigint, string>([[0n, String(new Tree().root)]]);
  nfs = new Set<string>();
  orders = new Map<string, { s: Statement; asset: number }>();
  log: SeenEvent[] = [];
  txs = new Map<string, "ok" | "failed">();
  // settings
  lag = 0;
  marketOpen = true;
  dropSends = 0;
  jobs = new Map<string, { statement: Statement; proof: Uint8Array; notBefore: number; status: RelayStatus }>();

  #emit(event: PoolEvent) {
    this.log.push({ event, signature: `sig${this.log.length}`, time: this.time });
  }
  #leaves(a: Digest, b: Digest) {
    const index = this.tree.size;
    this.tree.append(a);
    this.tree.append(b);
    this.seq++;
    this.roots.set(this.seq, String(this.tree.root));
    return { index, rootSeq: this.seq, root: this.tree.root };
  }
  add = (m: Map<string, bigint>, k: string, v: bigint) => {
    const n = (m.get(k) ?? 0n) + v;
    if (n < 0n) throw new Error("not enough money: " + k);
    n ? m.set(k, n) : m.delete(k);
  };
  /** Time has passed: blocks, the relayer queue, orders. */
  advance(sec: number) {
    this.time += sec;
    this.height += Math.ceil(sec * 2.5);
    for (const j of this.jobs.values()) {
      if (j.status.state !== "queued" || j.notBefore > this.time) continue;
      const why = this.#transact(j.statement, j.proof);
      j.status = why ? { state: "rejected", reason: why } : { state: "sent" };
    }
    if (this.marketOpen)
      for (const [nf1, o] of this.orders) {
        const t = o.s.order!.terms, out = t.amountIn * RATE;
        if (BigInt(this.time) > t.deadline || out < t.minOut) continue;
        this.orders.delete(nf1);
        if (t.outKind === 1) {
          this.vault[SOL]! += out;
          const cm = commitment(readDigest(t.recipient), SOL, out);
          this.#emit({ type: "settled", pool: o.s.pool, nf1: digestBytes(o.s.nf1), outKind: 1, amountOut: out, leaf: { ...this.#leaves(cm, ZERO), cm } });
        } else {
          this.#pay(t.recipient, out);
          this.#emit({ type: "settled", pool: o.s.pool, nf1: digestBytes(o.s.nf1), outKind: 0, amountOut: out });
        }
      }
  }
  #pay(to: Uint8Array, v: bigint) {
    const k = base58.encode(to);
    this.add(this.sol, k, v);
    this.paidOut.set(k, (this.paidOut.get(k) ?? 0) + 1);
  }
  /** Returns the rejection reason or nothing. */
  #transact(s: Statement, proof: Uint8Array): string | void {
    const { w, ctx } = decode<{ w: Witness; ctx: string }>(proof);
    if (ctx !== hex(contextHash(s))) return "context";
    if (publicValues(s).length !== 61) return "publics";
    if (this.roots.get(s.rootSeq) !== String(s.root) || s.rootSeq + ROOTS <= this.seq) return "stale root";
    if (base58.encode(s.relayer) !== this.relayer.toBase58() || s.fee < (FEE as any)[s.asset]) return "fee";
    const nf = [s.nf1, s.nf2].map(String);
    if (nf[0] === nf[1] || nf.some((n) => this.nfs.has(n))) return "spent";
    if (s.order && s.order.terms.deadline <= BigInt(this.time)) return "expired";
    for (const [i, inp] of w.inputs.entries()) {
      if (String(nullifier(inp.sk, inp.index)) !== nf[i]) return "nullifier";
      if (inp.amount === 0n) continue;
      let h = commitment(partialOf(inp.sk, inp.rho), w.asset, inp.amount);
      inp.path.forEach((p, l) => (h = (inp.index >> l) & 1 ? compress(p, h) : compress(h, p)));
      if (String(h) !== String(s.root)) return "path";
    }
    const [a, b] = w.outputs;
    if (String(commitment(a.partial, w.asset, a.amount)) !== String(s.cm1) || String(commitment(b.partial, w.asset, b.amount)) !== String(s.cm2)) return "outputs";
    if (w.asset !== s.asset || w.inputs[0].amount + w.inputs[1].amount !== a.amount + b.amount + s.amount + s.fee) return "balance";
    nf.forEach((n) => this.nfs.add(n));
    this.vault[s.asset]! -= s.amount + s.fee;
    this.add(s.asset === SOL ? this.sol : this.zec, this.relayer.toBase58(), s.fee);
    if (s.action === 1) s.asset === SOL ? this.#pay(s.recipient, s.amount) : this.add(this.zec, base58.encode(s.recipient), s.amount);
    if (s.action === 2) this.orders.set(hex(digestBytes(s.nf1)), { s, asset: s.asset });
    this.#emit({ type: "transact", pool: s.pool, ...this.#leaves(s.cm1, s.cm2), action: s.action, asset: s.asset, amount: s.amount, fee: s.fee, recipient: s.recipient, nf1: digestBytes(s.nf1), nf2: digestBytes(s.nf2), cm1: s.cm1, cm2: s.cm2, ct1: s.ct1, ct2: s.ct2, ...(s.order && { order: s.order }) });
  }

  feed = { events: async (from: number) => decode<SeenEvent[]>(encode(this.log.slice(from, Math.max(from, this.log.length - this.lag)))) };
  prover = { params: 1, prove: async (w: Witness, s: Statement) => encode({ w, ctx: hex(contextHash(s)) }) };
  relay = {
    info: async () => ({ relayer: this.relayer.toBase58(), fee: FEE }),
    submit: async (j: { statement: Statement; proof: Uint8Array; notBefore: number }) => {
      const k = hex(digestBytes(j.statement.nf1)), have = this.jobs.get(k);
      if (have?.status.state === "sent") return;
      this.jobs.set(k, { ...decode<typeof j>(encode(j)), status: { state: "queued" } });
    },
    status: async (nf1: string): Promise<RelayStatus> => this.jobs.get(nf1)?.status ?? { state: "unknown" },
    hurry: async (nf1: string): Promise<RelayStatus> => {
      const j = this.jobs.get(nf1);
      if (j?.status.state === "queued") j.notBefore = 0;
      return j?.status ?? { state: "unknown" };
    },
    refund: async (nf1: string) => {
      const o = this.orders.get(nf1);
      if (!o || BigInt(this.time) <= o.s.order!.terms.deadline) return;
      this.orders.delete(nf1);
      const t = o.s.order!.terms;
      this.vault[o.asset]! += t.amountIn;
      const cm = commitment(readDigest(t.refundPartial), o.asset, t.amountIn);
      this.#emit({ type: "refunded", pool: o.s.pool, nf1: digestBytes(o.s.nf1), asset: o.asset, amount: t.amountIn, ...this.#leaves(cm, ZERO), cm });
    },
  };
  quotes = { minOut: async (a: bigint) => (a * RATE * 99n) / 100n };
  chain = {
    blockhash: async () => ({ blockhash: base58.encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: this.height + 150 }),
    blockHeight: async () => this.height,
    balance: async (a: string) => this.sol.get(a) ?? 0n,
    tokenAccounts: async (o: string) => [...this.tokens.values()].filter((t) => AccountLayout.decode(t.data).owner.toBase58() === o),
    status: async (s: string) => this.txs.get(s) ?? ("unknown" as const),
    priority: async () => 0,
    send: async (raw: Uint8Array) => {
      if (this.dropSends > 0) return void this.dropSends--;
      const tx = Transaction.from(raw);
      if (!tx.verifySignatures()) throw new Error("signature");
      const sig = base58.encode(tx.signature!);
      if (this.txs.has(sig)) return;
      const payer = tx.feePayer!.toBase58();
      this.add(this.sol, payer, -5000n);
      this.networkFees += 5000n;
      for (const ix of tx.instructions) {
        if (ix.programId.equals(ComputeBudgetProgram.programId)) continue;
        if (ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9) {
          const t = this.tokens.get(ix.keys[0]!.pubkey.toBase58());
          if (!t) continue;
          this.tokens.delete(t.address.toBase58());
          this.add(this.sol, ix.keys[1]!.pubkey.toBase58(), t.lamports);
          continue;
        }
        if (!ix.programId.equals(this.cfg.programId) || ix.data[0] !== 7) throw new Error("unknown instruction");
        const d = new Uint8Array(ix.data), v = view(d), asset = d[1]!, amount = v.getBigUint64(2, true), fee = v.getBigUint64(10, true);
        const cm = commitment(readDigest(d.slice(18, 50)), asset, amount);
        this.add(asset === SOL ? this.sol : this.zec, payer, -(amount + fee));
        this.vault[asset]! += amount;
        this.networkFees += asset === SOL ? fee : 0n;
        this.#emit({ type: "deposit", pool: this.cfg.pool.toBytes(), ...this.#leaves(cm, ZERO), asset, amount, fee, depositor: tx.feePayer!.toBytes(), cm, ct: d.slice(50) });
      }
      this.txs.set(sig, "ok");
    },
  };

  tokenAccount(owner: string, mint: PublicKey, amount: bigint, lamports = 2_039_280n) {
    const address = Keypair.generate().publicKey, data = Buffer.alloc(165);
    AccountLayout.encode({ mint, owner: new PublicKey(owner), amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: mint.equals(NATIVE_MINT) ? 1 : 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
    this.tokens.set(address.toBase58(), { address, program: TOKEN_PROGRAM_ID, lamports, data });
    return address;
  }
  totalSol = () => [...this.sol.values(), ...[...this.tokens.values()].map((t) => t.lamports)].reduce((a, b) => a + b, 0n) + this.vault[SOL]! + this.networkFees;
}

export class Wallet implements MainWallet {
  key = Keypair.generate();
  address = this.key.publicKey.toBase58();
  refuse = false;
  asked = 0;
  async sign(tx: Transaction) {
    this.asked++;
    if (this.refuse) throw new Error("User rejected the request");
    tx.partialSign(this.key);
    return tx;
  }
}
export function ports(w: World, c?: Crasher): Ports {
  if (!c) return w;
  const prover = c.wrap(w.prover, "prover");
  return { feed: c.wrap(w.feed, "feed"), prover, relay: c.wrap(w.relay, "relay"), chain: c.wrap(w.chain, "chain"), quotes: c.wrap(w.quotes, "quotes") };
}
export function options(w: World, key: AccountKey, store: Store, c?: Crasher): AccountOptions {
  return { key, pool: w.cfg, store: c ? c.wrap(store, "store") : store, ports: ports(w, c), now: () => w.time };
}
/** Ticks and moves the time until the operations finish. */
export async function settle(w: World, a: Account, main: MainWallet | null, max = 60) {
  for (let i = 0; i < max; i++) {
    if (!(await a.tick(main))) return;
    w.advance(20);
  }
  throw new Error("operation did not finish: " + JSON.stringify(a.operations.map((o) => [o.kind, o.state, o.error])));
}
export { MemoryStore, base64, concat, equal };
