// GUM Perps: what we sign. We build the bytes of an order ourselves and read every transfer before it is signed: a server can only refuse, not change a thing.
// The code is our own. The order of the bytes is the one GUM itself asks to sign: test/gum.test.ts compares with its answers. Their documents: github.com/jupnet/gum-perp-sdk/tree/main/docs.
import { PublicKey } from "@solana/web3.js";

const bytes = (s: string) => new PublicKey(s).toBytes(), text = (b: Uint8Array) => new PublicKey(b).toBase58();
const PERPS = "jtxQHH3ysuWRETjaynai3jowPztq2LBJApVFcEv4Wmg";
const BANK = "GUMebNDCYyF81xjyqaHagbgMQVUTb8fBC9YRh25xSH64", BUDGET = "ComputeBudget111111111111111111111111111111", TOKENS = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export class GumError extends Error {}
const bad = (why: string) => new GumError("gum: " + why);

export interface GumMarket {
  symbol: string;
  baseDecimals: number;
  baseLotSize: number;
  quoteLotSize: number;
}
export interface GumOrder {
  symbol: string;
  buys: boolean;
  /** in lots of the market */
  lots: bigint;
  /** the worst price we take, in lots */
  priceLots: bigint;
  onlyReduce: boolean;
  /** our number of the order, it finds the order again after a lost answer */
  id: bigint;
}
const pow = (n: number) => 10n ** BigInt(n);
/** A decimal string to an integer with `d` places, cut down. No floats near money. */
export function units(s: string, d: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw bad("number " + s);
  return BigInt(m[1]! + (m[2] ?? "").slice(0, d).padEnd(d, "0"));
}
/** Millionths of a dollar for one whole coin to lots, and back. */
export const toPriceLots = (m: GumMarket, micro: bigint) => (micro * BigInt(m.baseLotSize)) / (pow(m.baseDecimals) * BigInt(m.quoteLotSize));
export const fromPriceLots = (m: GumMarket, lots: bigint) => (lots * pow(m.baseDecimals) * BigInt(m.quoteLotSize)) / BigInt(m.baseLotSize);
/** Value of the lots at a price, in millionths of a dollar. */
export const worth = (m: GumMarket, lots: bigint, micro: bigint) => (lots * BigInt(m.baseLotSize) * micro) / pow(m.baseDecimals);
/** How many lots the value buys, cut down. */
export const lotsFor = (m: GumMarket, value: bigint, micro: bigint) => (value * pow(m.baseDecimals)) / (micro * BigInt(m.baseLotSize));
/** Lots as the decimal number of coins. */
export function coins(m: GumMarket, lots: bigint): string {
  const s = (lots * BigInt(m.baseLotSize)).toString().padStart(m.baseDecimals + 1, "0"), cut = s.length - m.baseDecimals;
  return (s.slice(0, cut) + "." + s.slice(cut)).replace(/\.?0+$/, "");
}

const le = (n: bigint, bytes: number) => Uint8Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 255n));
const read = (b: Uint8Array, at: number, bytes = 8) => { let n = 0n; for (let i = bytes; i-- > 0; ) n = (n << 8n) | BigInt(b[at + i]!); return n; };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const join = (...l: Uint8Array[]) => { const o = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of l) { o.set(x, at); at += x.length; } return o; };

/** The bytes of a market order: fills at once or not at all beyond the price, never rests on the book. */
export function orderMessage(owner: string, blockhash: string, o: GumOrder): Uint8Array {
  const name = new TextEncoder().encode(o.symbol);
  if (o.lots <= 0n || o.priceLots <= 0n || o.id <= 0n || !name.length || name.length > 32) throw bad("order");
  // subaccount 0; market order; immediate or cancel
  const data = join(Uint8Array.of(3, 0), le(BigInt(name.length), 4), name, le(o.priceLots, 8), le(o.lots, 8), Uint8Array.of(o.buys ? 0 : 1, 1, o.onlyReduce ? 1 : 0, 1, 1), le(o.id, 8));
  return join(bytes(blockhash), bytes(PERPS), Uint8Array.of(1), bytes(owner), Uint8Array.of(data.length), data);
}

export interface Move {
  kind: "in" | "out";
  amount: bigint;
  owner: string;
  account: string;
}
interface Parsed {
  slot: number;
  signatures: number;
  message: Uint8Array;
  at: number;
  keys: string[];
  signers: number;
  calls: { program: string; accounts: string[]; data: Uint8Array }[];
}
function short(b: Uint8Array, at: number): [number, number] {
  let n = 0;
  for (let s = 0; s < 21; s += 7) {
    const x = b[at++];
    if (x === undefined) throw bad("cut");
    n |= (x & 127) << s;
    if (x < 128) return [n, at];
  }
  throw bad("length");
}
/** A transaction of GUM Network: typed signatures and a legacy Solana message. */
function parse(b: Uint8Array, owner: string, message?: Uint8Array): Parsed {
  let at = 0, signatures = 0;
  const slots: number[] = [];
  if (!message) {
    [signatures, at] = short(b, 0);
    for (let i = 0; i < signatures; i++) {
      const [len, next] = short(b, at);
      if (len !== 65 || b[next] !== 0) throw bad("signature type");
      slots.push(next + 1);
      at = next + len;
    }
    message = b.slice(at);
  }
  const m = message, start = at, signers = m[0]!;
  if (signers > 2 || (signatures && signers !== signatures)) throw bad("signers");
  let p = 3, n: number;
  const take = (len: number) => { if (p + len > m.length) throw bad("cut"); p += len; return m.slice(p - len, p); }, num = () => { const [x, q] = short(m, p); p = q; return x; };
  n = num();
  const keys = Array.from({ length: n }, () => text(take(32)));
  take(32);
  n = num();
  const calls = Array.from({ length: n }, () => {
    const key = (i: number) => { const k = keys[i]; if (!k) throw bad("account"); return k; };
    const program = key(take(1)[0]!), accounts = [...take(num())].map(key);
    return { program, accounts, data: take(num()) };
  });
  if (p !== m.length) throw bad("tail");
  // GUM pays, we are the other signer. We must never be the payer.
  if (signers !== 2 || keys[1] !== owner) throw bad("signer");
  return { slot: slots[1] ?? 0, signatures, message: m, at: start, keys, signers, calls };
}
/** Between the balance and the trading account. Throws unless this is exactly the move we asked for. Returns the message and how to put the signature in. */
export function checkMove(tx: Uint8Array, want: Move): { message: Uint8Array; signed(signature: Uint8Array): Uint8Array } {
  const t = parse(tx, want.owner), main = t.calls.filter((c) => c.program === PERPS);
  for (const c of t.calls) {
    if (c.program === PERPS || c.program === BUDGET) continue;
    // Creating our own token account, GUM pays.
    if (c.program === TOKENS && c.accounts[0] === t.keys[0] && c.accounts[2] === want.owner && c.data.length <= 1 && (c.data[0] ?? 0) <= 1) continue;
    throw bad("foreign call " + c.program);
  }
  const c = main[0];
  if (main.length !== 1 || !c || c.data.length !== 9 || c.data[0] !== (want.kind === "in" ? 8 : 9)) throw bad("call");
  if (read(c.data, 1) !== want.amount) throw bad("amount");
  if (c.accounts[2] !== want.owner || !c.accounts.slice(3, 5).includes(want.account)) throw bad("account");
  return {
    message: t.message,
    signed(signature) {
      if (signature.length !== 64) throw bad("signature");
      const o = tx.slice();
      o.set(signature, t.slot);
      return o;
    },
  };
}
/** The way back to Solana. Throws unless the money goes to our own address and it is the amount we asked for. */
export function checkWithdraw(message: Uint8Array, want: { owner: string; to: string; amount: bigint }): void {
  const t = parse(message, want.owner, message);
  if (t.calls.some((c) => c.program !== BANK && c.program !== BUDGET)) throw bad("foreign call");
  const [c, more] = t.calls.filter((x) => x.program === BANK);
  // 8 bytes of the call, the number of the quote (32 letters), the kind of the address, the address, the amount (32 bytes)
  if (!c || more || c.data.length < 105 || c.data[40] !== 2) throw bad("call");
  const at = 41;
  if (c.accounts[1] !== want.owner) throw bad("owner");
  if (!same(c.data.slice(at, at + 32), bytes(want.to))) throw bad("address");
  if (read(c.data, at + 32, 32) !== want.amount) throw bad("amount");
}
