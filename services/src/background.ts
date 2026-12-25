// Background operations: our money takes the same path as a user, through the same relayer and the same pool data.
// These are NOT users and NOT volume: we write all our signatures to a separate journal and statistics subtract them.
import { existsSync, readFileSync } from "node:fs";
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { Account, SOL, ZEC, isFinal, view, type MainWallet } from "../../packages/account/src/index.ts";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { RpcChain } from "../client/index.ts";
import { writeAtomic } from "./config.ts";
import { log, unix } from "./log.ts";

/** Settings from the admin panel. No file or enabled = false: no new operations, the started ones are completed. */
export interface Control {
  enabled: boolean;
  opsPerDay: number;
  /** amounts, SOL */
  minSol: number;
  maxSol: number;
  /** we do not keep more than this in the account and on fresh wallets */
  maxHeldSol: number;
  /** cap on fees spent per day */
  maxFeesPerDaySol: number;
  /** always left on the main wallet */
  keepSol: number;
  maxWallets: number;
  /** issue delay, minutes */
  maxDelayMin: number;
  /** how long a fresh wallet lives before the return, hours */
  minHoldHours: number;
  /** share of operations in ZEC, from 0 to 1; the amounts are the same as in SOL, by the rate */
  zecShare: number;
  /** ZEC to SOL swaps per day: each one costs the filler money or the rate */
  zecSwapsPerDay: number;
  /** The relayer wallet is below this, SOL: we stand still and leave the queue and the gas to users. 0: do not look. */
  minRelayerSol: number;
}
export const DEFAULTS: Control = { enabled: false, opsPerDay: 24, minSol: 0.05, maxSol: 0.5, maxHeldSol: 1.5, maxFeesPerDaySol: 0.05, keepSol: 0.02, maxWallets: 4, maxDelayMin: 30, minHoldHours: 1, zecShare: 0, zecSwapsPerDay: 1, minRelayerSol: 0 };

const positive = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
export function readControl(path: string): Control {
  if (!existsSync(path)) return DEFAULTS;
  try {
    const c = { ...DEFAULTS, ...JSON.parse(readFileSync(path, "utf8")) } as Control;
    const { enabled, ...n } = c;
    if (typeof enabled === "boolean" && Object.values(n).every(positive) && c.minSol > 0 && c.maxSol >= c.minSol && c.opsPerDay <= 2000 && c.zecShare <= 1) return c;
  } catch {}
  // Broken settings mean stop, not default settings.
  return { ...DEFAULTS, enabled: false };
}

export type Choice = { kind: "deposit"; amount: bigint } | { kind: "issue"; amount: bigint; delay: number } | { kind: "return"; wallet: number } | { kind: "withdraw"; amount: bigint } | { kind: "convert"; amount: bigint };
/** All amounts in lamports, ZEC by the rate. */
export interface View {
  available: bigint;
  /** everything of ours now in the pool and on fresh wallets */
  held: bigint;
  /** the main wallet with the largest balance */
  main: bigint;
  fee: bigint;
  feesToday: bigint;
  opsToday: number;
  wallets: { index: number; ageHours: number }[];
  /** balance of the relayer wallet, if there is a limit for it */
  relayer?: bigint;
  /** for ZEC only: how many more swaps are allowed today */
  swaps?: number;
}
const lamports = (sol: number) => BigInt(Math.round(sol * 1e9));

/** An amount like people use: a spread of magnitudes and one or two significant digits. */
export function humanAmount(min: number, max: number, random = Math.random): bigint {
  const x = Math.exp(Math.log(min) + random() * (Math.log(max) - Math.log(min)));
  return lamports(Math.min(max, Math.max(min, Number(x.toPrecision(random() < 0.5 ? 1 : 2)))));
}
/** What to do now. null: a limit or nothing to do. */
export function choose(c: Control, v: View, random = Math.random): Choice | null {
  if (!c.enabled || v.feesToday + v.fee > lamports(c.maxFeesPerDaySol) || (v.relayer !== undefined && v.relayer < lamports(c.minRelayerSol)) || v.opsToday >= c.opsPerDay * 2) return null;
  const amount = humanAmount(c.minSol, c.maxSol, random), can: [number, Choice][] = [];
  if (v.held + amount <= lamports(c.maxHeldSol) && v.main >= amount + amount / 50n + lamports(c.keepSol)) can.push([3, { kind: "deposit", amount }]);
  const zec = v.swaps !== undefined, swap = !zec || v.swaps! > 0;
  if (swap && v.available >= amount + v.fee && v.wallets.length < c.maxWallets) can.push([4, { kind: "issue", amount, delay: Math.floor(random() * c.maxDelayMin * 60) }]);
  if (v.available >= amount + v.fee) can.push([1, { kind: "withdraw", amount }]);
  if (zec && swap && v.available >= amount + v.fee) can.push([1, { kind: "convert", amount }]);
  const old = v.wallets.filter((w) => w.ageHours >= c.minHoldHours);
  if (old.length) can.push([3, { kind: "return", wallet: old[Math.floor(random() * old.length)]!.index }]);
  let at = random() * can.reduce((a, [w]) => a + w, 0);
  for (const [w, x] of can) if ((at -= w) < 0) return x;
  return null;
}
/** Intervals like those of independent events: the next one cannot be predicted from the past. */
export const nextGap = (c: Control, random = Math.random) => Math.round(Math.min(6, Math.max(0.02, -Math.log(1 - random()))) * (86_400 / Math.max(1, c.opsPerDay)));

class KeyWallet implements MainWallet {
  readonly key: Keypair;
  readonly address: string;
  constructor(key: Keypair) {
    this.key = key;
    this.address = key.publicKey.toBase58();
  }
  async sign(tx: Transaction) {
    tx.partialSign(this.key);
    return tx;
  }
}
export interface LedgerFile {
  /** Signatures of our operations. Only for statistics, never expose it: it would reveal what in the pool is ours. */
  signatures: string[];
  /** Our main wallets. */
  wallets: string[];
  ops: number;
  /** everything of ours, ZEC by the rate */
  heldSol: number;
  /** of it in the hidden account in ZEC */
  heldZec: number;
  feesTodaySol: number;
  opsToday: number;
  pending: number;
  nextAt: number;
  enabled: boolean;
}
export interface BackgroundOptions {
  account: Account;
  chain: RpcChain;
  mains: Keypair[];
  relayFee(asset: number): Promise<bigint>;
  /** address of the relayer wallet */
  relayer?(): Promise<string>;
  /** ZEC mint and rate, lamports per smallest unit */
  zec?: { mint: PublicKey; rate(): Promise<number> };
  controlPath: string;
  statePath: string;
  ledgerPath: string;
}
export class Background {
  readonly #o: BackgroundOptions;
  readonly #mains: KeyWallet[];
  #nextAt: number;
  #rate = 0;
  constructor(o: BackgroundOptions) {
    this.#o = o;
    this.#mains = o.mains.map((k) => new KeyWallet(k));
    this.#nextAt = existsSync(o.statePath) ? JSON.parse(readFileSync(o.statePath, "utf8")).nextAt : 0;
  }
  async step() {
    const { account } = this.#o, c = readControl(this.#o.controlPath), now = unix();
    // No rate: there will be no ZEC operations, SOL goes on as usual.
    if (this.#o.zec && c.zecShare > 0) this.#rate = await this.#o.zec.rate().catch(() => this.#rate);
    const from = account.operations.find((o) => o.kind === "deposit" && !isFinal(o));
    await account.tick(this.#mains.find((m) => from && "from" in from && m.address === from.from) ?? null);
    if (!c.enabled) return this.#ledger(c, now);
    if (now < this.#nextAt) return this.#ledger(c, now);
    // The time of the next one is written before the operation itself: a restart does not do it twice.
    this.#nextAt = now + nextGap(c);
    writeAtomic(this.#o.statePath, JSON.stringify({ nextAt: this.#nextAt }), 0o600);
    const asset = this.#rate && Math.random() < c.zecShare ? ZEC : SOL;
    const { v, richest } = await this.#view(now, c, asset), x = choose(c, v);
    if (x) await this.#start(x, richest, asset);
    log("background", x ? "new operation" : "skip: a limit or nothing to do");
    this.#ledger(c, now);
  }
  async #start(x: Choice, richest: KeyWallet, asset: number) {
    const { account } = this.#o;
    // In ZEC the amount is round too, the way a person would type it.
    const amount = "amount" in x ? (asset === SOL ? x.amount : BigInt(Number((Number(x.amount) / this.#rate).toPrecision(2)))) : 0n;
    if (x.kind === "deposit") await account.deposit(asset, amount, richest.address);
    if (x.kind === "issue") await account.issue(asset, amount, x.delay);
    if (x.kind === "convert") await account.convert(asset, amount);
    if (x.kind === "return") await account.sendBack(x.wallet);
    if (x.kind === "withdraw") await account.withdraw(asset, amount, this.#mains[Math.floor(Math.random() * this.#mains.length)]!.address, { delay: 60 + Math.floor(Math.random() * 600) });
  }
  /** Fresh wallets the money has not been returned from yet. */
  #live() {
    const h = this.#o.account.history, done = new Set(h.filter((x) => x.type === "return").map((x) => x.walletIndex));
    const going = new Set(this.#o.account.operations.filter((o) => o.kind === "return" && !isFinal(o)).map((o) => o.walletIndex));
    // Issue from ZEC: the wallet is live only once the order is filled. A refunded order left no money on it.
    return h.filter((x) => x.type === "issue" && (!x.order || x.order.status === "settled") && !done.has(x.walletIndex) && !going.has(x.walletIndex));
  }
  #sol = (asset: number, amount: bigint) => (asset === SOL ? amount : BigInt(Math.round(Number(amount) * this.#rate)));
  #held() {
    const { account } = this.#o, orders = account.history.filter((x) => x.order?.status === "open");
    return account.balance(SOL).total + this.#sol(ZEC, account.balance(ZEC).total) + [...this.#live(), ...orders].reduce((a, x) => a + (x.order?.amountOut ?? this.#sol(x.asset, x.amount)), 0n);
  }
  #today(now: number) {
    const h = this.#o.account.history.filter((x) => x.time > now - 86_400);
    return { opsToday: h.length, feesToday: h.reduce((a, x) => a + this.#sol(x.asset, x.fee), 0n), swapsToday: h.filter((x) => x.order).length };
  }
  async #view(now: number, c: Control, asset: number): Promise<{ v: View; richest: KeyWallet }> {
    const { account, chain } = this.#o, zec = asset === ZEC;
    const sums = await Promise.all(this.#mains.map(async (m) => {
      const v = await chain.balance(m.address);
      if (!zec) return { m, v };
      const [a] = await chain.accounts([getAssociatedTokenAddressSync(this.#o.zec!.mint, m.key.publicKey)]);
      // The wallet pays the network fee in SOL.
      return { m, v: a && v > 1_000_000n ? this.#sol(ZEC, view(a.data).getBigUint64(64, true)) : 0n };
    }));
    // Not always the largest one: otherwise deposits would go in turn.
    const able = sums.sort((a, b) => (a.v < b.v ? 1 : -1)).slice(0, 2), pick = able[Math.floor(Math.random() * able.length)]!;
    const { swapsToday, ...today } = this.#today(now);
    return {
      richest: pick.m,
      v: { available: this.#sol(asset, account.balance(asset).available), held: this.#held(), main: pick.v, fee: this.#sol(asset, await this.#o.relayFee(asset)), ...today, ...(c.minRelayerSol > 0 && this.#o.relayer && { relayer: await chain.balance(await this.#o.relayer()) }), ...(zec && { swaps: c.zecSwapsPerDay - swapsToday }), wallets: this.#live().map((x) => ({ index: x.walletIndex!, ageHours: (now - x.time) / 3600 })) },
    };
  }
  #ledger(c: Control, now: number) {
    const { account } = this.#o, h = account.history, t = this.#today(now);
    const l: LedgerFile = {
      signatures: h.map((x) => x.signature), wallets: this.#mains.map((m) => m.address), ops: h.length, heldSol: Number(this.#held()) / 1e9, heldZec: Number(account.balance(ZEC).total) / 1e8,
      feesTodaySol: Number(t.feesToday) / 1e9, opsToday: t.opsToday, pending: account.operations.filter((o) => !isFinal(o)).length, nextAt: this.#nextAt, enabled: c.enabled,
    };
    writeAtomic(this.#o.ledgerPath, JSON.stringify(l, null, 1), 0o600);
  }
}
