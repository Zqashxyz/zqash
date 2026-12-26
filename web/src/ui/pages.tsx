// Pages next to Home: wallets, history, account key.
import { useEffect, useState } from "react";
import { client, forgetNow } from "../client.ts";
import { config, solscan } from "../config.ts";
import { money } from "../lib/money.ts";
import { saveFile } from "../lib/keyfile.ts";
import type { Go } from "../lib/nav.ts";
import { liveOps, returning, waiting, worth } from "../lib/stats.ts";
import { perpsOn } from "../perps/types.ts";
import { forgetWallet } from "../lib/wallet.ts";
import type { HistoryView, View, WalletView } from "../protocol.ts";
import type { IconName } from "./icons.ts";
import { NoWallets } from "./home.tsx";
import { Action, Art, Copy, Hidden, Icon, Logo, Out, V, appLabel, say } from "./parts.tsx";
import { HistRow, OpRow, TYPE, WalletRow } from "./rows.tsx";

const n = (i: number) => ({ "--n": i }) as React.CSSProperties;

export function Wallets({ v, go, sel, det, phone, back }: { v: View; go: Go; sel: number | undefined; det: boolean | undefined; phone: boolean; back(): void }) {
  const live = v.wallets.filter((w) => w.state !== "returned"), gone = v.wallets.filter((w) => w.state === "returned"), w = v.wallets.find((x) => x.index === sel) ?? live.find((x) => x.state === "active") ?? live[0] ?? gone[0];
  if (!w) return <div className="two one"><section className="card list lw en"><div className="hd"><h1>Your wallets</h1></div><NoWallets /></section></div>;
  const list = (
    <section className="card list all en" style={n(0)} aria-labelledby="h-ws">
      <div className="hd"><h1 id="h-ws">Your wallets</h1>{v.terms && <span className="bdg">{v.terms.active} of {v.terms.wallets} in use</span>}</div>
      <div className="scr" style={{ marginTop: 0 }} tabIndex={-1}>
        <div className="wl" style={{ margin: "12px 5px 0" }}>{live.map((x) => <WalletRow key={x.index} v={v} w={x} go={go} on={!phone && x === w} />)}</div>
        {gone.length > 0 && <><p className="day" style={{ paddingTop: 18 }}>Sent back</p><div className="wl" style={{ margin: "4px 5px 14px" }}>{gone.map((x) => <WalletRow key={x.index} v={v} w={x} go={go} on={!phone && x === w} />)}</div></>}
      </div>
    </section>
  );
  if (phone) return det ? <div className="two wp"><Detail key={w.index} v={v} w={w} go={go} back={back} /></div> : <div className="two">{list}</div>;
  return <div className="two wp">{list}<Detail key={w.index} v={v} w={w} go={go} /></div>;
}
function Detail({ v, w, go, back }: { v: View; w: WalletView; go: Go; back?: () => void }) {
  const [app, setApp] = useState(config.wallets[0]!), [shown, setShown] = useState(""), [copied, setCopied] = useState(false);
  const busy = returning(v, w), op = waiting(v, w), own = v.history.filter((x) => x.walletIndex === w.index), active = w.state === "active", gone = w.state === "returned", perp = __PERPS__ && v.perps?.find((x) => x.index === w.index);
  useEffect(() => void client.inspect(w.index).catch(() => {}), [w.index]);
  async function copyKey() {
    const k = await client.walletSecret(w.index);
    try {
      await navigator.clipboard.writeText(k);
      setCopied(true);
      say("Private key copied");
      setTimeout(() => setCopied(false), 3000);
    } catch {
      setShown(k);
    }
  }
  return (
    <section className="card det en" style={n(1)} aria-labelledby="h-d">
      <div className="hd" style={{ justifyContent: "flex-start" }}>{back && <button type="button" className="back" onClick={back} aria-label="Back"><Icon n="chevron-left" c="s" /></button>}<h2 id="h-d">{gone ? "Wallet sent back" : "Your fresh wallet"}</h2><span className="sp" /><span className={`bdg ${active ? "" : "t"}`}>{active ? "Active" : gone ? "Empty" : "On its way"}</span></div>
      {!gone && <p className="big"><V>{money(worth(w), 1)}</V></p>}
      <div className="addr"><span>{w.address}</span><Copy text={w.address} /></div>
      <div className={active ? "duo" : ""}>
        <Out className="btn w" href={solscan("account", w.address)}><Icon n="external-link" c="s" />Open on Solscan</Out>
        {active && (busy ? <Action run={() => go.op(busy.id)}>Sending it back…</Action> : <Action run={() => go.sendBack(w.index)} data-test="send-back"><Icon n="undo-2" c="s" />Send it back</Action>)}
      </div>
      {__PERPS__ && active && !busy && (perp || perpsOn(v)) && <Action kind="w" run={() => go.panel({ at: "perp", index: w.index })} data-test="go-perp"><Icon n="layers" c="s" />{perp ? "See your perp" : "Open a perp"}</Action>}
      {/* The switch is off and this device knows nothing: a position opened on another one must still have a way out. GUM is asked about this wallet only after the click. */}
      {__PERPS__ && active && !busy && !perp && !perpsOn(v) && <p className="hint">Opened a perp from this wallet on another device? <button type="button" className="link" onClick={() => go.panel({ at: "perp", index: w.index })} data-test="find-perp">Find it</button></p>}
      {active && <p className="hint">Always return money this way. A direct transfer to your main wallet links the two.</p>}
      {w.state === "coming" ? <>
        <p className="txt">{op?.step === "scheduled" ? `${money(w.issued || op.amount, w.issued ? 1 : op.asset)} leaves the pool at a random time. The proof is ready, so you can close this tab.` : "It arrives with SOL on it."}</p>
        {op && <Action kind="w" run={() => go.op(op.id)}>See where it is</Action>}
      </> : <>
        <h2 style={{ marginTop: 6 }}>Add it to your wallet</h2>
        <div className="apps" role="group" aria-label="Wallet app">{config.wallets.map((a) => (
          <div className="app-w" key={a.name}><button type="button" className="app-t" onClick={() => setApp(a)} aria-pressed={a === app}><Logo src={a.icon} s={32} />{appLabel(a)}</button><Out href={a.url} className="app-l" aria-label={`Open ${appLabel(a)} in a new tab`}><Icon n="arrow-up-right" c="xs" /></Out></div>
        ))}</div>
        <ol className="how" key={app.name}>{app.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <div className="duo k2"><Action kind="w" run={copyKey} data-test="copy-key"><Icon n={copied ? "check" : "key-round"} c="s" />{copied ? "Private key copied" : "Copy private key"}</Action><Out className="btn w" href={app.url}><Logo src={app.icon} s={24} />Open {appLabel(app)}<Icon n="arrow-up-right" c="s" /></Out></div>
        {shown && <label className="field">Private key<input readOnly value={shown} onFocus={(e) => e.target.select()} /></label>}
        <p className="hint">This key opens only this wallet. Your main wallet and account key stay out of it.</p>
      </>}
      <div className="fill">
        {own.length > 0 && <div className="own"><h2>On this wallet</h2><div className="scr" tabIndex={-1}>{own.map((h) => <HistRow key={h.type + h.signature} h={h} />)}</div></div>}
        <Art f={gone ? "box" : "wallet"} c={gone ? "" : "p"} />
      </div>
    </section>
  );
}

export function History({ v, go }: { v: View; go: Go }) {
  const [f, setF] = useState<"all" | HistoryView["type"]>("all"), list = v.history.filter((h) => f === "all" || h.type === f), ops = f === "all" ? liveOps(v) : [];
  const day = (h: HistoryView) => (h.time ? new Date(h.time * 1000).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : "");
  return (
    <section className="card wide en" aria-labelledby="h-hi">
      <div className="hd"><div><h1 id="h-hi">History</h1><p className="mut" style={{ fontSize: 13, lineHeight: "18px" }}>Only you see this list.</p></div><Hidden /></div>
      <div className="filt" role="group" aria-label="Show">{(["all", "deposit", "issue", "return", "withdraw", "convert", "refund", "drop", ...((__BAGS__ ? ["hide", "take", "topup"] : []) as ("hide" | "take" | "topup")[]), ...((__ORDERS__ ? ["placed", "sold", "unsold"] : []) as ("placed" | "sold" | "unsold")[])] as const).filter((k, i) => i < 7 || v.history.some((h) => h.type === k)).map((k) => <button key={k} type="button" aria-pressed={f === k} onClick={() => setF(k)}>{k === "all" ? "All" : TYPE[k][0]}</button>)}</div>
      <div className="scr" tabIndex={0} aria-label="History list" key={f}>
        {ops.map((o) => <OpRow key={o.id} o={o} go={go} />)}
        {list.map((h, i) => [(!i || day(h) !== day(list[i - 1]!)) && day(h) && <p className="day" key={"d" + h.signature + i}>{day(h)}</p>, <HistRow key={h.type + h.signature + (list.length - i)} h={h} wide />])}
        {!list.length && !ops.length && <p className="day">Nothing here yet.</p>}
        <div style={{ height: 16 }} />
      </div>
    </section>
  );
}

export function Key({ sure, ask }: { sure: boolean; ask(sure: boolean): void }) {
  const [saved, setSaved] = useState(false), [shown, setShown] = useState("");
  async function save() {
    const r = await saveFile();
    if (r === "no") setShown(await client.keyText());
    if (r !== "sent") return;
    setSaved(true);
    setTimeout(() => setSaved(false), 5000);
  }
  const opens: [IconName, string, string][] = [["wallet", "Your balance", "In SOL and ZEC"], ["wallet-cards", "Every fresh wallet", "Their keys come from this one"], ["history", "Your history", "Read from the pool on this device"]];
  return (
    <div className="two kp">
      <section className="card keyc en" aria-labelledby="h-k"><h1 id="h-k">Account key</h1><Art f="key" c="key" />
        <p className="lead">Lose this key, lose the account.</p><p className="txt">Keep a copy somewhere safe. Anyone who has it can spend your balance.</p>
        {shown && <><label className="field">Account key<input readOnly value={shown} onFocus={(e) => e.target.select()} data-test="key-shown" /></label><Copy text={shown} label="Copy the key" /></>}
        <div className="push"><Action run={save} data-test="save-again"><Icon n="download" c="s" />{saved ? "Check that the file is there" : "Save key file"}</Action></div>
      </section>
      <div className="colm">
        <section className="card keyc grow en" style={n(1)}><h2>One key opens everything</h2>
          <ul className="wl" style={{ margin: 0 }}>{opens.map(([icon, b, t]) => <li className="in pick" key={b}><span className="rnd" style={{ background: "var(--soft)" }}><Icon n={icon} /></span><span><b>{b}</b><small>{t}</small></span></li>)}</ul>
          <div className="fill"><Art f="shield" /></div>
        </section>
        <section className="card keyc out en" style={n(2)}><h2>Sign out of this device</h2>
          {sure ? <><p className="note" role="status">The account leaves this device. You can open it again only with your key file.</p><div className="push"><Action run={async () => { await client.forget(); forgetNow(); await forgetWallet(); location.reload(); }} data-test="forget-yes">I have my key file, sign out</Action><Action kind="w" run={() => ask(false)}>Stay</Action></div></>
            : <><p className="txt">Your money stays in the pool. This browser forgets the account.</p><div className="push"><Action kind="w" run={() => ask(true)} data-test="forget"><Icon n="log-out" c="s" />Sign out of this device</Action></div></>}
        </section>
      </div>
    </div>
  );
}
