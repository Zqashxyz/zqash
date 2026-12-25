// An in-memory pool, relayer, network and wallet by the rules of SPEC.md. The real proof is replaced by a direct check of the same conditions.
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { base58 } from "@scure/base";
import {
  Account, AccountKey, FIRST_WIDE, cancelHash, targetHash, MemoryStore, SOL, Tree, ZEC, ZERO, bagAddress, base64, coinAccount, commitment, compress, concat, contextHash, decode, digestBytes, encode, equal, hex, nullifier, partialOf, publicValues,
  readDigest, view, type AccountOptions, type CoinInfo, type Digest, type MainWallet, type PoolConfig, type PoolEvent, type Ports, type RawAccount, type RelayStatus, type SeenEvent, type Statement, type Store, type Target, type TokenAccount, type Witness,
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
/** SOL fee of an issue that a coin follows, and of hiding a coin. */
export const TAKE = 600_000n, HIDE = 1_000_000n, ORDER = 700_000n, ORDER_MIN = 10_000_000n;
const BAG_RENT = 1_300_000n;
export const RATE = 126n; // lamports per smallest unit of ZEC
const ROOTS = 512n;
const u64 = (v: bigint) => {
  const b = new Uint8Array(8);
  view(b).setBigUint64(0, v, true);
  return b;
};

export class World implements Ports {
  cfg: PoolConfig = { programId: new PublicKey(new Uint8Array(32).fill(7)), pool: new PublicKey(new Uint8Array(32).fill(8)), tree: new PublicKey(new Uint8Array(32).fill(9)), cluster: new Uint8Array(32).fill(10), mints: [new PublicKey("A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS")] };
  time = 1_800_000_000;
  height = 100;
  sol = new Map<string, bigint>();
  zec = new Map<string, bigint>();
  tokens = new Map<string, TokenAccount>();
  vault = { [SOL]: 0n, [ZEC]: 0n } as Record<number, bigint>;
  relayer = Keypair.generate().publicKey;
  // coins
  mints = new Map<string, RawAccount>();
  coins: CoinInfo[] = [];
  bagsOpen = true;
  /** which coin request every paid issue was used for */
  credits = new Map<string, string>();
  paidOut = new Map<string, number>();
  networkFees = 0n;
  /** SOL that came from the market for coins */
  minted = 0n;
  // chain
  tree = new Tree();
  seq = 0n;
  roots = new Map<bigint, string>([[0n, String(new Tree().root)]]);
  nfs = new Set<string>();
  orders = new Map<string, { s: Statement; asset: number }>();
  log: SeenEvent[] = [];
  /** dark orders: what is on chain, what the filler knows, lamports for the smallest unit of a coin */
  limits = new Map<string, { s: Statement; left: bigint[] }>();
  targets = new Map<string, Target[]>();
  secrets = new Map<string, Uint8Array>();
  coinRate = 0;
  room = 10n ** 15n;
  txs = new Map<string, "ok" | "failed">();
  // settings
  lag = 0;
  marketOpen = true;
  dropSends = 0;
  jobs = new Map<string, { statement: Statement; proof: Uint8Array; notBefore: number; gas?: string; targets?: Target[]; status: RelayStatus }>();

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
      if (j.gas) {
        // The coin goes only after the issue that pays for it.
        if (this.jobs.get(j.gas)?.status.state !== "sent") continue;
        const nf = hex(digestBytes(j.statement.nf1)), used = this.credits.get(j.gas);
        if (used === undefined || (used && used !== nf && this.jobs.get(used)?.status.state === "sent")) {
          j.status = { state: "rejected", reason: "gas" };
          continue;
        }
        this.credits.set(j.gas, nf);
      }
      const why = this.#transact(j.statement, j.proof, j.gas);
      if (!why && j.targets) this.targets.set(hex(digestBytes(j.statement.nf1)), j.targets);
      if (!why && j.statement.asset === SOL && (j.statement.fee === TAKE || j.statement.fee === ORDER)) this.credits.set(hex(digestBytes(j.statement.nf1)), "");
      j.status = why ? { state: "rejected", reason: why } : { state: "sent" };
    }
    this.#keeper();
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
  #keeper() {
    for (const [nf1, o] of this.limits) {
      const t = o.s.limit!, coin = this.coins[o.s.asset - FIRST_WIDE]!, base = { pool: o.s.pool, nf1: digestBytes(o.s.nf1) }, secret = this.secrets.get(nf1), known = this.targets.get(nf1);
      const cancelled = !!secret && equal(cancelHash(secret), t.cancel);
      if (cancelled || BigInt(this.time) > t.deadline) {
        const amount = o.left.reduce((a, b) => a + b, 0n), cm = commitment(readDigest(t.refundPartial), o.s.asset, amount);
        this.limits.delete(nf1);
        this.#emit({ type: "closed", ...base, cancelled, asset: o.s.asset, amount, ...this.#leaves(cm, ZERO), cm, coin });
        continue;
      }
      if (!this.marketOpen || !known) continue;
      for (const [part, x] of known.entries()) {
        const out = BigInt(Math.floor(Number(o.left[part]!) * this.coinRate));
        if (!o.left[part] || out < x.minOut || out > this.room) continue;
        // The same check the program makes.
        if (!equal(targetHash(x), t.parts[part]!.target)) throw new Error("wrong target");
        const amountIn = o.left[part]!, cm = commitment(readDigest(x.partial), SOL, out);
        o.left[part] = 0n;
        this.vault[o.s.asset]! -= amountIn;
        this.vault[SOL]! += out;
        this.minted += out;
        this.#emit({ type: "sold", ...base, part, amountIn, amountOut: out, minOut: x.minOut, ...this.#leaves(cm, ZERO), cm });
      }
      if (o.left.every((x) => !x)) this.limits.delete(nf1);
    }
  }
  #pay(to: Uint8Array, v: bigint) {
    const k = base58.encode(to);
    this.add(this.sol, k, v);
    this.paidOut.set(k, (this.paidOut.get(k) ?? 0) + 1);
  }
  /** Returns the rejection reason or nothing. */
  #transact(s: Statement, proof: Uint8Array, gas?: string): string | void {
    const { w, ctx } = decode<{ w: Witness; ctx: string }>(proof);
    if (ctx !== hex(contextHash(s))) return "context";
    if (publicValues(s).length !== 61) return "publics";
    if (this.roots.get(s.rootSeq) !== String(s.root) || s.rootSeq + ROOTS <= this.seq) return "stale root";
    if (base58.encode(s.relayer) !== this.relayer.toBase58() || (s.asset < FIRST_WIDE ? s.fee < (FEE as any)[s.asset] : s.fee !== 0n || !gas)) return "fee";
    const nf = [s.nf1, s.nf2].map(String);
    if (nf[0] === nf[1] || nf.some((n) => this.nfs.has(n))) return "spent";
    if (s.order && s.order.terms.deadline <= BigInt(this.time)) return "expired";
    if (s.limit && (s.limit.deadline <= BigInt(this.time) || s.limit.parts.reduce((a, p) => a + p.amount, 0n) !== s.amount)) return "order terms";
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
    if (s.action !== 3) this.vault[s.asset]! -= s.amount + s.fee;
    const coin = this.coins[s.asset - FIRST_WIDE];
    if (s.fee) this.add(s.asset === SOL ? this.sol : this.zec, this.relayer.toBase58(), s.fee);
    if (s.action === 3) this.limits.set(hex(digestBytes(s.nf1)), { s, left: s.limit!.parts.map((p) => p.amount) });
    else if (coin) this.#deliver(coin, s.recipient, s.amount);
    else if (s.action === 1) s.asset === SOL ? this.#pay(s.recipient, s.amount) : this.add(this.zec, base58.encode(s.recipient), s.amount);
    if (s.action === 2) this.orders.set(hex(digestBytes(s.nf1)), { s, asset: s.asset });
    this.#emit({ type: "transact", pool: s.pool, ...this.#leaves(s.cm1, s.cm2), action: s.action, asset: s.asset, amount: s.amount, fee: s.fee, recipient: s.recipient, nf1: digestBytes(s.nf1), nf2: digestBytes(s.nf2), cm1: s.cm1, cm2: s.cm2, ct1: s.ct1, ct2: s.ct2, ...(s.order && { order: s.order }), ...(s.limit && { limit: s.limit }), ...(coin && { coin }) });
  }
  #deliver(coin: CoinInfo, to: Uint8Array, amount: bigint) {
    const address = base58.encode(to), have = this.tokens.get(address);
    this.paidOut.set(address, (this.paidOut.get(address) ?? 0) + 1);
    if (have) return void have.data.set(u64(view(have.data).getBigUint64(64, true) + amount), 64);
    const owner = [...this.sol.keys()].find((k) => coinAccount(coin, new PublicKey(k)).toBase58() === address);
    if (!owner) throw new Error("a coin came to a wallet without SOL");
    this.tokenAccount(owner, new PublicKey(coin.mint), amount, 0n, coin.t22);
  }
  /** A new coin on a wallet. ext: Token-2022 extensions of the mint. */
  mint(owner: string, amount: bigint, o: { t22?: boolean; ext?: number[]; freeze?: boolean } = {}): string {
    const { t22 = true, ext = [18, 19] } = o, key = Keypair.generate().publicKey, d = new Uint8Array(t22 ? 166 + ext.length * 8 : 82);
    d[44] = 6;
    d[45] = 1;
    if (o.freeze) d[46] = 1;
    if (t22) (d[165] = 1), ext.forEach((e, i) => d.set([e, 0, 4, 0], 166 + i * 8));
    this.mints.set(key.toBase58(), { owner: (t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID).toBase58(), lamports: 1n, data: d });
    this.tokenAccount(owner, key, amount, 2_039_280n, t22);
    return key.toBase58();
  }
  held = (owner: string, mint: string) => [...this.tokens.values()].map((t) => AccountLayout.decode(t.data)).filter((d) => d.owner.toBase58() === owner && d.mint.toBase58() === mint).reduce((a, d) => a + d.amount, 0n);
  #account(k: string): RawAccount | null {
    const program = this.cfg.programId.toBase58();
    if (k === this.cfg.pool.toBase58()) {
      const data = new Uint8Array(1024);
      view(data).setUint32(244, Number(HIDE), true);
      data[248] = Number(this.bagsOpen);
      return { owner: program, lamports: 1n, data };
    }
    const n = this.coins.findIndex((c) => bagAddress(this.cfg, new PublicKey(c.mint)).toBase58() === k);
    if (n >= 0) {
      const data = new Uint8Array(96);
      view(data).setUint32(80, FIRST_WIDE + n, true);
      return { owner: program, lamports: 1n, data };
    }
    return this.mints.get(k) ?? null;
  }

  feed = { events: async (from: number) => decode<SeenEvent[]>(encode(this.log.slice(from, Math.max(from, this.log.length - this.lag)))) };
  prover = { params: 1, prove: async (w: Witness, s: Statement) => encode({ w, ctx: hex(contextHash(s)) }) };
  relay = ((self) => ({
    info: async () => ({ relayer: this.relayer.toBase58(), fee: FEE, take: TAKE, order: { fee: ORDER, min: ORDER_MIN } }),
    submit: async (j: { statement: Statement; proof: Uint8Array; notBefore: number; gas?: string; targets?: Target[] }) => {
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
    get limits(): World["limitPort"] { return self().limitPort; },
    refund: async (nf1: string) => {
      const o = this.orders.get(nf1);
      if (!o || BigInt(this.time) <= o.s.order!.terms.deadline) return;
      this.orders.delete(nf1);
      const t = o.s.order!.terms;
      this.vault[o.asset]! += t.amountIn;
      const cm = commitment(readDigest(t.refundPartial), o.asset, t.amountIn);
      this.#emit({ type: "refunded", pool: o.s.pool, nf1: digestBytes(o.s.nf1), asset: o.asset, amount: t.amountIn, ...this.#leaves(cm, ZERO), cm });
    },
  }))(() => this);
  limitPort = {
    watched: async () => [...this.limits.keys()].filter((k) => this.targets.has(k)),
    share: async (nf1: string, t: Target[]) => void (this.limits.has(nf1) && this.targets.set(nf1, t)),
    cancel: async (nf1: string, secret: Uint8Array) => void this.secrets.set(nf1, secret),
  };
  quotes = { minOut: async (a: bigint) => (a * RATE * 99n) / 100n };
  chain = {
    blockhash: async () => ({ blockhash: base58.encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: this.height + 150 }),
    blockHeight: async () => this.height,
    accounts: async (keys: string[]) => keys.map((k) => this.#account(k)),
    rent: async (n: number) => (n ? Number(BAG_RENT / 2n) : 330_000),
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
        if ((ix.programId.equals(TOKEN_PROGRAM_ID) || ix.programId.equals(TOKEN_2022_PROGRAM_ID)) && ix.data[0] === 9) {
          const t = this.tokens.get(ix.keys[0]!.pubkey.toBase58());
          if (!t) continue;
          this.tokens.delete(t.address.toBase58());
          this.add(this.sol, ix.keys[1]!.pubkey.toBase58(), t.lamports);
          continue;
        }
        if (ix.programId.equals(this.cfg.programId) && ix.data[0] === 16) {
          const mint = ix.keys[3]!.pubkey, a = this.mints.get(mint.toBase58())!;
          this.add(this.sol, payer, -BAG_RENT);
          this.networkFees += BAG_RENT;
          this.coins.push({ mint: mint.toBytes(), decimals: a.data[44]!, t22: a.owner === TOKEN_2022_PROGRAM_ID.toBase58() });
          continue;
        }
        if (ix.programId.equals(this.cfg.programId) && ix.data[0] === 17) {
          const d = new Uint8Array(ix.data), amount = view(d).getBigUint64(1, true), n = this.coins.findIndex((c) => equal(c.mint, ix.keys[6]!.pubkey.toBytes())), asset = FIRST_WIDE + n;
          const source = this.tokens.get(ix.keys[5]!.pubkey.toBase58())!, left = view(source.data).getBigUint64(64, true) - amount, cm = commitment(readDigest(d.slice(9, 41)), asset, amount);
          if (n < 0 || left < 0n) throw new Error("coin deposit");
          source.data.set(u64(left), 64);
          this.add(this.sol, payer, -HIDE);
          this.networkFees += HIDE;
          this.vault[asset] = (this.vault[asset] ?? 0n) + amount;
          this.#emit({ type: "deposit", pool: this.cfg.pool.toBytes(), ...this.#leaves(cm, ZERO), asset, amount, fee: HIDE, depositor: tx.feePayer!.toBytes(), cm, ct: d.slice(41), coin: this.coins[n]! });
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

  tokenAccount(owner: string, mint: PublicKey, amount: bigint, lamports = 2_039_280n, t22 = false) {
    const address = mint.equals(NATIVE_MINT) || !this.mints.has(mint.toBase58()) ? Keypair.generate().publicKey : coinAccount({ mint: mint.toBytes(), decimals: 6, t22 }, new PublicKey(owner)), data = Buffer.alloc(165);
    AccountLayout.encode({ mint, owner: new PublicKey(owner), amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: mint.equals(NATIVE_MINT) ? 1 : 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
    this.tokens.set(address.toBase58(), { address, program: t22 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID, lamports, data });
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
  return { feed: c.wrap(w.feed, "feed"), prover, relay: wrapped(c, w), chain: c.wrap(w.chain, "chain"), quotes: c.wrap(w.quotes, "quotes") };
}
function wrapped(c: Crasher, w: World) {
  const relay = c.wrap(w.relay, "relay"), limits = c.wrap(w.limitPort, "limits");
  return new Proxy(relay, { get: (t, p) => (p === "limits" ? limits : Reflect.get(t, p)) });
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
