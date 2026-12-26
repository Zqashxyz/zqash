// Home: balance, amounts from the personal history, wallets and the last operations.
import { useState } from "react";
import { Bags } from "../bags/ui.tsx";
import { Orders } from "../orders/ui.tsx";
import { Perps } from "../perps/ui.tsx";
import { config } from "../config.ts";
import { format, money } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import { activeWallets, cameBack, isEmpty, isLoading, liveOps, outTrading, week } from "../lib/stats.ts";
import type { View } from "../protocol.ts";
import type { IconName } from "./icons.ts";
import { Art, Cat, Coin, Hidden, Icon, Logo, Out, Rnd, V, useMenu } from "./parts.tsx";
import { HistRow, OpRow, WalletRow } from "./rows.tsx";

interface Props {
  v: View;
  go: Go;
  /** how much one operation can take, by coin */
  max: Record<number, bigint | undefined>;
  covered: boolean;
  cover(): void;
}
const n = (i: number) => ({ "--n": i }) as React.CSSProperties;

function Balance({ v, go, max, covered, cover }: Props) {
  const sol = v.balance[1]!, zec = v.balance[2]!, loading = isLoading(v), empty = isEmpty(v), active = activeWallets(v);
  const lines = sol.total || !zec.total ? [money(sol.total, 1), ...(zec.total ? [money(zec.total, 2)] : [])] : [money(zec.total, 2)];
  const enough = ([1, 2] as const).find((id) => (max[id] ?? 0n) >= config.assets[id].minIssue);
  const quick: { name: string; icon: IconName; run(): void; off: boolean; test?: string }[] = [
    { name: "Add funds", icon: "plus", run: () => go.panel({ at: "add" }), off: false, test: "go-add" },
    { name: "Fresh wallet", icon: "wallet-cards", run: () => go.panel({ at: "issue" }), off: empty, test: "go-issue" },
    { name: "Send it back", icon: "undo-2", run: () => (active.length === 1 ? go.sendBack(active[0]!.index) : go.panel({ at: "pick" })), off: !active.length, test: "go-back" },
    { name: "Withdraw", icon: "arrow-up-from-line", run: () => go.panel({ at: "withdraw" }), off: empty, test: "go-withdraw" },
  ];
  return (
    <section className="card bal en o1" style={{ ...n(0), order: 0 }} aria-label="Balance">
      <div className="hd"><Rnd n="wallet" c="t" /><h1>Balance</h1><Hidden />{!empty && <button type="button" className="rnd arrow tr" onClick={() => go.page("history")} aria-label="Open history" data-tip="Open history"><Icon n="arrow-up-right" c="s" /></button>}</div>
      {loading ? <><p className="stay" role="status">Opening your account…</p><span className="sk" style={{ width: 180, height: 38, marginTop: 20 }} /></>
        : empty ? <p className="stay">Add SOL or ZEC. Your balance stays hidden.</p>
        : <>
          <div className="sum"><span className="fig" data-test="balance"><V run>{lines[0]!}</V></span><button type="button" className="eyeb" onClick={cover} aria-pressed={covered} aria-label={covered ? "Show amounts" : "Hide amounts"} data-tip={covered ? "Show amounts" : "Hide amounts"}><Icon n={covered ? "eye" : "eye-off"} /></button></div>
          <p className="sum2" data-test="balance-2">{lines[1] && <V run>{lines[1]}</V>}</p>
          {enough && <button type="button" className="lim" onClick={() => { go.panel({ at: "issue" }); setTimeout(() => document.querySelector<HTMLInputElement>("#amount")?.select()); }}><Icon n="info" c="xs" />For a new wallet, up to <b><V>{money(max[enough]!, enough)}</V></b><Icon n="chevron-right" c="xs" /></button>}
        </>}
      <div className="qa"><h2>Quick actions</h2><ul>{quick.map((q, i) => (
        <li key={q.name} className={i === (empty ? 0 : 1) ? "fresh" : ""}><button type="button" onClick={q.run} disabled={q.off || (loading && i > 0)} data-test={q.test}><span className="rnd h"><Icon n={q.icon} /></span>{q.name}</button></li>
      ))}</ul></div>
    </section>
  );
}
function Small({ v }: { v: View }) {
  const out = outTrading(v), back = cameBack(v);
  return (
    <div className="pair en o4" style={n(1)}>
      <section className="card"><h2>Out trading</h2><p><span className="fig" data-test="out"><V run>{out.count ? money(out.total, 1) : "Nothing"}</V></span><span className="bdg">{out.count} active</span></p></section>
      <section className="card"><h2>Came back</h2><p><span className="fig" data-test="came-back"><V run>{back.count ? money(back.total, 1) : "Nothing"}</V></span><span className="bdg t">{back.count} {back.count === 1 ? "time" : "times"}</span></p></section>
    </div>
  );
}
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function Week({ v, covered }: { v: View; covered: boolean }) {
  const menu = useMenu<HTMLDivElement>(), [ago, setAgo] = useState(0), [picked, pick] = useState<number>();
  const d = week(v, ago), top = d.reduce((a, b) => (b > a ? b : a), 0n), total = d.reduce((a, b) => a + b, 0n), day = picked !== undefined && d[picked] ? picked : top ? d.indexOf(top) : -1;
  return (
    <section className="card week en o5" style={n(2)}>
      <div className="hd"><h2>Sent back</h2><div className="pw" ref={menu.box}>
        <button type="button" className="pill" onClick={() => menu.set(!menu.open)} aria-haspopup="true" aria-expanded={menu.open}>{ago ? "Last week" : "This week"}<Icon n="chevron-down" c="xs" /></button>
        {menu.open && <div className="pop" style={{ width: 160 }}>{["This week", "Last week"].map((t, i) => <button key={t} type="button" className="pi" aria-current={ago === i} onClick={() => { setAgo(i); pick(undefined); menu.set(false); }}>{t}</button>)}</div>}
      </div></div>
      <div className="wk">
        <div><p className="fig" data-test="week"><V run>{total ? money(total, 1) : "Nothing"}</V></p><p className="d"><Icon n="calendar-days" c="xs" />{day >= 0 ? <>{DAYS[day]}, <V>{money(d[day]!, 1)}</V></> : "No wallets came back"}</p></div>
        <div className="bars" role="group" aria-label="Sent back by day" key={ago}>{d.map((x, i) => (
          <button key={i} type="button" className="bar" style={{ "--h": covered || !top ? 0 : Number((x * 1000n) / top) / 1000 } as React.CSSProperties} disabled={!x} aria-pressed={i === day} onClick={() => pick(i)} aria-label={`${DAYS[i]}, ${x ? (covered ? "hidden" : money(x, 1)) : "nothing"}`}>
            <i style={{ "--i": i } as React.CSSProperties} />{x ? <em><V>{format(x, 1)}</V></em> : null}<span>{DAYS[i]![0]}</span>
          </button>
        ))}</div>
      </div>
    </section>
  );
}
export const NoWallets = () => <><div className="wl" style={{ margin: "12px 5px 0" }}><div className="in pick"><Rnd n="wallet-cards" /><span><b>No wallets out</b><small>Get a fresh one whenever you want to trade.</small></span></div></div><Art f="wallet" c="pad" /></>;
function Wallets({ v, go }: { v: View; go: Go }) {
  const live = v.wallets.filter((w) => w.state !== "returned"), gone = v.wallets.filter((w) => w.state === "returned");
  return (
    <section className="card list lw grow en o2" style={n(4)} aria-labelledby="h-w">
      <div className="hd"><h2 id="h-w">Your wallets</h2><button type="button" className="link q" onClick={() => go.page("wallets")}>View all</button></div>
      {live.length ? <div className="scr" style={{ margin: 0 }} tabIndex={-1}>
        <div className="wl" style={{ margin: "12px 0 0", padding: "0 5px 4px" }}>{live.map((w) => <WalletRow key={w.index} v={v} w={w} go={go} />)}</div>
        {gone.length > 0 && <div className="past"><p className="day">Sent back</p><div className="wl" style={{ margin: "4px 0 14px", padding: "0 5px" }}>{gone.slice(0, 20).map((w) => <WalletRow key={w.index} v={v} w={w} go={go} />)}</div></div>}
      </div> : <NoWallets />}
    </section>
  );
}
function New(p: Props) {
  const steps = [
    { b: "Add funds", t: "SOL or ZEC goes into your hidden balance.", pic: <svg viewBox="0 0 150 96"><Coin id={1} c="" x={0} y={5} width={86} height={86} /><circle cx="107" cy="48" r="48" fill="#F4F0E7" /><Coin id={2} c="" x={64} y={5} width={86} height={86} /></svg>, ex: [1, 2].map((id) => <span className="pill" key={id}>From {money(config.assets[id as 1 | 2].minDeposit, id)}</span>) },
    { b: "Get a fresh wallet", t: "It arrives with SOL on it, ready for any terminal.", pic: <img src="/art/wallet.svg" alt="" />, ex: config.wallets.filter((a) => a.terminal).map((a) => <Out key={a.name} href={a.url} className="lgl" aria-label={`${a.name}, opens in a new tab`} data-tip={a.name}><Logo src={a.icon} s={32} /></Out>) },
    { b: "Send it back", t: "Done trading? The money returns to your hidden balance.", pic: <img src="/art/box.svg" alt="" />, ex: <span className="pill">Sell your tokens first</span> },
  ];
  const ops = liveOps(p.v);
  return (
    <div className="two nw">
      <Balance {...p} />
      {ops.length > 0 && <section className="card list ph en" style={{ ...n(1), padding: 6 }} aria-label="In progress">{ops.map((o) => <OpRow key={o.id} o={o} go={p.go} />)}</section>}
      <section className="moto en" style={n(1)}><p>Hide like Zcash.<br />Survive quantum.</p><Cat c="" /></section>
      <section className="card guide en" style={{ ...n(2), gridColumn: "1/-1" }} aria-labelledby="h-g"><h2 id="h-g">How a trade goes</h2>
        <ol>{steps.map((s, i) => <li key={s.b}><div className="pic" aria-hidden="true">{s.pic}</div><b><i className="num">{i + 1}</i>{s.b}</b><span className="d">{s.t}</span><div className="ex">{s.ex}</div></li>)}</ol>
      </section>
    </div>
  );
}
const Bone = ({ w, h, c = "", ...s }: { w?: number; h: number; c?: string } & React.CSSProperties) => <span className={`sk ${c}`} style={{ width: w, height: h, ...s }} />;
const Loading = (p: Props) => (
  <div className="two hm">
    <div className="colm"><Balance {...p} />
      <section className="card list hist grow"><div className="hd"><h2>History</h2></div>{Array.from({ length: 16 }, (_, i) => <div className="row" key={i}><Bone c="c" w={44} h={44} /><span><Bone w={110} h={13} display="block" /><Bone w={76} h={11} display="block" marginTop={7} /></span><Bone c="r" w={62} h={13} /></div>)}</section>
    </div>
    <div className="colm">
      <div className="pair">{["Out trading", "Came back"].map((t) => <section className="card" key={t}><h2>{t}</h2><Bone w={110} h={24} /></section>)}</div>
      <section className="card week"><div className="hd"><h2>Sent back</h2></div><div className="wk"><Bone w={130} h={34} /><Bone h={60} flex="1 1 170px" marginLeft={20} /></div></section>
      <section className="card list grow lw"><div className="hd"><h2>Your wallets</h2></div><div className="wl" style={{ margin: "12px 5px 0" }}>{Array.from({ length: 9 }, (_, i) => <div className="in wcard" key={i}><Bone c="c" w={46} h={46} /><Bone w={120} h={14} /></div>)}</div></section>
    </div>
  </div>
);
export function Home(p: Props) {
  const { v, go } = p, ops = liveOps(v);
  if (isLoading(v)) return <Loading {...p} />;
  if (isEmpty(v)) return <New {...p} />;
  return (
    <div className="two hm">
      <div className="colm">
        <Balance {...p} />
        {ops.length > 0 && <section className="card list ph en o1" style={{ ...n(1), padding: 6 }} aria-label="In progress">{ops.map((o) => <OpRow key={o.id} o={o} go={go} />)}</section>}
        {__PERPS__ && !!v.perps?.length && <Perps v={v} go={go} />}
        {__BAGS__ && !!v.bags?.length && <Bags v={v} go={go} />}
        {__ORDERS__ && !!v.orders?.length && <Orders v={v} />}
        <section className="card list hist grow en o3" style={n(3)} aria-labelledby="h-h">
          <div className="hd"><h2 id="h-h">History</h2><button type="button" className="link q" onClick={() => go.page("history")}>View all</button></div>
          <div className="hd" style={{ minHeight: 0 }}><p>Only you see this list.</p></div>
          <div className="scr" tabIndex={-1}>{ops.map((o) => <OpRow key={o.id} o={o} go={go} />)}{v.history.slice(0, 30).map((h, i) => <HistRow key={h.type + h.signature + (v.history.length - i)} h={h} />)}</div>
        </section>
      </div>
      <div className="colm"><Small v={v} /><Week v={v} covered={p.covered} /><Wallets v={v} go={go} /></div>
    </div>
  );
}
