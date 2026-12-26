// Every screen of the app as data. Amounts agree with each other: the balance follows from the history. Addresses and signatures are real ones from devnet.
import { learn, parse } from "../../src/lib/money.ts";
import type { Nav } from "../../src/lib/nav.ts";
import type { PerpView } from "../../src/perps/types.ts";
import type { HistoryView, OpView, Problem, View, WalletView } from "../../src/protocol.ts";

export interface State {
  /** perps are not for this country */
  closed?: boolean;
  /** GUM is asked about a wallet and says nothing yet, or cannot be asked */
  look?: "hang" | "fail";
  /** Jupiter does not know the coin yet */
  noRoute?: boolean;
  view: View | null;
  /** main wallet connected */
  main: boolean;
  nav: Nav;
  boot?: "never" | "fail";
  found?: boolean;
  drops?: "on" | "off";
  /** wallets found in the browser, two by default, and what they do when asked to connect */
  wallets?: string[];
  wallet?: "hang" | "deny";
  /** what the account says to a key */
  key?: Problem;
  /** what the driver does after opening: selector and text, or a click */
  acts?: [string, string?][];
  /** a coin on the wallet that goes back: how many other people hide it */
  coin?: number;
}
export const S = (x: string) => parse(x, 1)!, Z = (x: string) => parse(x, 2)!;
export const MAIN = "38xAPcdYa5WBw1Af1Sz83xpUzHcWaks11EehmNRqDPPb";
const W = ["7UWAb7Gk69LGKQz5L2U8m2Mg9B4Y85eGxoxqDRmrttcZ", "GpBWzPGawYRFA8FJPxG86mwka4YLrn8REoNHmH8aEDTP", "uw5GhFaKbVpn4UPZaspYh3ctuEPDYNnF6REbSHaUDkQ", "5b3DDPzRdPbv6i28HDE4PsC5v3UhNKPTbLDYFXRLcj9w", "5ydAenYBZDRTNhg4a9qRgGNX3gM4CVgRVDQ9FQ4LAGqA", "BMyeJPTkFtyD4LFwWk7WsYAsjCntHbP4nt4m4hVugeos", "5G2T3hwLVyNh7me58Qofr9BanFYZACKBxFVHNtDyEzbu", "FkAkgq97Fm5u1mGUxkyjZPYRPweGV1iYi3kMpTzQMLrc", "E5Ywhx6aeWYJGgiyQrRc5pUwJrgotP9HCtBefJpWr4vp", "8EcYxY38TEUmYjYnp6doZG6c9wa3ydA2N7vbiCV3Uq9V", "Z6AHEA9cEKydQe9MnxgJExqQaxqpPqo2ER7DDigFbum"];
const TX = {
  deposit: "Yq18CBB6zAr3QG4XmMzQqHcnK2ibXguTZ2eYB4MDznTRuJP8CaV8znckMP47oPuaS8Vcns4GJwKhiSm9sjfFsjm", issue: "5euVcaetQnrtCDVSFKoR1fpor9fwxhw2kvENg62XWQ2SBip7oW82nMXjsMnAWzKXNaQHvAdG4ad9H5v1Z47rMpb8", return: "2FuV3hnxYHDg8gTXhh7wLUbkmrC2mj343sZuaZLh69C9GaJgsXkMhqDFe8sBww9xWu3zgQL6319iVcoq4ntfXF2h",
  withdraw: "55532zp21K3LcUWVj5dba2Ft53QMvog4zewphSQu79aAq6neFJbBGvMrTUNjcVLvoShkCCSU7BJhNLi4csq2ASqo", convert: "2F1U5XX2aTAP3Bq4ishGDhGwXZoGxhvvvNgoQBnfCfmb4EaGGWuTz8ZidQ9m9uDf16bAKZGiktCkwapxMHHrtcvJ", refund: "3ikGSXFD8JSUmX69cUDshgLsfxMV4xGeLyFfrHyoKHC3otKhHH9GMfWDwRJbnUGrHySKhySz7bxvKhUZSM9av9zZ", drop: "2F1U5XX2aTAP3Bq4ishGDhGwXZoGxhvvvNgoQBnfCfmb4EaGGWuTz8ZidQ9m9uDf16bAKZGiktCkwapxMHHrtcvJ",
} as Record<HistoryView["type"], string>;
const FEE: Record<number, bigint> = { 1: S("0.001"), 2: Z("0.0004") };
const at = (day: number, h: number, m: number) => Date.UTC(2026, 11, day, h, m) / 1000, TODAY = at(24, 21, 0), now = () => Math.floor(Date.now() / 1000);
type Line = [day: number, h: number, m: number, type: HistoryView["type"], asset: number, amount: string, wallet?: number, out?: string];
const LOG: Line[] = [
  [8, 14, 2, "deposit", 1, "12"], [8, 14, 31, "issue", 1, "2", 10], [9, 9, 12, "deposit", 2, "3"], [12, 18, 44, "issue", 1, "3", 9], [14, 11, 5, "return", 1, "1.82", 9], [15, 16, 20, "return", 1, "2.64", 10], [15, 17, 2, "refund", 2, "0.5"], [16, 13, 36, "convert", 2, "1", undefined, "2.6"], [17, 20, 11, "withdraw", 1, "4"],
  [19, 19, 8, "issue", 1, "1", 8], [20, 10, 24, "return", 1, "1.2", 8], [20, 12, 40, "issue", 1, "2", 7], [21, 9, 55, "return", 1, "3.4", 7], [21, 15, 17, "issue", 2, "0.75", 6, "1.95"], [22, 14, 48, "return", 1, "1.35", 6], [22, 16, 3, "issue", 1, "3", 5], [23, 10, 31, "return", 1, "2.9", 5], [23, 13, 9, "issue", 1, "2", 3], [23, 22, 15, "issue", 1, "1", 4],
  [24, 9, 26, "return", 1, "1.599", 4], [24, 11, 52, "issue", 1, "1.5", 2], [24, 17, 32, "issue", 2, "0.5", 1, "1.3"],
];
const LIVE: Record<number, string> = { 3: "2.37", 2: "1.5", 1: "0.94" };
const op = (o: Partial<OpView> & Pick<OpView, "kind" | "step">, left = 0): OpView => ({ id: "x", asset: 1, amount: S("1"), notBefore: left ? now() + left : 0, createdAt: left ? now() + left - 600 : 0, canCancel: true, seen: false, signature: TX[o.kind === "merge" || o.kind === "limit" || o.kind === "fee" ? "issue" : o.kind], ...o });
const terms = { active: 4, wallets: 5, feeBps: 20, poolFeeBps: 20, paused: false, flags: [] as string[] };

function full(): View {
  const bal: Record<number, bigint> = { 1: 0n, 2: 0n }, history: HistoryView[] = [], wallets = new Map<number, WalletView>();
  for (const [d, h, m, type, asset, text, w, out] of LOG) {
    const amount = parse(text, asset)!, time = at(d, h, m);
    if (type === "deposit" || type === "return") bal[asset]! += amount;
    if (type === "issue" || type === "withdraw" || type === "convert") bal[asset]! -= amount + FEE[asset]!;
    if (type === "convert") bal[1]! += S(out!);
    history.unshift({ type, asset, amount, time, signature: TX[type], ...(out && { amountOut: S(out) }), ...(w !== undefined && { address: W[w]!, walletIndex: w }) });
    if (type === "issue") wallets.set(w!, { index: w!, address: W[w!]!, state: "active", balance: LIVE[w!] ? S(LIVE[w!]!) : amount, issued: out ? S(out) : amount, time });
    if (type === "return") Object.assign(wallets.get(w!)!, { state: "returned", balance: 0n });
  }
  const list = [...wallets.values()].sort((a, b) => b.time - a.time), out = S("1") + FEE[1]!;
  list.unshift({ index: 0, address: W[0]!, state: "coming", issued: S("1"), time: TODAY });
  return { backedUp: true, synced: true, online: true, balance: { 1: { total: bal[1]!, available: bal[1]! - out }, 2: { total: bal[2]!, available: bal[2]! } }, relayFee: FEE, wallets: list, history, ops: [op({ id: "wait", kind: "issue", step: "scheduled", to: W[0]!, walletIndex: 0 }, 252)], terms: { ...terms } };
}
const empty = (): View => ({ ...full(), balance: { 1: { total: 0n, available: 0n }, 2: { total: 0n, available: 0n } }, wallets: [], history: [], ops: [], terms: { ...terms, active: 0 } });
const token = (v: View, wallets = 5) => {
  const plans = [{ name: "Free", minUsd: 0, wallets: 1, feeBps: 20 }, { name: "Holder", minUsd: 200, wallets: 5, feeBps: 10 }, { name: "Pro", minUsd: 2000, wallets: 25, feeBps: 5 }], me = plans[wallets === 5 ? 1 : 2]!;
  v.terms = { ...v.terms!, wallets, name: me.name, usd: wallets === 5 ? 312 : 2140, tokens: wallets === 5 ? "74285714286" : "509523809524", ...(wallets === 5 && { next: plans[2]! }), plans, token: { ca: "ZQSHtest1111111111111111111111111111111test", symbol: "ZQASH", decimals: 6, usd: 0.0042 } };
  return v;
};

type Make = () => State;
const start = (o: Partial<State> = {}, main = false): Make => () => ({ view: null, main, nav: { page: "home" }, wallets: ["Phantom", "Solflare", "Backpack"], ...o });
const saving = (acts: State["acts"]): Make => () => ({ view: { ...empty(), backedUp: false }, main: true, nav: { page: "home" }, ...(acts && { acts }) });
const home = (nav: Partial<Nav> = {}, edit?: (v: View) => void, o: Partial<State> = {}): Make => () => { const v = full(); edit?.(v); return { view: v, main: true, nav: { page: "home", ...nav }, ...o }; };
const add = (o: Partial<OpView>, main = true): Make => home({ panel: { at: "op", id: "d" } }, (v) => void v.ops.unshift(op({ id: "d", kind: "deposit", step: "wallet", amount: S("2"), from: MAIN, ...o })), { main });
const issue = (o: Partial<OpView>, left = 0, edit?: (v: View) => void): Make => home({ panel: { at: "op", id: "wait" } }, (v) => { v.ops = [op({ id: "wait", kind: "issue", step: "proof", to: W[0]!, walletIndex: 0, ...o }, left)]; edit?.(v); });
const other = (o: Partial<OpView>): Make => home({ panel: { at: "op", id: "r" } }, (v) => void v.ops.unshift(op({ id: "r", kind: "return", step: "done", seen: true, ...o })));
const wallet = (sel: number, app?: string, acts: State["acts"] = []): Make => home({ page: "wallets", sel, det: true }, undefined, { acts: [...(app ? [[`.app-t:has-text("${app}")`]] as [string][] : []), ...acts] });
const ready = (found: boolean): Make => home({ panel: { at: "op", id: "wait" } }, (v) => {
  Object.assign(v.wallets[0]!, { state: "active", balance: S("1") });
  v.balance[1] = { total: S("8.999"), available: S("8.999") };
  v.history.unshift({ type: "issue", asset: 1, amount: S("1"), address: W[0]!, walletIndex: 0, signature: TX.issue, time: TODAY });
  v.ops = [op({ id: "wait", kind: "issue", step: "done", to: W[0]!, walletIndex: 0 })];
}, { found });
const drops = (on: "on" | "off", main = true): Make => () => {
  const v = token(on === "on" ? full() : empty());
  v.terms!.flags = ["drops"];
  if (on === "on") {
    [[24, 18, 5, "0.01842117"], [23, 7, 41, "0.02210934"], [21, 22, 13, "0.00961"]].forEach(([d, h, m, a], i) => v.history.push({ type: "drop", asset: 2, amount: Z(a as string), time: at(d as number, h as number, m as number), signature: TX.drop.slice(0, -1) + (i + 1) }));
    v.history.sort((a, b) => b.time - a.time);
    v.balance[2]!.total += Z("0.05014051");
    v.balance[2]!.available += Z("0.05014051");
  }
  return { view: v, main, nav: { page: "drops" }, drops: on };
};
/** Returns of this week that are not round: the same sum stands in several places of Home and must look the same. */
const back = (list: string[], before?: string): Make => home({}, (v) => {
  const kept = v.history.filter((h) => h.type !== "return"), old = v.history.find((h) => h.type === "return")!;
  v.history = [...list.map((a, i) => ({ ...old, amount: S(a), time: at(24 - i, 9, 26), walletIndex: 4 + i, address: W[4 + i]!, signature: TX.return.slice(0, -1) + (i + 1) })), ...(before ? [{ ...old, amount: S(before), time: at(15, 9, 26), walletIndex: 10, address: W[10]! }] : []), ...kept];
  v.wallets = v.wallets.filter((w) => w.state !== "returned" || w.index < 4 + list.length);
  const total = list.reduce((a, x) => a + S(x), 0n);
  v.balance[1] = { total, available: total };
});
/** Hidden coins: amounts that are not round, one of them small. */
const COINS = { 300: { symbol: "ZQASH", decimals: 6 }, 301: { symbol: "TINY", decimals: 6 } };
const bags = (nav: Partial<Nav> = {}, acts: State["acts"] = [], others = 8, coin?: number): Make => home(nav, (v) => {
  learn(COINS);
  const bag = (asset: 300 | 301, amount: bigint, usd: number) => ({ asset, ...COINS[asset], name: COINS[asset].symbol, mint: W[9]!, total: amount, available: amount, max: amount, usd, deposits: 9, mine: 1, others });
  Object.assign(v, { bags: [bag(300, 1_234_567_891_234n, 0.0042), bag(301, 98_700n, 912)], takeFee: S("0.001"), orderFee: S("0.0011"), orderMin: S("0.05"), solUsd: 190, market: { open: true, room: S("40") } });
  if (__ORDERS__) Object.assign(v, { orders: [{ id: "o1", asset: 300, amount: 1_234_567_891_234n, deadline: now() + 400_000, time: now() - 900, state: "open", cancelling: false, parts: [{ amount: 617_283_945_617n, minOut: S("12.3456"), got: S("12.45671"), signature: TX.issue }, { amount: 617_283_945_617n, minOut: S("23.4567") }] }] });
  v.terms!.flags = ["bags", "orders"];
  v.history.unshift({ ...v.history[0]!, type: "hide" as never, asset: 300, amount: 1_234_567_891_234n, time: at(24, 20, 1) }, { ...v.history[0]!, type: "hide" as never, asset: 301, amount: 98_700n, time: at(24, 20, 0) });
}, { acts, ...(coin !== undefined && { coin }) });
/** A trade in every place the money can be. */
const perp = (o: Partial<PerpView>, more: Partial<PerpView>[] = [], nav: Partial<Nav> = { panel: { at: "perp", index: 2 } as never }): Make => home(nav, (v) => {
  const one = { index: 2, address: W[2]!, symbol: "ZEC", long: true, lev: 3, stage: "open", leaving: false, usd: 91_200_000n, at: { wallet: 0n, balance: 0n, trading: 91_170_000n }, ...o } as PerpView;
  v.perps = [one, ...more.map((x, i) => ({ ...one, index: 3 + i, address: W[3 + i]!, ...x }) as PerpView)];
  v.terms!.flags = ["perps"];
});
const POS = { long: true, size: "0.337", entry: 811.42, mark: 824.1, pnl: 4.27316, liq: 545.2137, funding: -0.0123 }, SHORT = { long: false, size: "123.45", entry: 140.18, mark: 146.02, pnl: -720.948, liq: 196.747, funding: 1.2345 };
const form = (acts: State["acts"], o: Partial<State> = {}): Make => home({ panel: { at: "perp", index: 2 } as never }, (v) => void (v.terms!.flags = ["perps"]), { acts, ...o });
/** Dark Supply on the Tiers page: nobody yet, a tier, a tier that waits for its wallets, hiding. */
const supply = (kind: "none" | "tier" | "waits", nav: Partial<Nav> = {}, acts: State["acts"] = [], main = true): Make => home({ page: "tiers", ...nav }, (v) => {
  token(v);
  learn({ 300: COINS[300] });
  const mine = kind === "none" ? 0n : 74_285_714_285n, plans = v.terms!.plans!, { name: _, next: __, ...t } = v.terms!;
  v.terms = { ...t, name: "Free", usd: 0, tokens: "0", next: plans[1]!, flags: ["bags", "drops", "supply"], feeBps: kind === "none" ? 20 : 10 };
  v.ops.unshift(op({ id: "d", kind: "hide", step: "wallet", asset: 300, amount: 50_000_000_000n, from: MAIN, seen: true }), op({ id: "h", kind: "hide", step: "done", asset: 300, amount: 50_000_000_000n, from: MAIN, seen: true }));
  if (__SUPPLY__) v.supply = { asset: 300, hidden: mine, nextPeriod: Date.UTC(2027, 0, 2) / 1000, ...(kind === "tier" && { kept: true }), all: { hidden: kind === "none" ? 0n : 38_412_345_678_901n, supply: 999_812_345_678_901n, vault: W[8]! }, ...(kind === "none" ? { next: { ...plans[1]!, more: 46_190_000_000n } } : { tier: plans[1]!, next: { ...plans[2]!, more: 387_614_285_715n }, drops: { of: 9, counted: 7 } }), ...(kind === "waits" && { ticketsFrom: Date.UTC(2027, 0, 2) / 1000 }) };
}, { acts, main });
/** The switch in the admin panel is off. */
const off = (m: Make): Make => () => { const s = m(); s.view!.terms!.flags = s.view!.terms!.flags.filter((x) => x !== "perps"); return { ...s, closed: true }; };
const AMOUNT = "#amount", ZEC = '[data-test="coin"]', KEY = '[data-test="key-text"]', PHANTOM: [string] = ['[data-test="wallet-Phantom"]'], OPEN: [string] = ['[data-test="key-submit"]'], SAVE: [string] = ['[data-test="save-key"]'], FILE: [string, string] = ['[data-test="key-input"]', "zqash-account-key.json"];

export const states: Record<string, Make> = {
  ...(__PERPS__ && {
    "perp-form": form([['[data-test="perp-price"]'], ["#amount", "1"]]), "perp-form-stock": form([['[data-test="perp-market-NVDA"]'], ['[data-test="perp-side-short"]'], ["#amount", "1.2"], ['[data-test="perp-lev-10"]']]), "perp-form-error": form([['[data-test="perp-price"]'], ["#amount", "9"]]), "perp-form-small": form([['[data-test="perp-price"]'], ["#amount", "0.01"]]), "perp-closed": form([], { closed: true }), "wallet-perp": home({ page: "wallets", sel: 2, det: true }, (v) => void (v.terms!.flags = ["perps"])),
    "perp-swap": perp({ stage: "swap", usd: 0n, sol: S("1.5"), at: { wallet: 0n, balance: 0n, trading: 0n } }), "perp-credit": perp({ stage: "credit", at: { wallet: 0n, balance: 0n, trading: 0n } }), "perp-between": perp({ stage: "in", at: { wallet: 0n, balance: 41_200_000n, trading: 50_000_000n }, problem: "network" }), "perp-open": perp({ position: POS }), "perp-loss": perp({ symbol: "NVDA", long: false, lev: 10, position: SHORT }),
    "perp-busy": perp({ stage: "out", leaving: true, closed: { size: "0.337" }, problem: "busy", at: { wallet: 0n, balance: 0n, trading: 95_268_000n } }), "perp-moved": perp({ stage: "stopped", problem: "price-moved" }), "perp-refused": perp({ stage: "stopped", problem: "refused" }), "perp-gone": perp({ stage: "stopped", problem: "gone", usd: 1_230_000n, at: { wallet: 0n, balance: 0n, trading: 1_230_000n } }), "perp-lost": perp({ stage: "stopped", problem: "gone", usd: 0n, at: { wallet: 0n, balance: 0n, trading: 0n } }), "perp-country": perp({ stage: "stopped", problem: "country", at: { wallet: 0n, balance: 91_170_000n, trading: 0n } }), "perp-gas": perp({ stage: "sell", leaving: true, problem: "no-gas", at: { wallet: 90_870_000n, balance: 0n, trading: 0n } }),
    "perp-closing": perp({ stage: "close", leaving: true, position: POS }), "perp-home": perp({ stage: "arrive", leaving: true, usd: 94_968_000n, closed: { size: "0.337", result: 4_068_000n }, at: { wallet: 0n, balance: 0n, trading: 0n } }), "perp-out": perp({ stage: "out", leaving: true, closed: { size: "0.337", result: 4_068_000n }, at: { wallet: 0n, balance: 0n, trading: 95_268_000n } }), "home-perps": perp({ position: POS }, [{ symbol: "NVDA", long: false, lev: 10, position: SHORT }, { index: 1, address: W[1]!, symbol: "BTC", stage: "stopped", problem: "price-moved" }], {}), "wallet-perp-off": off(home({ page: "wallets", sel: 2, det: true })), "wallet-perp-off-open": off(perp({ position: POS }, [], { page: "wallets", sel: 2, det: true })), "perp-form-off": off(form([])), "perp-look-asking": off(form([], { look: "hang" })), "perp-look-failed": off(form([], { look: "fail" })), "perp-open-off": off(perp({ position: POS })), "home-perps-off": off(perp({ position: POS }, [], {})), "home-perp-swap": perp({ stage: "swap", usd: 0n, sol: S("1.5"), at: { wallet: 0n, balance: 0n, trading: 0n } }, [], {}),
  }),
  ...(__SUPPLY__ && { supply: supply("tier"), "supply-none": supply("none"), "supply-waits": supply("waits"), "supply-hide": supply("tier", { panel: { at: "hide" } }, [["#amount", "50000"]]), "supply-hide-less": supply("none", { panel: { at: "hide" } }, [["#amount", "45000"]]), "supply-hide-guest": supply("none", { panel: { at: "hide" } }, [], false), "supply-op": supply("tier", { panel: { at: "op", id: "d" } }), "supply-done": supply("tier", { panel: { at: "op", id: "h" } }) }),
  drops: drops("on"), "drops-new": drops("off"), "drops-guest": drops("off", false),
  // Before the account. The names are those of the design.
  start: start(), wait: start({ wallet: "hang", acts: [PHANTOM] }), connected: start({}, true), making: start({ acts: [['[data-test="create"]']] }, true), error: start({ wallet: "deny", acts: [PHANTOM] }), "no-wallet": start({ wallets: ["Phantom", "Solflare"] }), more: start({ wallets: ["Phantom", "Solflare"], acts: [['[data-test="more-wallets"]']] }),
  "key-wrong": start({ key: "not-a-key", acts: [[KEY, "hello"], OPEN] }), "key-damaged": start({ key: "damaged", acts: [[KEY, "zq1q8f3m"], OPEN] }), "key-password": start({ key: "password-needed", acts: [FILE] }), "key-password-wrong": start({ key: "password-needed", acts: [FILE, ['[data-test="key-password"]', "qwerty"], OPEN] }),
  "save-1": saving([]), "save-password": saving([['[data-test="add-password"]']]), "save-2": saving([SAVE]), "save-2-paste": saving([SAVE, ['[data-test="key-paste"]']]), "save-2-wrong": saving([SAVE, FILE]), ready: () => ({ view: empty(), main: true, nav: { page: "home", start: "ready" } }), boot: start({ boot: "never" }), blocked: start({ boot: "fail" }),
  // The same forms when nobody else hides the coin, one, a few. "bag-hide": the wallet that goes back has the coin.
  ...Object.fromEntries([0, 1, 3].flatMap((n) => [[`bag-take-${n}`, bags({ panel: { at: "take", asset: 300 } as never }, [["#amount", "9999999"]], n)], [`bag-order-${n}`, bags({ panel: { at: "order", asset: 300 } as never }, [], n)], [`bag-hide-${n}`, bags({ panel: { at: "confirm", index: 3 } }, [], n, n)]])),
  "home-bags": bags(), "bag-take": bags({ panel: { at: "take", asset: 300 } as never }, [[AMOUNT, "9999999"]]), "bag-order": bags({ panel: { at: "order", asset: 300 } as never }), home: home(), "home-small": back(["0.0987"]), "home-mid": back(["12.3456"]), "home-long": back(["1234.5678"]), "home-longest": back(["1234.56789", "1034.56789", "2234.12345"], "0.0987"), "home-new": () => ({ view: empty(), main: true, nav: { page: "home" } }), "home-hidden": home({}, undefined, { acts: [[".eyeb"]] }), "home-loading": () => ({ view: { ...empty(), synced: false }, main: true, nav: { page: "home" } }), "home-offline": home({}, (v) => void (v.online = false)),
  add: home({ panel: { at: "add" } }, undefined, { acts: [[AMOUNT, "2"]] }), "add-error": home({ panel: { at: "add" } }, undefined, { acts: [[AMOUNT, "40"]] }), "add-connect": home({ panel: { at: "add" } }, undefined, { main: false, acts: [[AMOUNT, "1"]] }),
  "issue-zec": home({ panel: { at: "issue" } }, undefined, { acts: [[ZEC], [AMOUNT, "0.5"]] }), "issue-error": home({ panel: { at: "issue" } }, undefined, { acts: [[AMOUNT, "25"]] }), "issue-min": home({ panel: { at: "issue" } }, undefined, { acts: [[AMOUNT, "0.01"]] }),
  "issue-same": home({ panel: { at: "issue" } }, (v) => void (v.balance[1] = { total: S("14"), available: S("13.999") }), { acts: [[AMOUNT, "12"]] }), "add-closed": home({ panel: { at: "add" } }, (v) => void (v.terms!.paused = true)), "issue-limit": home({ panel: { at: "issue" } }, (v) => void (v.terms!.wallets = 4)), "issue-signin": home({ panel: { at: "issue" } }, undefined, { acts: [['[data-test="timing"]'], ['[data-test="issue"]']] }),
  withdraw: home({ panel: { at: "withdraw" } }, undefined, { acts: [['[data-test="to"]', W[9]!], [AMOUNT, "2"]] }), "withdraw-error": home({ panel: { at: "withdraw" } }, undefined, { acts: [['[data-test="to"]', "not-an-address"], [AMOUNT, "90"]] }),
  "op-confirm": () => ({ ...add({})(), acts: [['[data-test="continue"]']] }), "op-declined": add({ problem: "declined" }), "op-checking": add({ step: "checking" }), "op-adding": add({ step: "adding" }), "op-added": add({ step: "done", seen: true }),
  "op-proof": issue({}), "op-asking": issue({ step: "asking" }), "op-wait": issue({ step: "scheduled" }, 252), "op-sending": issue({ step: "sending" }), "op-queue": issue({ step: "sending", queue: { ahead: 3, wait: 140 } }), "op-swapping": issue({ step: "swapping", asset: 2, amount: Z("0.4") }), "op-problem": issue({ step: "sending", problem: "network" }), "op-new-proof": issue({ problem: "new-proof" }), "op-cancelled": issue({ step: "cancelled", seen: true }),
  "op-refunded": issue({ step: "refunded", asset: 2, amount: Z("0.4"), seen: true }, 0, (v) => { v.wallets.shift(); v.terms!.active--; }), "op-returning": other({ step: "adding", seen: false, amount: S("2.37"), walletIndex: 3 }), "op-returned": other({ amount: S("1.599"), walletIndex: 4 }), "op-withdrawn": other({ kind: "withdraw", amount: S("4"), to: W[9]! }),
  // Enough other people hide the coin for the forms not to call it few.
  "bag-take-5": bags({ panel: { at: "take", asset: 300 } as never }, [[AMOUNT, "9999999"]], 5), "bag-order-5": bags({ panel: { at: "order", asset: 300 } as never }, [], 5), "bag-hide-5": bags({ panel: { at: "confirm", index: 3 } }, [], 5, 5),
  reveal: ready(false), "reveal-found": ready(true),
  wallets: home({ page: "wallets" }), wallet: wallet(2), "wallet-terminal": wallet(2, "Axiom"), "wallet-basedbot": wallet(2, "BasedBot"), "wallet-key": wallet(2, "Backpack", [['[data-test="copy-key"]']]), "wallet-coming": wallet(0), "wallet-returned": wallet(4),
  "send-back-pick": home({ panel: { at: "pick" } }), "send-back": home({ panel: { at: "confirm", index: 3 } }), "send-back-tokens": home({ panel: { at: "confirm", index: 2 } }),
  history: home({ page: "history" }), "account-key": home({ page: "key" }), "sign-out": home({ page: "key", sure: true }), tiers: home({ page: "tiers" }, (v) => void token(v), { acts: [[AMOUNT, "2"]] }), "tiers-no-route": home({ page: "tiers" }, (v) => void token(v), { acts: [[AMOUNT, "2"]], noRoute: true }), "tiers-bought": home({ page: "tiers" }, (v) => void token(v, 25)), "tiers-guest": home({ page: "tiers" }, (v) => { token(v); const { name: _, next: __, ...t } = v.terms!; v.terms = t; }, { main: false }),
};
