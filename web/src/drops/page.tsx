// The Drops page: connect a holder wallet, what came, public numbers. Loaded separately and only when the update is on.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { config, solscan } from "../config.ts";
import { money, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { View } from "../protocol.ts";
import { Action, Art, Hidden, Icon, Out, Rnd, Row, V } from "../ui/parts.tsx";
import { HistRow, when } from "../ui/rows.tsx";
import type { DropsView } from "./types.ts";

const n = (i: number) => ({ "--n": i }) as React.CSSProperties;

export function Drops({ v, main, go }: { v: View; main: MainWallet | null; go: Go }) {
  const [d, setD] = useState<DropsView>(), [down, setDown] = useState(false), [turn, setTurn] = useState(0), [sure, setSure] = useState(false);
  const mine = v.history.filter((h) => h.type === "drop"), total = mine.reduce((a, h) => a + (h.asset === 2 ? h.amount : 0n), 0n), me = d?.me, symbol = v.terms?.token?.symbol ?? "the token";
  useEffect(() => {
    let on = true;
    setSure(false);
    const load = () => client.drops(main?.address ?? null).then((x) => on && (setD(x), setDown(false)), () => on && setDown(true));
    void load();
    const again = setInterval(load, 20_000);
    return () => ((on = false), clearInterval(again));
  }, [main?.address, turn]);
  const again = () => setTurn((x) => x + 1);
  return (
    <div className="two dr">
      <section className="card keyc en" aria-labelledby="h-dr">
        <div className="hd"><h1 id="h-dr">Drops</h1><Hidden /></div>
        {mine.length ? <div className="dr-sum"><p className="mut">Received so far</p><p className="fig" data-test="drops-total"><V>{money(total, 2, 8)}</V></p></div>
          : <p className="lead">Hold ${symbol}, and we send ZEC straight to your hidden balance. No staking, nothing is locked.</p>}
        {me?.connected ? <div className="in pick" data-test="drops-on"><Rnd n="check" /><span><b>{short(main!.address)} is connected</b><small>{me.saved ? <>Saved up for you: <V>{money(me.saved, 2, 8)}</V></> : `Since ${when(me.since ?? 0)}`}</small></span></div>
          : <ol className="how"><li>Connect the wallet that holds ${symbol}</li><li>Sign a message once. It’s free and moves no money</li><li>ZEC shows up here when we send a drop</li></ol>}
        {me?.connected ? <p className="hint">Your share follows your average balance between drops, so keep at least ${d!.minHoldUsd} of ${symbol} there. A small share is saved up until it’s worth sending.</p>
          : <p className="hint">You need at least ${d?.minHoldUsd ?? 20} of ${symbol} in that wallet. {mine.length > 0 && "Already connected on another device? Sign again to see it here."}</p>}
        <p className="hint">Payout amounts and ${symbol} balances are public, so someone can compare them and guess which payout is yours. When you withdraw, pick a different amount than you received.</p>
        <Art f="wallet" />
        <div className="push">
          {down && !d && <p className="error" role="alert">Drops don’t answer right now. Your balance is safe.</p>}
          {!main ? <Action kind="y" run={go.connect} data-test="drops-wallet">Connect wallet</Action>
            : !me?.connected ? <Action kind="y" disabled={!d} run={() => client.dropsJoin(main.address).then(again)} data-test="drops-join">Get drops for {short(main.address)}</Action>
            : sure ? <><p className="note" role="status">New drops stop coming to this wallet. What you received stays yours.</p><Action run={() => client.dropsLeave(main.address).then(again)} data-test="drops-leave-yes">Stop drops</Action><Action kind="w" run={() => setSure(false)}>Keep them</Action></>
            : <Action kind="w" run={() => setSure(true)} data-test="drops-leave">Stop drops for this wallet</Action>}
        </div>
      </section>
      <div className="colm">
        <section className="card list grow en" style={n(1)} aria-labelledby="h-dm">
          <div className="hd"><h2 id="h-dm">Your drops</h2>{mine.length > 0 && <span className="bdg">{mine.length}</span>}</div>
          {mine.length ? <div className="scr" tabIndex={0} aria-label="Your drops">{mine.map((h) => <HistRow key={h.signature} h={h} />)}</div>
            : <><div className="wl" style={{ margin: "12px 5px 0" }}><div className="in pick"><Rnd n="droplet" /><span><b>No drops yet</b><small>They come at different times. Some days there are none.</small></span></div></div><Art f="box" c="pad" /></>}
        </section>
        <section className="card list en" style={n(2)} aria-labelledby="h-dp">
          <div className="hd"><h2 id="h-dp">All drops</h2>{d && <Out className="link q" href={solscan("account", d.treasury)}>Drops wallet<Icon n="arrow-up-right" c="xs" /></Out>}</div>
          {d ? <>
            <div className="rows" style={{ margin: "6px 12px 0" }}>{(d.received > 0n || !d.receivedZec) && <Row k="SOL received for drops" v={money(d.received, 1)} />}{d.receivedZec > 0n && <Row k="ZEC received for drops" v={money(d.receivedZec, 2, 8)} />}<Row k="ZEC sent to holders" v={money(d.distributed, 2, 8)} /><Row k="Payouts" v={d.payouts} /></div>
            {d.income.length + d.sent.length > 0 && <div className="scr dr-tx" tabIndex={0} aria-label="Transactions of all drops">{[...d.income.map((x) => ({ at: x.at, sig: x.sig, text: x.asset === 2 ? "ZEC in" : "SOL in", sum: x.asset === 2 ? money(x.amount, 2, 8) : money(x.amount, 1) })), ...d.sent.map((x) => ({ at: x.at, sig: x.sig, text: "ZEC out", sum: money(x.amount, 2, 8) }))].sort((a, b) => b.at - a.at).slice(0, 40).map((x) => (
              <Out className="row" key={x.sig + x.text} href={solscan("tx", x.sig)}><span className="c1"><b>{x.text}</b><small>{when(x.at)}</small></span><span className="r">{x.sum}</span><Icon n="external-link" c="s" /></Out>
            ))}</div>}
          </> : <p className="day">{down ? "No answer yet, trying again." : "Loading…"}</p>}
          <p className="hint" style={{ padding: "8px 12px 14px" }}>Every payout is public, with its amount. We know which wallet it was for. Where you send it next, we can’t see. <a href={config.site.how + "#drops"}>How drops work</a></p>
        </section>
      </div>
    </div>
  );
}
