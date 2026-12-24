// Tier and purchase. Loaded separately and only when the token is on in the admin panel.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { solscan } from "../config.ts";
import { format, money, parse, short } from "../lib/money.ts";
import type { MainWallet } from "../lib/wallet.ts";
import { Action, Amount, Copy, Out, Panel, Row, amountError } from "../ui/parts.tsx";
import type { TermsView } from "./types.ts";
import "./plan.css";

const usd = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 1 ? 4 : n < 100 ? 2 : 0 });
const pct = (bps: number) => bps / 100 + "%";
const count = (raw: string, decimals: number) => (Number(raw) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 2 });
const MIN = 1_000_000n, CHIPS = ["0.5", "1", "2", "5"];

export default function Plan({ t, main, back, onConnect }: { t: TermsView; main: MainWallet | null; back(): void; onConnect(): void }) {
  const token = t.token!, [text, setText] = useState(""), [quote, setQuote] = useState<{ for: bigint; out: string; minOut: string; impactPct: number }>(), [have, setHave] = useState<bigint>(), [bought, setBought] = useState<string>(), [stale, setStale] = useState(false);
  const v = parse(text, 1), max = have === undefined ? undefined : have > 10_000_000n ? have - 10_000_000n : 0n;
  const error = amountError(v, 1, MIN, max, `Your wallet has ${money(have ?? 0n, 1)}. Keep a little for network fees.`);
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
  const q = quote && quote.for === v ? quote : undefined;
  return (
    <Panel title={main && t.name ? `You're on ${t.name}` : "Tiers"} back={back}>
      {main && t.name ? (
        <div className="rows">
          <Row k={`Your ${token.symbol}`} v={`${count(t.tokens ?? "0", token.decimals)} (${usd(t.usd ?? 0)})`} />
          <Row k="Active wallets" v={`${t.active} of ${t.wallets}`} />
          <Row k="Deposit fee" v={pct(t.feeBps)} />
          {t.next && <Row k={`To reach ${t.next.name}`} v={usd(Math.max(0, t.next.minUsd - (t.usd ?? 0))) + " more"} />}
        </div>
      ) : <p>Your tier depends on how much {token.symbol} your main wallet holds.</p>}
      <div className="tiers">
        <table>
          <thead><tr><th>Tier</th><th>{token.symbol} worth</th><th>Active wallets</th><th>Deposit fee</th></tr></thead>
          <tbody>{t.plans!.map((p) => <tr key={p.name} aria-current={main && p.name === t.name ? "true" : undefined}><th scope="row">{p.name}</th><td>{p.minUsd ? usd(p.minUsd) : "None"}</td><td>{p.wallets}</td><td>{pct(p.feeBps)}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="hint">Privacy is the same on every tier.</p>
      <section className="buy" aria-labelledby="buy">
        <h2 id="buy">Buy {token.symbol}</h2>
        {bought && <p className="note" role="status">Bought. {t.name && `You're on ${t.name} now.`} <Out href={solscan("tx", bought)}>Open on Solscan</Out></p>}
        <Amount id={1} text={text} set={setText} chips={CHIPS.map((c) => parse(c, 1)!).filter((c) => max === undefined || c <= max)} hint={error ? <span className="error">{error}</span> : have !== undefined ? `In your wallet: ${money(have, 1)}` : "Paid from your main wallet"} />
        {!!v && !error && <div className="rows">
          <Row k="You get, about" v={q ? `${count(q.out, token.decimals)} ${token.symbol}` : stale ? "No price right now" : "…"} />
          <Row k="At least" v={q ? `${count(q.minOut, token.decimals)} ${token.symbol}` : "…"} />
          {q && q.impactPct >= 1 && <Row k="Your order moves the price by" v={q.impactPct.toFixed(1) + "%"} />}
        </div>}
        {main
          ? <Action kind="gold" className="wide" disabled={!q || !!error} run={async () => { setBought(await client.buy(v!, q!.minOut, main.address)); setText(""); }} data-test="buy">Buy {v && !error ? `for ${format(v, 1)} SOL` : token.symbol}</Action>
          : <Action kind="gold" className="wide" run={onConnect}>Connect wallet</Action>}
        <p className="address hint">{token.symbol}: {short(token.ca)} <Copy text={token.ca} label="Copy address" /></p>
      </section>
    </Panel>
  );
}
