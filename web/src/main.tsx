import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { askToPersist } from "../../packages/account/src/browser.ts";
import { AppError, client, finishNow, getView, subscribe } from "./client.ts";
import type { Problem, View } from "./protocol.ts";
import { Take } from "./bags/ui.tsx";
import { Order } from "./orders/ui.tsx";
import { HideTokens, Supply } from "./supply/ui.tsx";
import { supplyOf } from "./supply/types.ts";
import { ordersOn } from "./orders/types.ts";
import { Perp } from "./perps/ui.tsx";
import { DROPS, FLAG } from "./drops/types.ts";
import type { Go, Nav } from "./lib/nav.ts";
import { isEmpty, isLoading, liveOps } from "./lib/stats.ts";
import { onWallet, startWallets, walletState, type WalletState } from "./lib/wallet.ts";
import { Home } from "./ui/home.tsx";
import { AddFunds, Issue, PickBack, SendBack, Withdraw, useMax } from "./ui/money.tsx";
import { Operation, Reveal } from "./ui/operation.tsx";
import { History, Key, Wallets } from "./ui/pages.tsx";
import { Panel, say, usePhone } from "./ui/parts.tsx";
import { AccountCard, Header, Perch, Rail, Skeleton, Tabs } from "./ui/shell.tsx";
import { Blocked, Boot, Enter, Frame, More, Ready, SaveKey, WalletList } from "./ui/start.tsx";
import { Crash } from "./ui/crash.tsx";
import "./app.css";
import "./start.css";

const Tiers = lazy(() => import("./token/plan.tsx").then((m) => ({ default: m.Tiers })));
const Buy = lazy(() => import("./token/plan.tsx").then((m) => ({ default: m.Buy })));

const Drops = __DROPS__ ? lazy(() => import("./drops/page.tsx").then((m) => ({ default: m.Drops }))) : null;
/** Built in and turned on in the admin panel. */
const dropsOn = (v: View | null) => __DROPS__ && !!v?.terms?.token && v.terms.flags.includes(FLAG);

const HOME: Nav = { page: "home" };
const TITLES = { home: "Home", wallets: "Wallets", history: "History", key: "Account key", tiers: "Tiers", drops: DROPS ? "Drops" : "" };

function App() {
  const v = useSyncExternalStore(subscribe, getView), main = useSyncExternalStore(onWallet, walletState), phone = usePhone();
  const [booted, setBooted] = useState(false), [failed, setFailed] = useState(false), [nav, setNav] = useState<Nav>(HOME), [signing, setSigning] = useState<string>(), [refused, setRefused] = useState<{ id: string; problem: Problem }>(), [covered, setCovered] = useState(false), [lit, setLit] = useState(false);
  const opened = useRef(false), was = useRef<boolean>(undefined), at = useRef(nav);
  at.current = nav;

  const show = useCallback((n: Nav, replace = false) => {
    const moved = n.page !== at.current.page || n.start !== at.current.start || n.det !== at.current.det;
    history[replace ? "replaceState" : "pushState"](n, "");
    at.current = n;
    setNav(n);
    if (moved) scrollTo(0, 0);
    document.getElementById("right")?.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    startWallets();
    client.boot().then(({ hasKey }) => (hasKey && finishNow(), setBooted(true)), () => setFailed(true));
    history.replaceState(HOME, "");
    const pop = (e: PopStateEvent) => setNav((e.state as Nav) ?? HOME);
    addEventListener("popstate", pop);
    return () => removeEventListener("popstate", pop);
  }, []);
  // Back after a closed tab: straight to the unfinished operation or to the ready wallet.
  useEffect(() => {
    if (!v?.backedUp || opened.current) return;
    opened.current = true;
    const o = liveOps(v)[0];
    if (o) show({ ...HOME, panel: { at: "op", id: o.id } }, true);
  }, [v]);
  // The key was just saved or the account was restored.
  useEffect(() => {
    if (v && was.current === false && v.backedUp) {
      void askToPersist();
      show({ ...HOME, start: "ready" }, true);
    }
    if (v) was.current = v.backedUp;
  }, [v?.backedUp]);
  useEffect(() => { if (main.switched) say("You switched wallets. Connect the new one."); }, [main.switched]);
  // The terms depend on the main wallet.
  useEffect(() => {
    if (v) void client.terms(main.current?.address ?? null).catch(() => {});
  }, [!!v, main.current?.address]);

  const inside = !!v?.backedUp && nav.start !== "ready";
  const connect = () => show({ ...at.current, panel: { at: "connect" } });
  async function sign(id: string) {
    const w = walletState().current;
    if (!w) return connect();
    setSigning(id);
    setRefused(undefined);
    try {
      await client.sign(id, w.address);
    } catch (e) {
      // Declined before the signature: it is not recorded in the operation, we show it ourselves.
      setRefused({ id, problem: e instanceof AppError ? e.problem : "failed" });
    } finally {
      setSigning(undefined);
    }
  }
  const rest = ({ panel: _, ...n }: Nav): Nav => n;
  const go: Go = {
    // On a computer an open operation stays next to the new page, on a phone the sheet would cover it.
    page: (page) => { const p = at.current.panel; show({ page, ...(p?.at === "op" && !phone && page !== "tiers" && { panel: p }) }); },
    panel: (panel) => show({ ...rest(at.current), panel }),
    close: () => show(rest(at.current)),
    wallet: (sel) => { const p = at.current.panel; show({ page: "wallets", sel, det: true, ...(p?.at === "op" && !phone && { panel: p }) }); },
    // A form gives its place to the operation it started: Back must not return to a form that was already sent.
    op: (id) => show({ ...rest(at.current), panel: { at: "op", id } }, !!at.current.panel),
    sendBack: (index) => show({ ...rest(at.current), panel: { at: "confirm", index } }),
    signOut: () => show({ page: "key", sure: true }),
    connect,
  };
  const op = inside && nav.panel?.at === "op" ? v.ops.find((o) => nav.panel?.at === "op" && o.id === nav.panel.id) : undefined, ready = op?.kind === "issue" && op.step === "done" ? op : undefined;
  const home = __PERPS__ && inside && nav.panel?.at === "perp" ? v.ops.find((o) => o.kind === "return" && nav.panel?.at === "perp" && o.walletIndex === nav.panel.index) : undefined;
  useEffect(() => { if (__PERPS__ && home) go.op(home.id); }, [home?.id]);
  // An operation leaves the list a day after it ended.
  const panel = nav.panel?.at === "op" && !op ? undefined : nav.panel, sheet = inside && phone && !!panel;

  useLayoutEffect(() => {
    const c = document.body.classList, empty = inside && isEmpty(v) && nav.page === "home" && !isLoading(v);
    c.toggle("start", !inside);
    c.toggle("covered", covered && inside);
    c.toggle("sheet", sheet);
    c.toggle("duck", inside && (covered || !v.online));
    c.toggle("gone", !!ready || empty || lit);
    c.toggle("lit", lit);
    document.body.style.overflow = ready ? "hidden" : "";
    document.querySelector<HTMLMetaElement>("meta[name=theme-color]")!.content = inside ? "#F6F2E8" : "#FBFAF7";
    document.title = !inside ? "Zqash. Quantum Zcash for Solana. Trade anywhere." : `${ready ? "Your wallet is ready" : TITLES[nav.page]} · Zqash`;
  });
  // A new card or a new step before the account: keyboard and screen readers start from its title.
  const spot = panel && (panel.at === "op" ? panel.id : panel.at === "confirm" ? panel.index : __PERPS__ && panel.at === "perp" ? "perp" + panel.index : panel.at === "take" || panel.at === "order" ? panel.at + panel.asset : panel.at);
  useEffect(() => { if (spot !== undefined && !ready) document.getElementById("h-p")?.focus({ preventScroll: true }); }, [spot]);
  useEffect(() => { if (!inside) document.querySelector<HTMLElement>("#start h1[tabindex]")?.focus({ preventScroll: true }); }, [inside, nav.start, v?.backedUp]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !inside || signing || walletState().step) return;
      if (ready) void client.seen(ready.id);
      if (at.current.panel) go.close();
    };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  });

  function start(): [id: string, screen: ReactNode] {
    if (failed) return ["blocked", <Blocked />];
    if (!booted) return ["boot", <Boot />];
    if (!v) return nav.start === "more" ? ["more", <More state={main} back={() => history.back()} />] : ["enter", <Enter state={main} more={() => show({ ...HOME, start: "more" })} />];
    if (!v.backedUp) return ["save", <SaveKey />];
    return ["ready", <Ready next={() => show({ ...HOME, ...(phone && { panel: { at: "add" } }) }, true)} />];
  }
  if (!inside) {
    const [id, screen] = start();
    return <Frame id={id}>{screen}</Frame>;
  }
  return (
    <>
      <a className="skip" href="#left">Skip to content</a>
      <div className="app" inert={!!ready}>
        <Perch />
        <Header v={v} main={main.current} phone={phone} go={go} inert={sheet} />
        <Inside v={v} main={main} nav={nav} phone={phone} go={go} covered={covered} cover={() => (setCovered(!covered), say(covered ? "Amounts shown" : "Amounts hidden"))} light={setLit} panel={panel} show={show} onDeposit={(id) => { go.op(id); void sign(id); }}
              operation={op && <Operation key={op.id} op={refused?.id === op.id && !op.problem ? { ...op, problem: refused.problem } : op} v={v} main={main.current} signing={signing === op.id} sign={sign} go={go} />} />
      </div>
      {phone && <Tabs page={nav.page} drops={dropsOn(v)} go={go} inert={!!ready || sheet} />}
      <Over>{ready && <Reveal key={ready.id} op={ready} w={v!.wallets.find((x) => x.index === ready.walletIndex)} home={() => (void client.seen(ready.id), go.close())} open={() => (void client.seen(ready.id), show({ page: "wallets", sel: ready.walletIndex!, det: true }))} />}</Over>
    </>
  );
}

interface InsideProps {
  v: View;
  main: WalletState;
  nav: Nav;
  panel: Nav["panel"];
  phone: boolean;
  go: Go;
  covered: boolean;
  cover(): void;
  light(on: boolean): void;
  show(n: Nav, replace?: boolean): void;
  onDeposit(id: string): void;
  operation: ReactNode;
}
/** The open account: the page on the left and one card for actions on the right. */
function Inside({ v, main: { current: main, ...state }, nav, panel, phone, go, covered, cover, light, show, onDeposit, operation }: InsideProps) {
  const max = { 1: useMax(1, v), 2: useMax(2, v) }, t = v.terms, page = (nav.page === "tiers" && !t?.token) || (nav.page === "drops" && !dropsOn(v)) ? "home" : nav.page, wallet = panel?.at === "confirm" ? v.wallets.find((w) => w.index === panel.index) : undefined;
  function left() {
    switch (page) {
      case "wallets": return <Wallets v={v} go={go} sel={nav.sel} det={nav.det} phone={phone} back={() => show({ page: "wallets" })} />;
      case "history": return <History v={v} go={go} />;
      case "key": return <Key sure={!!nav.sure} ask={(sure) => show({ page: "key", sure }, true)} />;
      case "tiers": return <Suspense>{__SUPPLY__ && supplyOf(v) && <Supply v={v} s={supplyOf(v)!} go={go} />}<Tiers t={t!} main={main} dark={supplyOf(v)?.tier} />{phone && <div style={{ marginTop: 12 }}><Buy t={t!} main={main} onConnect={go.connect} /></div>}</Suspense>;
      case "drops": return Drops && <Suspense><Drops v={v} main={main} go={go} /></Suspense>;
      default: return <Home v={v} go={go} max={max} covered={covered} cover={cover} />;
    }
  }
  const add = (back?: () => void) => <AddFunds v={v} main={main} back={back} onConnect={go.connect} onStart={onDeposit} />;
  function right() {
    switch (panel?.at) {
      case "op": return operation;
      case "add": return add(go.close);
      case "withdraw": return <Withdraw v={v} max={max} back={go.close} onStart={go.op} />;
      case "pick": return <PickBack v={v} back={go.close} go={go} />;
      case "confirm": if (wallet) return <SendBack key={wallet.index} v={v} w={wallet} paused={!!t?.paused} back={go.close} onStart={go.op} />; break;
      case "perp": {
        const x = __PERPS__ && v.wallets.find((y) => y.index === panel.index), p = __PERPS__ && v.perps?.find((y) => y.index === panel.index);
        // The perp has come back: its wallet goes into the hidden balance now.
        if (__PERPS__ && x && (p || x.state === "active") && !v.ops.some((o) => o.kind === "return" && o.walletIndex === x.index)) return <Perp key={x.index} v={v} w={x} p={p || undefined} back={go.close} go={go} />;
        break;
      }
      case "take": {
        const b = __BAGS__ && v.bags?.find((x) => x.asset === panel.asset);
        if (__BAGS__ && b) return <Take key={b.asset} v={v} b={b} main={main} back={go.close} go={go} onStart={go.op} />;
        break;
      }
      case "order": {
        const b = __ORDERS__ && ordersOn(v) && v.bags?.find((x) => x.asset === panel.asset);
        if (__ORDERS__ && b) return <Order key={b.asset} v={v} b={b} back={go.close} go={go} onStart={go.op} />;
        break;
      }
      case "hide": if (__SUPPLY__ && supplyOf(v)) return <HideTokens v={v} s={supplyOf(v)!} main={main} back={go.close} onConnect={go.connect} onStart={onDeposit} />; break;
      case "connect": return <Panel id="connect" title="Connect your wallet" back={() => history.back()}><p className="txt">Use the Solana wallet you add funds from.</p><WalletList state={{ current: main, ...state }} done={() => history.back()} /></Panel>;
    }
    if (!panel && page === "tiers") return <Suspense><Buy t={t!} main={main} onConnect={go.connect} /></Suspense>;
    if (!panel && isLoading(v)) return <Skeleton />;
    if (!panel && isEmpty(v)) return add();
    return <Issue v={v} max={max} main={main} back={go.close} home={!panel} go={go} onStart={go.op} />;
  }
  return (
    <>
      {!phone && <Rail page={page} tiers={!!t?.token} drops={dropsOn(v)} go={go} />}
      <main id="left" tabIndex={-1} inert={phone && !!panel}>{left()}</main>
      {(!phone || panel) && <aside id="right" aria-label="Actions">{right()}{!phone && <AccountCard v={v} main={main} go={go} light={light} />}</aside>}
    </>
  );
}
/** The window over the page. After it closes it stays for a moment to fade out. */
function Over({ children }: { children: ReactNode }) {
  const [last, setLast] = useState<ReactNode>(null);
  useEffect(() => {
    if (children) return setLast(children);
    const t = setTimeout(() => setLast(null), 140);
    return () => clearTimeout(t);
  }, [children]);
  return <div id="over" className={children ? "" : "bye"} inert={!children}>{children || last}</div>;
}

createRoot(document.getElementById("root")!).render(<Crash><App /></Crash>);
