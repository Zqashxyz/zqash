// Takes the place of src/client.ts in the "states" build: every screen without a network. Never gets into the app.
import type { Problem, View } from "../../src/protocol.ts";
import { MAIN, S, states, type State } from "./states.ts";

export class AppError extends Error {
  readonly problem: Problem;
  constructor(p: Problem) {
    super(p);
    this.problem = p;
  }
}
const s: State = (states[location.hash.slice(1)] ?? states.home!)(), never = new Promise<never>(() => {}), listeners = new Set<() => void>();
let view: View | null = null;
const FEE: Record<number, bigint> = { 1: 1_000_000n, 2: 40_000n };
const impl: Record<string, (...a: any[]) => unknown> = {
  boot: () => (s.boot === "never" ? never : s.boot === "fail" ? Promise.reject(new Error("storage")) : ((view = s.view), listeners.forEach((f) => f()), { hasKey: !!s.view })),
  max: (id: number) => { const m = view!.balance[id]!.available - FEE[id]!; return m > 0n ? m : 0n; },
  quote: (n: bigint) => (n * 26n * 99n) / 100n,
  mainBalance: () => ({ 1: S("14.2"), 2: 210_000_000n }),
  inspect: (i: number) => { const w = view!.wallets.find((x) => x.index === i)!; return { sol: w.balance ?? w.issued, extra: 0n, tokens: i === 2 ? [{ mint: "x", amount: 1n }] : [] }; },
  coinsOn: () => (s.coin === undefined ? [] : [{ mint: MAIN, symbol: "ZQASH", name: "Zqash", decimals: 6, amount: 44_475_814_521n, plain: true, open: true, others: s.coin, cost: 1_000_000n }]),
  trace: () => ({ transactions: 1, addresses: 12, fromPool: true, mains: [MAIN], found: !!s.found }),
  sign: () => never,
  issue: () => { throw new AppError("no-ticket"); },
  confirmBackup: () => { throw new AppError("wrong-key"); },
  restore: (_, password) => { throw new AppError(password ? "wrong-password" : s.key!); },
  create: () => never,
  keyFile: () => new Blob(["{}"]),
  walletSecret: () => "test-key-not-real-test-key-not-real-test-key",
  ...(__PERPS__ && {
    perpsLook: () => (s.look === "hang" ? never : s.look === "fail" ? Promise.reject(new AppError("failed")) : undefined),
    perpsGate: () => ({ open: !s.closed }),
    perpsMarkets: () => [["ZEC", 812.83, 1000, 10, 50, 100, 75], ["SOL", 61.23, 10000, 10, 50, 100, 50], ["BTC", 87654.2, 10, 1000, 50, 100, 50], ["ETH", 2954.1, 100, 100, 50, 100, 50], ["NVDA", 140.18, 10000, 100, 20, 250, 100], ["SPCX", 402.5, 10000, 100, 10, 500, 100]].map(([symbol, p, baseLotSize, quoteLotSize, maxLeverage, maintenanceMarginRatioBps, liquidationFeeBps]) => ({ symbol, baseDecimals: 6, baseLotSize, quoteLotSize, markPrice: p, bestBid: Number(p) * 0.9999, bestAsk: Number(p) * 1.0001, maxLeverage, maintenanceMarginRatioBps, takerFeeBps: 3.5, liquidationFeeBps, status: "active" })),
  }),
  drops: () => {
    const now = Math.floor(Date.now() / 1000), sig = "2F1U5XX2aTAP3Bq4ishGDhGwXZoGxhvvvNgoQBnfCfmb4EaGGWuTz8ZidQ9m9uDf16bAKZGiktCkwapxMHHrtcv", on = s.drops === "on";
    return { treasury: "GMrYbnDeNhmFsvK1DsWjVkk8FhnNwTFXYwZUPLCVrFk", minHoldUsd: 20, received: on ? S("2.4") : 0n, receivedZec: on ? 25_000_000n : 0n, distributed: on ? 41_220_318n : 0n, payouts: on ? 57 : 0, income: on ? [{ at: now - 90_000, asset: 1, amount: S("2.4"), sig: sig + "a" }, { at: now - 250_000, asset: 2, amount: 25_000_000n, sig: sig + "b" }] : [], sent: on ? [1842117n, 933_020n, 2_210_934n, 512_400n].map((amount, i) => ({ at: now - 40_000 - i * 47, amount, sig: sig + i })) : [], ...(on && { me: { connected: true, since: now - 400_000, saved: 81_250n } }) };
  },
  supplyBalance: () => 90_123_456_789n,
  buyQuote: (n: bigint) => { if (s.noRoute) throw new Error("try again"); return { out: String(((n * 140n) / 42n) * 10n ** 1n), minOut: String((((n * 140n) / 42n) * 99n) / 10n), impactPct: 0 }; },
};
/** What the screens asked the account for. */
const asked: string[] = [];
export const client: any = new Proxy({}, { get: (_, k: string) => async (...a: unknown[]) => (asked.push(k), impl[k]?.(...a)) });
export const sendNow = async () => {};
export const finishNow = () => {};
export const forgetNow = () => {};
export const setSigner = () => {};
export const getView = () => view;
export const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
/** For the driver: main wallet and the place in the app. */
Object.assign(globalThis, { __state: s, __asked: asked, __push: () => { view = view && { ...structuredClone(view) }; listeners.forEach((f) => f()); } });
