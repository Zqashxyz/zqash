// Tiers and purchase. Loaded separately and only when the token is on in the admin panel.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { solscan } from "../config.ts";
import { format, money, parse, short } from "../lib/money.ts";
import type { MainWallet } from "../lib/wallet.ts";
import { Action, Amount, Copy, Out, Panel, Row, amountError, pct } from "../ui/parts.tsx";
import type { TierInfo } from "../supply/types.ts";
import type { TermsView } from "./types.ts";

const usd = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 1 ? 4 : n < 100 ? 2 : 0 });
const count = (raw: string, decimals: number, n = Number(raw) / 10 ** decimals) => n.toLocaleString("en-US", { maximumFractionDigits: n < 1000 ? 2 : 0 });
/** Three digits are enough for a number that follows the price. */
const round = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 }).format(n);
const MIN = 1_000_000n, CHIPS = ["0.5", "1", "2", "5"];

/** dark: the tier of hidden tokens. The better one of the two counts. */
export function Tiers({ t: terms, main, dark }: { t: TermsView; main: MainWallet | null; dark?: TierInfo | undefined }) {
  const best = __SUPPLY__ && dark && dark.minUsd > ((main && terms.plans!.find((p) => p.name === terms.name)?.minUsd) || 0) ? dark : undefined, t = best ? { ...terms, name: best.name } : terms;
  const token = t.token!, mine = (!!main || !!best) && !!t.name, have = t.usd ?? 0;
  return (
    <section className="card wide tp en" aria-labelledby="h-t">
      <div className="hd" style={{ padding: 0 }}><h1 id="h-t">{mine ? `You're on ${t.name}` : "Tiers"}</h1></div>
      {best ? <p className="txt" style={{ marginTop: 8 }}>{__SUPPLY__ ? `Thanks to the ${token.symbol} you hid.` : ""}</p> : mine ? <div className="in" style={{ padding: 18, marginTop: 14 }}>
        <div className="hd"><b style={{ fontWeight: 500 }}>Your {token.symbol}</b><span>{count(t.tokens ?? "0", token.decimals)} ({usd(have)})</span></div>
        {t.next && <><div className="meter" style={{ background: "var(--soft)", marginTop: 12 }}><i style={{ width: `${Math.min(100, Math.round((have / t.next.minUsd) * 100))}%` }} /></div><p className="hint" style={{ marginTop: 9 }}>To reach {t.next.name}: {usd(Math.max(0, t.next.minUsd - have))} more</p></>}
      </div> : <p className="txt" style={{ marginTop: 8 }}>Your tier depends on how much {token.symbol} your main wallet holds.</p>}
      <div className="tiers">{t.plans!.map((p) => {
        const on = mine && p.name === t.name;
        return (
          <article className="tier" data-on={on} key={p.name}><h3>{p.name}{on && <span className="bdg">Yours</span>}</h3>
            <div className="sq" aria-hidden="true">{Array.from({ length: 25 }, (_, i) => <i key={i} className={i < p.wallets ? "on" : ""} style={{ "--i": i } as React.CSSProperties} />)}</div>
            <dl><div><dt>{token.symbol} worth</dt><dd>{p.minUsd ? usd(p.minUsd) : "None"}</dd></div>{token.usd && t.plans!.some((x) => x.minUsd) ? <div><dt>Today that is about</dt><dd>{p.minUsd ? `${round(p.minUsd / token.usd)} ${token.symbol}` : "0"}</dd></div> : null}<div><dt>Active wallets</dt><dd>{p.wallets}</dd></div><div><dt>Deposit fee</dt><dd>{pct(p.feeBps)}</dd></div></dl>
          </article>
        );
      })}</div>
      <p className="txt" style={{ marginTop: 16 }}>Privacy is the same on every tier.</p>
    </section>
  );
}

export function Buy({ t, main, onConnect, back }: { t: TermsView; main: MainWallet | null; onConnect(): void; back?: () => void }) {
  const token = t.token!, [text, setText] = useState(""), [quote, setQuote] = useState<{ for: bigint; out: string; minOut: string; impactPct: number }>(), [have, setHave] = useState<bigint>(), [bought, setBought] = useState<string>(), [stale, setStale] = useState(false);
  const v = parse(text, 1), max = have === undefined ? undefined : have > 10_000_000n ? have - 10_000_000n : 0n;
  const error = amountError(v, 1, MIN, max, `Your wallet has ${money(have ?? 0n, 1)}. Keep a little for network fees.`), ok = !!main && !!v && !error;
  useEffect(() => {
    let on = true;
    setHave(undefined);
    if (main) client.mainBalance(main.address).then((b) => on && setHave(b[1]!), () => {});
    return () => void (on = false);
  }, [main?.address, bought]);
  useEffect(() => {
    if (!v || error) return setQuote(undefined);
    let on = true;
    const load = () => client.buyQuote(v).then((q) => on && (setQuote({ for: v, ...q }), setStale(false)), () => on && setStale(true));
    const first = setTimeout(load, 300), again = setInterval(load, 10_000);
    return () => ((on = false), clearTimeout(first), clearInterval(again));
  }, [text, error]);
  // No route yet, usually in the first minutes of the coin: the way to buy it leads to pump.fun instead of a dead button.
  const q = quote && quote.for === v ? quote : undefined, away = ok && !q && stale;
  return (
    <Panel id="buy" title={`Buy ${token.symbol}`} back={back} foot={<>
      {away ? <Out className="btn y" href={`https://pump.fun/coin/${token.ca}`}>Buy {token.symbol} on pump.fun</Out> : main ? <Action kind="y" disabled={!q || !!error} run={async () => { setBought(await client.buy(v!, q!.minOut, main.address)); setText(""); }} data-test="buy">Buy {ok ? `for ${format(v, 1, 9)} SOL` : token.symbol}</Action> : <Action kind="y" run={onConnect}>Connect wallet</Action>}
      <p className="sub" style={{ justifyContent: "center" }}>{token.symbol}: {short(token.ca)} <Copy text={token.ca} label="Copy address" /></p>
    </>}>
      {bought && <p className="note" role="status">Bought. {t.name && `You're on ${t.name} now.`} <Out href={solscan("tx", bought)}>Open on Solscan</Out></p>}
      <Amount id={1} text={text} set={setText} chips={CHIPS.map((c) => parse(c, 1)!).filter((c) => max === undefined || c <= max)} error={error} hint={have !== undefined ? `In your wallet: ${money(have, 1)}` : "Paid from your main wallet"} />
      {away && <p className="note" role="status">No price here right now. You can buy {token.symbol} on pump.fun.</p>}
      {ok && !away && <div className="rows" style={{ padding: "0 4px" }}>
        <Row k="You get, about" v={q ? `${count(q.out, token.decimals)} ${token.symbol}` : "…"} />
        <Row k="At least" v={q ? `${count(q.minOut, token.decimals)} ${token.symbol}` : "…"} />
        {q && q.impactPct >= 1 && <Row k="Your order moves the price by" v={q.impactPct.toFixed(1) + "%"} />}
      </div>}
    </Panel>
  );
}
