// Dark Perps: the form on a fresh wallet, the open position, and the way back.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { money, parse, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import type { View, WalletView } from "../protocol.ts";
import { Action, Amount, Icon, Out, Panel, Row, Spinner, V, amountError } from "../ui/parts.tsx";
import { KEEP, LEAST, LEVERAGE, STOCKS, planOf, type PerpMarket, type PerpProblem, type PerpView, type Stage } from "./types.ts";

const usd = (x: number, most = 2) => (x < 0 ? "-$" : "$") + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: most });
const dollars = (micro: bigint) => usd(Number(micro) / 1e6);
const price = (x: number) => usd(x, x < 10 ? 4 : 2);
const micro = (x: number) => BigInt(Math.round(x * 1e6));
/** The money right now, wherever it is. */
const worthOf = (p: PerpView) => p.at.wallet + p.at.balance + p.at.trading;
/** The big number: dollars, or the margin in SOL until it is swapped. */
const sumOf = (p: PerpView) => { const x = worthOf(p) || p.usd; return !x && p.sol ? money(p.sol, 1) : dollars(x); };

const STEP: Record<Stage, string> = {
  swap: "Swapping SOL to USDC", deposit: "Sending USDC to GUM", credit: "GUM is adding your USDC", in: "Moving it to the trading account", order: "Placing your order", open: "Open", stopped: "Nothing is open",
  close: "Closing the position", out: "Taking money out of the trading account", home: "Asking GUM to send it back", arrive: "USDC is on its way to your wallet", sell: "Swapping USDC to SOL", back: "Sending it to your hidden balance",
};
/** Where the money is while the step runs. */
const WHERE: Record<Stage, string> = {
  swap: "on your fresh wallet, in SOL", deposit: "on your fresh wallet, in USDC", credit: "on its way to your GUM balance", in: "in your GUM balance", order: "in your GUM trading account", open: "in your GUM trading account", stopped: "with GUM",
  close: "in your GUM trading account", out: "in your GUM trading account", home: "in your GUM balance", arrive: "on its way to your fresh wallet", sell: "on your fresh wallet, in USDC", back: "on your fresh wallet, in SOL",
};
const PROBLEM: Record<PerpProblem, string> = {
  network: "No answer right now. We keep trying and check the balance before every step, so nothing is sent twice.",
  "price-moved": "The price moved too far from what you saw, so nothing was opened.",
  refused: "GUM refused this step. Try again, or bring the money back.",
  gone: "This position isn’t open anymore. It was closed somewhere else or liquidated.",
  country: "GUM Perps isn’t available in your country, so nothing was opened. You can bring the money back.",
  "no-gas": "This wallet is out of SOL for network fees. Send it about 0.005 SOL and it goes on by itself.",
  slow: "This takes longer than usual. We keep watching it.",
  busy: "GUM has too many requests right now. Your money stays where it’s shown here, and we keep trying. Nothing is sent twice.",
};
const FORWARD: Stage[] = ["swap", "deposit", "credit", "in", "order"], HOME: Stage[] = ["close", "out", "home", "arrive", "sell", "back"];
const title = (p: PerpView) => (p.symbol ? `${p.symbol} ${p.long ? "long" : "short"}` : "GUM balance");

/** On Home: every trade that is not back yet. */
export function Perps({ v, go }: { v: View; go: Go }) {
  return (
    <section className="card list en" style={{ "--n": 2, flex: "none", height: "auto" } as React.CSSProperties} aria-labelledby="h-pp" data-test="perps">
      <div className="hd"><h2 id="h-pp">Perps</h2></div>
      <div className="wl" style={{ margin: "12px 5px 14px", gridTemplateColumns: "minmax(0,1fr)" }}>{v.perps!.map((p) => (
        <div className="in wcard" key={p.index} data-test="perp" data-stage={p.stage}>
          <button type="button" className="main" onClick={() => go.panel({ at: "perp", index: p.index })} aria-label={`Open ${title(p)}`} />
          <span className="rnd" aria-hidden="true">{p.stage === "open" || p.stage === "stopped" ? <Icon n={p.problem ? "triangle-alert" : "layers"} /> : <Spinner />}</span>
          <div><b>{title(p)}{p.lev ? ` ${p.lev}x` : ""}</b><small style={{ display: "block" }}>{p.problem === "busy" ? "Waiting for GUM" : p.problem && p.stage !== "open" ? "Needs a look" : STEP[p.stage]}</small></div>
          <div className="r">{p.position ? <b style={{ color: p.position.pnl < 0 ? "var(--red, #b3261e)" : undefined }}><V>{(p.position.pnl > 0 ? "+" : "") + usd(p.position.pnl)}</V></b> : <b><V>{sumOf(p)}</V></b>}<small>{short(p.address)}</small></div>
        </div>
      ))}</div>
    </section>
  );
}

function useMarkets() {
  const [list, set] = useState<PerpMarket[]>(), [open, setOpen] = useState<boolean>();
  useEffect(() => {
    let on = true, t: ReturnType<typeof setTimeout>;
    // No answer means closed.
    void client.perpsGate().then((g) => on && setOpen(g.open), () => on && setOpen(false));
    const ask = () => void client.perpsMarkets().then((l) => on && set(l), () => {}).finally(() => on && (t = setTimeout(ask, 5000)));
    ask();
    return () => ((on = false), clearTimeout(t));
  }, []);
  return { list, open };
}
const Truth = ({ stock }: { stock: boolean }) => <p className="note" data-test="perp-truth">You can lose the whole margin. The trading engine is GUM Perps, not ours, and your money sits in an account there while you trade. The position and this wallet are public. Your main wallet isn’t shown.{stock && " This is only the price of the stock. You don’t own the stock."}</p>;

export function Perp({ v, w, p, back, go }: { v: View; w: WalletView; p: PerpView | undefined; back(): void; go: Go }) {
  return p ? <Trade p={p} back={back} go={go} /> : <Form v={v} w={w} back={back} go={go} />;
}
function Form({ v, w, back, go }: { v: View; w: WalletView; back(): void; go: Go }) {
  const { list, open } = useMarkets(), [symbol, setSymbol] = useState("ZEC"), [long, setLong] = useState(true), [lev, setLev] = useState(3), [text, setText] = useState("");
  // Money of this wallet that another device left with GUM. When there is some, its trade takes the place of this form.
  const [look, setLook] = useState<"asking" | "none" | "failed">("asking"), [turn, setTurn] = useState(0);
  useEffect(() => {
    let on = true;
    setLook("asking");
    void client.perpsLook(w.index).then(() => on && setLook("none"), () => on && setLook("failed"));
    return () => void (on = false);
  }, [w.index, turn]);
  const m = list?.find((x) => x.symbol === symbol), sol = list?.find((x) => x.symbol === "SOL")?.markPrice, have = w.balance, max = have !== undefined && have > KEEP ? ((have - KEEP) / 10_000n) * 10_000n : 0n, n = parse(text, 1);
  const inUsd = (x: bigint) => (sol ? (Number(x) / 1e9) * sol : 0), least = sol ? micro((LEAST / sol) * 1e3 * 1.0001 + 0.01) : 1n, margin = n ? inUsd(n) * 0.997 : 0;
  const error = amountError(n, 1, least, max, max < least ? "There isn’t enough SOL on this wallet for a trade." : `You can use up to ${money(max, 1)}. A little SOL stays for network fees.`);
  const plan = m && n && !error ? planOf(m, { long, lev, margin }) : undefined, closed = open === false, off = m && m.status !== "active";
  const pick = <T extends string | number>(all: readonly T[], now: T, set: (x: T) => void, name: (x: T) => string, test: string) => <div className="chips">{all.map((x) => <button key={x} type="button" aria-pressed={x === now} onClick={() => set(x)} data-test={`${test}-${x}`}>{name(x)}</button>)}</div>;
  const box = { padding: "13px 14px 12px" }, small = { color: "var(--mut)", fontSize: 13 };
  return (
    <Panel id={"perp" + w.index} title="Open a perp" back={back} size="lg" foot={closed ? undefined : <Action kind="y" disabled={!plan || !plan.size || !open || !!off} run={async () => { await client.perpsOpen(w.index, { symbol, long, lev, spend: n!, shown: micro(plan!.entry) }); go.panel({ at: "perp", index: w.index }); }} data-test="perp-open">{long ? "Go long" : "Go short"} {symbol}</Action>}>
      {look === "failed" ? <>
        <p className="error" role="alert" data-test="perp-look-failed">We couldn’t check this wallet with GUM. A position may still be open there.</p>
        <Action kind="s" run={() => setTurn(turn + 1)} data-test="perp-look">Check again</Action>
      </> : closed && <p className="txt" role="status" style={{ display: "flex", gap: 10, alignItems: "center" }} data-test={"perp-look-" + look}>{look === "asking" ? <><Spinner />Asking GUM about this wallet…</> : "GUM has no money from this wallet right now."}</p>}
      {closed && <p className="note" role="status" data-test="perp-closed">GUM Perps isn’t available where you are, or we couldn’t check it. New positions are closed for now. An open one can always be closed and sent back.</p>}
      <div className="in" style={box} role="group" aria-label="Market"><small style={small}>Market{m ? <>, now <b data-test="perp-price">{price(m.markPrice)}</b></> : ""}</small>
        {pick((list ?? []).map((x) => x.symbol), symbol, setSymbol, (x) => x, "perp-market")}
        {pick(["long", "short"] as const, long ? "long" : "short", (x) => setLong(x === "long"), (x) => (x === "long" ? "Long, goes up" : "Short, goes down"), "perp-side")}</div>
      <Amount id={1} text={text} set={setText} chips={[]} max={max} error={error} hint={n && sol ? `About ${usd(inUsd(n))}. This is all you can lose here.` : `On this wallet: ${have === undefined ? "…" : money(have, 1)}`} />
      <div className="in" style={box} role="group" aria-label="Leverage"><small style={small}>Leverage</small>{pick(LEVERAGE.filter((x) => !m || x <= m.maxLeverage), lev, setLev, (x) => `${x}x`, "perp-lev")}</div>
      {off && <p className="error" role="alert">This market is paused right now.</p>}
      {plan && <div className="rows" style={{ padding: "0 4px" }} data-test="perp-plan">
        <Row k="Position" v={`${usd(plan.value)}, ${plan.size.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${symbol}`} />
        <Row k="Entry price, about" v={price(plan.entry)} />
        <Row k="Liquidation price, about" v={plan.liq ? price(plan.liq) : "None"} />
        <Row k="GUM fees, open to withdrawal" v={usd(plan.fee * 2 + 0.3)} />
        <Row k="Swaps to USDC and back, up to" v={usd(margin * 0.01)} />
      </div>}
      <Truth stock={STOCKS.has(symbol)} />
      <p className="hint">Opening takes one to two minutes and a few steps. Our server passes on moving money in and out of the trading account, so it sees this wallet’s address and keeps no record of it. GUM and Jupiter see your IP address.{v.terms && v.terms.wallets > 1 ? ` One position per wallet, up to ${v.terms.wallets} at once.` : ""}</p>
    </Panel>
  );
}

function Trade({ p, back, go }: { p: PerpView; back(): void; go: Go }) {
  const { list } = useMarkets(), pos = p.position, m = list?.find((x) => x.symbol === p.symbol), total = worthOf(p), stopped = p.stage === "stopped", order = p.leaving || HOME.includes(p.stage) ? HOME : FORWARD, at = order.indexOf(p.stage);
  const again = stopped && !p.leaving && p.lev > 0 && total >= BigInt(LEAST - 1) * 1_000_000n && p.problem !== "gone" && p.problem !== "country" && m;
  const places = [["On your fresh wallet, USDC", p.at.wallet], ["In your GUM balance", p.at.balance], ["In your GUM trading account", p.at.trading]] as const;
  return (
    <Panel id={"trade" + p.index} title={`${title(p)}${p.lev ? ` ${p.lev}x` : ""}`} back={back} size="lg" foot={p.leaving ? undefined : <>
      {again && <Action kind="s" run={() => client.perpsAgain(p.index, micro(p.long ? m.bestAsk : m.bestBid))} data-test="perp-again">Try again at {price(p.long ? m.bestAsk : m.bestBid)}</Action>}
      <Action kind="y" run={() => client.perpsLeave(p.index)} data-test="perp-leave">{pos ? "Close and send back" : "Send it back"}</Action></>}>
      {pos ? <>
        <p className="big" data-test="perp-pnl" style={{ color: pos.pnl < 0 ? "var(--red, #b3261e)" : undefined }}><V>{(pos.pnl > 0 ? "+" : "") + usd(pos.pnl)}</V></p>
        <div className="rows" style={{ padding: "0 4px" }}>
          <Row k="Position" v={<V>{`${usd(Number(pos.size) * pos.mark)}, ${pos.size} ${p.symbol}`}</V>} />
          <Row k="Entry price" v={price(pos.entry)} />
          <Row k="Price now" v={price(pos.mark)} />
          <Row k="Liquidation price" v={<span data-test="perp-liq">{pos.liq ? price(pos.liq) : "None"}</span>} />
          {pos.funding !== 0 && <Row k="Funding so far" v={usd(pos.funding, 4)} />}
        </div>
      </> : <p className="big" data-test="perp-sum"><V>{sumOf(p)}</V></p>}
      {(p.stage !== "open" || p.leaving) && <div className="in" style={{ padding: "14px" }} role="status" data-test="perp-step" data-stage={p.stage}>
        <b style={{ display: "flex", gap: 10, alignItems: "center", fontWeight: 500 }}>{!stopped && <Spinner />}{STEP[p.stage]}</b>
        <small style={{ color: "var(--mut)", display: "block", marginTop: 4 }}>{at >= 0 && `Step ${at + 1} of ${order.length}. `}Your money is {WHERE[p.stage]}.</small>
      </div>}
      {p.closed && <div className="rows" style={{ padding: "0 4px" }} data-test="perp-result">
        <Row k="Position closed" v={<V>{`${p.closed.size} ${p.symbol}`}</V>} />
        {p.closed.result !== undefined && <Row k="Result, after trading fees" v={<V>{(p.closed.result > 0n ? "+" : "") + dollars(p.closed.result)}</V>} />}
        <Row k="GUM fee for the withdrawal" v="$0.30" />
        {p.stage === "arrive" && <Row k={`On its way to ${short(p.address)}`} v={<V>{dollars(p.usd)}</V>} />}
      </div>}
      {total > 0n && p.stage !== "open" && <div className="rows" style={{ padding: "0 4px" }} data-test="perp-places">{places.map(([k, x]) => <Row key={k} k={k} v={<V>{dollars(x)}</V>} />)}</div>}
      {p.problem && <p className={p.problem === "network" || p.problem === "slow" || p.problem === "busy" ? "note" : "error"} role="alert" data-test="perp-problem" data-problem={p.problem}>{PROBLEM[p.problem]}</p>}
      {!pos && p.stage !== "stopped" && <p className="hint">You can close this tab. It goes on from here when you open Zqash again.</p>}
      <Truth stock={STOCKS.has(p.symbol)} />
      <p className="hint">Wallet {short(p.address)}. If Zqash is ever down, <button type="button" className="link" onClick={() => go.wallet(p.index)} data-test="perp-key">copy its private key</button>, add it to Phantom and connect at <Out href="https://gum.ag/perps">gum.ag<Icon n="arrow-up-right" c="xs" /></Out>. The same position is there, and you can close it and withdraw.</p>
    </Panel>
  );
}
