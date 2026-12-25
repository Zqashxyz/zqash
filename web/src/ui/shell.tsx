// Around the pages: header, rail, phone navigation, account card and the cat.
import { useEffect, type ReactNode } from "react";
import { config } from "../config.ts";
import { money, short } from "../lib/money.ts";
import type { Go, Page } from "../lib/nav.ts";
import { liveOps } from "../lib/stats.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { View } from "../protocol.ts";
import { WORD, type IconName } from "./icons.ts";
import { Action, Cat, Copy, Hidden, Icon, Out, Row, Spinner, V, XMark, calm, pct, useMenu } from "./parts.tsx";
import { opText } from "./rows.tsx";

const NAV: [Page, IconName, string][] = [["home", "house", "Home"], ["wallets", "wallet", "Wallets"], ["history", "history", "History"], ["key", "key-round", "Account key"]];
const DROP: (typeof NAV)[number] = ["drops", "droplet", "Drops"];
const TEST: Partial<Record<Page, string>> = { key: "account-key", tiers: "tier", drops: "drops" };
const net = config.pool.cluster === "mainnet" ? "" : config.pool.cluster[0]!.toUpperCase() + config.pool.cluster.slice(1);
const solid = (i: IconName, on: boolean) => (on ? `${i}!` : i) as IconName;

interface HeaderProps {
  /** null: there is no open account yet */
  v: View | null;
  main: MainWallet | null;
  phone: boolean;
  go: Go;
  inert: boolean;
}
export function Header({ v, main, phone, go, inert }: HeaderProps) {
  const ops = v ? liveOps(v) : [], bell = useMenu<HTMLDivElement>(), wallet = useMenu<HTMLDivElement>(), more = useMenu<HTMLDivElement>();
  const pick = (f: () => void) => () => (more.set(false), bell.set(false), wallet.set(false), f());
  const who = main && <div className="who"><img src="/icon-yellow.svg" width="40" height="40" alt="" /><div><b>{short(main.address)}</b><small className="mut" style={{ display: "block" }}>Main wallet in {main.name}</small></div><span className="sp" /><Copy text={main.address} /></div>;
  return (
    <header id="hdr" inert={inert}>
      <a className="logo" href={config.site.home} aria-label="Zqash, back to the site"><img src="/logo-black.svg" width="150" height="44" alt="" /></a>
      <nav className="hl dk" aria-label="Site"><a href={config.site.how}>How it works</a><a href={config.site.faq}>FAQ</a></nav>
      {v && !v.online && <p className="off" role="status"><Spinner />Reconnecting. Your money is safe.</p>}
      <span className="sp" />
      {net && <span className="net">{net}</span>}
      {v?.terms?.token && <Action kind="y" className="dk" run={() => go.page("tiers")} style={{ width: "auto", height: 46, borderRadius: 23 }} data-test="buy-token">Buy ${v.terms.token.symbol}</Action>}
      {/* On a phone X takes the place of the network label. */}
      <Out href={config.x} className={`rnd h hb${net ? " dk" : ""}`} aria-label="Zqash on X" data-tip="Zqash on X"><XMark /></Out>
      {v && <div className="hbw" ref={bell.box}>
        <button type="button" className="rnd h hb" aria-label={`In progress, ${ops.length}`} data-tip="In progress" aria-haspopup="true" aria-expanded={bell.open} onClick={() => bell.set(!bell.open)}><Icon n="bell" />{ops.length > 0 && <span className="dotn" />}</button>
        {bell.open && <div className="pop" role="dialog" aria-label="In progress"><h3>In progress</h3>{ops.map((o) => <button key={o.id} type="button" className="pi" onClick={pick(() => go.op(o.id))}>{o.step === "done" ? <i className="st" /> : <Spinner />}<b>{opText(o)}</b><span className="r">{o.amount ? <V>{money(o.amount, o.asset)}</V> : null}</span></button>)}{!ops.length && <p className="pi mut">Nothing is moving right now.</p>}</div>}
      </div>}
      {!phone && (main ? <div className="hbw dk" ref={wallet.box}>
        <button type="button" className="rnd hb av tr" aria-label={`Main wallet ${short(main.address)}`} data-tip={short(main.address)} aria-haspopup="true" aria-expanded={wallet.open} onClick={() => wallet.set(!wallet.open)}><img src="/icon-yellow.svg" width="46" height="46" alt="" /></button>
        {wallet.open && <div className="pop" role="dialog" aria-label="Main wallet">{who}<Action kind="s" run={pick(() => main.disconnect())}>Disconnect {main.name}</Action></div>}
      </div> : <Action className="dk" run={go.connect} style={{ width: "auto", height: 46, borderRadius: 23 }}>Connect</Action>)}
      <div className="hbw ph" ref={more.box}>
        <button type="button" className="rnd h hb" aria-label="Menu" aria-haspopup="true" aria-expanded={more.open} onClick={() => more.set(!more.open)}><Icon n={more.open ? "x" : "menu"} /></button>
        {more.open && <div className="pop" role="dialog" aria-label="Menu">{who}
          {net && <p className="pi" style={{ cursor: "default" }}><i className="st" style={{ margin: "0 5px" }} />Network<span className="r">{net}</span></p>}
          {v?.terms?.token && <button type="button" className="pi" onClick={pick(() => go.page("tiers"))} data-test="tier"><Icon n="layers" />Tiers<span className="r">Buy ${v.terms.token.symbol}</span></button>}
          <a className="pi" href={config.site.how}><Icon n="circle-question-mark" />How it works</a><a className="pi" href={config.site.faq}><Icon n="info" />FAQ</a>
          <Out href={config.x} className="pi"><XMark />X (Twitter)</Out>
          {main ? <button type="button" className="pi" onClick={pick(() => main.disconnect())}><Icon n="x" />Disconnect {main.name}</button> : <button type="button" className="pi" onClick={pick(go.connect)}><Icon n="wallet" />Connect wallet</button>}
          {v && <button type="button" className="pi" onClick={pick(go.signOut)}><Icon n="log-out" />Sign out</button>}
        </div>}
      </div>
    </header>
  );
}
export function Rail({ page, tiers, drops, go }: { page: Page; tiers: boolean; drops: boolean; go: Go }) {
  const items = [...NAV, ...(drops ? [DROP] : []), ...(tiers ? [["tiers", "layers", "Tiers"] as (typeof NAV)[number]] : [])];
  return (
    <nav id="rail" aria-label="Main"><div className="rin">
      {items.map(([p, i, name]) => <button key={p} type="button" className="rnd h rb" onClick={() => go.page(p)} aria-label={name} data-tip={name} aria-current={p === page ? "page" : undefined} data-test={TEST[p]}><Icon n={solid(i, p === page)} /></button>)}
      <span className="sp" />
      <a className="rnd h rb" href={config.site.how} aria-label="How it works" data-tip="How it works"><Icon n="circle-question-mark" /></a>
      <button type="button" className="rnd h rb" onClick={go.signOut} aria-label="Sign out" data-tip="Sign out"><Icon n="log-out" /></button>
    </div></nav>
  );
}
export const Tabs = ({ page, drops, go, inert }: { page: Page; drops: boolean; go: Go; inert: boolean }) => (
  <nav id="tabs" aria-label="Main" inert={inert}>{(drops ? [...NAV.slice(0, 3), DROP, ...NAV.slice(3)] : NAV).map(([p, i, name]) => <button key={p} type="button" onClick={() => go.page(p)} aria-current={p === page ? "page" : undefined} data-test={TEST[p]}><Icon n={solid(i, p === page)} />{name}</button>)}</nav>
);
export function AccountCard({ v, main, go, light }: { v: View; main: MainWallet | null; go: Go; light(on: boolean): void }) {
  // The terms service may be silent: then there is no limit to show, only the wallets themselves.
  const t = v.terms, used = t?.active ?? v.wallets.filter((w) => w.state !== "returned").length, all = t?.wallets, text = all ? `${used} of ${all} ${all === 1 ? "wallet" : "wallets"} in use` : `${used} ${used === 1 ? "wallet" : "wallets"} in use`, fee = v.relayFee[1];
  const on = { onPointerEnter: (e: React.PointerEvent) => e.pointerType !== "touch" && light(true), onPointerLeave: () => light(false), onFocus: () => light(true), onBlur: () => light(false) };
  useEffect(() => () => light(false), []);
  return (
    <section className="acc en" style={{ "--n": 2 } as React.CSSProperties} aria-labelledby="h-a"><div className="card acc-in"><h2 id="h-a">Your account</h2>
      <button type="button" className="acard" onClick={() => go.page("key")} aria-label={`Account key. ${text}`} {...on}><Cat c="gh" />
        <span className="ac-w"><svg viewBox="0 0 520 166.7" aria-hidden="true"><path fill="#fff" d={WORD} /></svg></span><Hidden c="ac-h" />
        <span className="ac-u">{all ? <i>{Array.from({ length: Math.min(all, 8) }, (_, i) => <u key={i} className={i < used ? "on" : ""} />)}</i> : null}{text}</span>
        <span className="ac-k"><Icon n="key-round" c="s" />Account key</span>
      </button>
      <div className="rows acc-r"><Row k="Main wallet" v={main ? short(main.address) : "Not connected"} /><Row k="Deposit fee" v={pct(t?.feeBps ?? config.pool.depositFeeBps)} />{fee !== undefined && <Row k="Network fee" v={money(fee, 1)} />}<Row k="Fresh wallets so far" v={v.wallets.length} /><Row k="Account key" v={v.backedUp ? "Saved" : "Not saved yet"} /></div>
    </div></section>
  );
}
/** The cat behind the first card. Its eyes follow the pointer and blink now and then. */
export function Perch() {
  useEffect(() => {
    let f = 0;
    const move = (e: PointerEvent) => {
      if (f || e.pointerType === "touch" || calm()) return;
      f = requestAnimationFrame(() => {
        f = 0;
        for (const c of document.querySelectorAll(".perch svg,.moto svg")) {
          const r = c.getBoundingClientRect(), dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height * 0.73, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
          c.querySelectorAll<SVGGElement>(".pup").forEach((p) => (p.style.transform = `translate(${((dx / d) * 6 * k).toFixed(1)}px,${((dy / d) * 4 * k).toFixed(1)}px)`));
        }
      });
    };
    const blink = setInterval(() => {
      const c = document.hidden || calm() ? null : document.body.classList.contains("gone") ? document.querySelector(".moto svg") : document.querySelector(".perch");
      c?.classList.add("blink");
      setTimeout(() => c?.classList.remove("blink"), 260);
    }, 5200);
    addEventListener("pointermove", move);
    return () => (removeEventListener("pointermove", move), cancelAnimationFrame(f), clearInterval(blink));
  }, []);
  return <div className="perch" aria-hidden="true"><Cat /></div>;
}
export const Skeleton = () => (
  <section className="card pan"><div className="hd"><h2>Get a fresh wallet</h2></div><div className="fbody" aria-hidden="true">
    <div className="in pick"><span className="sk c" style={{ width: 46, height: 46 }} /><span className="sk" style={{ width: 130, height: 15 }} /></div>
    <div className="in amt" style={{ height: 190 }}><span className="sk" style={{ display: "block", width: 120, height: 34, marginTop: 34 }} /></div>
    <div className="in pick"><span className="sk c" style={{ width: 46, height: 46 }} /><span className="sk" style={{ width: 150, height: 15 }} /></div>
    <div className="push"><button type="button" className="btn y" disabled>Get a fresh wallet</button></div>
  </div></section>
);
export type Children = { children: ReactNode };
