import { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { askToPersist } from "../../packages/account/src/browser.ts";
import { AppError, client, finishNow, forgetNow, getView, subscribe } from "./client.ts";
import type { Problem } from "./protocol.ts";
import { config } from "./config.ts";
import { short } from "./lib/money.ts";
import { onWallet, startWallets, walletState } from "./lib/wallet.ts";
import { Home, Wallet } from "./ui/home.tsx";
import { AddFunds, Issue, Withdraw } from "./ui/money.tsx";
import { Operation } from "./ui/operation.tsx";
import { Action, Panel } from "./ui/parts.tsx";
import { Connect, Ready, Restore, SaveKey, Welcome } from "./ui/start.tsx";
import "./styles.css";

// The condition is known at build time: without Privy its code does not get into the build.
const PrivyLogin = import.meta.env.VITE_LOGIN === "privy" ? lazy(() => import("./lib/privy.tsx")) : null;

const Plan = lazy(() => import("./token/plan.tsx"));

/** Screens do not get into the page address: sign-in and the browser history would see them there. */
type Screen = { at: "home" | "add" | "issue" | "withdraw" | "tier" | "connect" | "restore" | "key" | "ready" } | { at: "op"; id: string } | { at: "wallet"; index: number };

function App() {
  const v = useSyncExternalStore(subscribe, getView), main = useSyncExternalStore(onWallet, walletState);
  const [booted, setBooted] = useState(false), [failed, setFailed] = useState(false), [screen, setScreen] = useState<Screen>({ at: "home" }), [signing, setSigning] = useState<string>(), [refused, setRefused] = useState<{ id: string; problem: Problem }>(), [privy, setPrivy] = useState(false);
  const opened = useRef(false), was = useRef<boolean>(undefined);

  const go = useCallback((s: Screen, replace = false) => {
    history[replace ? "replaceState" : "pushState"](s, "");
    setScreen(s);
    scrollTo(0, 0);
  }, []);
  const home = useCallback(() => go({ at: "home" }), []);
  useEffect(() => {
    if (config.login === "wallet") startWallets();
    client.boot().then(({ hasKey }) => (hasKey && finishNow(), setBooted(true)), () => setFailed(true));
    history.replaceState({ at: "home" }, "");
    const pop = (e: PopStateEvent) => setScreen((e.state as Screen) ?? { at: "home" });
    addEventListener("popstate", pop);
    return () => removeEventListener("popstate", pop);
  }, []);
  // Back after a closed tab: straight to the unfinished operation or to the ready wallet.
  useEffect(() => {
    if (!v?.backedUp || opened.current) return;
    opened.current = true;
    const o = v.ops.find((x) => x.kind !== "merge" && (!["done", "refunded", "cancelled"].includes(x.step) || (x.kind === "issue" && x.step === "done" && !x.seen)));
    if (o) go({ at: "op", id: o.id }, true);
  }, [v]);
  // The key was just saved or the account was restored.
  useEffect(() => {
    if (v && was.current === false && v.backedUp) {
      void askToPersist();
      go({ at: "ready" }, true);
    }
    if (v) was.current = v.backedUp;
    if (v?.backedUp && screen.at === "restore") go({ at: "home" }, true);
  }, [v?.backedUp]);

  // The terms depend on the main wallet.
  useEffect(() => {
    if (v) void client.terms(main.current?.address ?? null).catch(() => {});
  }, [!!v, main.current?.address]);
  const connect = () => (config.login === "privy" ? setPrivy(true) : go({ at: "connect" }));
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

  function body() {
    if (failed) return <Panel title="Your browser blocked storage"><p>Zqash keeps your account on this device. Turn off private browsing or open the page in another browser.</p></Panel>;
    if (!booted) return <p className="boot" role="status">Opening Zqash…</p>;
    if (screen.at === "connect") return <Connect state={main} close={() => history.back()} />;
    if (!v) return screen.at === "restore" ? <Restore back={() => history.back()} /> : <Welcome connected={!!main.current} onConnect={connect} onRestore={() => go({ at: "restore" })} />;
    if (!v.backedUp) return <SaveKey />;
    switch (screen.at) {
      case "ready": return <Ready next={() => go({ at: "add" }, true)} />;
      case "add": return <AddFunds v={v} main={main.current} back={home} onConnect={connect} onStart={(id) => { go({ at: "op", id }, true); void sign(id); }} />;
      case "issue": return <Issue v={v} main={main.current} onTiers={() => go({ at: "tier" }, true)} back={home} onStart={(id) => go({ at: "op", id }, true)} />;
      case "withdraw": return <Withdraw v={v} back={home} onStart={(id) => go({ at: "op", id }, true)} />;
      case "tier": if (v.terms?.token) return <Suspense><Plan t={v.terms} main={main.current} back={home} onConnect={connect} /></Suspense>; break;
      case "key": return <KeySettings back={home} />;
      case "op": {
        const op = v.ops.find((o) => o.id === screen.id);
        if (op) return <Operation key={op.id} op={refused?.id === op.id && !op.problem ? { ...op, problem: refused.problem } : op} v={v} main={main.current} signing={signing === op.id} sign={sign} onConnect={connect} home={home} go={(at) => go({ at }, true)} openWallet={(index) => go({ at: "wallet", index }, true)} />;
        break;
      }
      case "wallet": {
        const w = v.wallets.find((x) => x.index === screen.index);
        if (w) return <Wallet key={w.index} w={w} busy={v.ops.find((o) => o.kind === "return" && o.walletIndex === w.index && !["done", "cancelled"].includes(o.step))} back={home} openOp={(id) => go({ at: "op", id }, true)} />;
      }
    }
    return <Home v={v} go={(at) => go({ at })} openOp={(id) => go({ at: "op", id })} openWallet={(index) => go({ at: "wallet", index })} />;
  }
  return (
    <>
      <Header address={main.current?.address} name={main.current?.name} disconnect={() => main.current?.disconnect()} connect={connect} account={v?.backedUp ? () => go({ at: "key" }) : undefined} home={home} />
      {v && !v.online && <p className="offline" role="status">Reconnecting. Your money is safe.</p>}
      <main id="content">{body()}</main>
      {PrivyLogin && <Suspense><PrivyLogin open={privy} onClosed={() => setPrivy(false)} /></Suspense>}
    </>
  );
}

function KeySettings({ back }: { back(): void }) {
  const [sure, setSure] = useState(false);
  return (
    <Panel title="Account key" back={back}>
      <p className="lead">Lose this key, lose the account.</p>
      <p>Keep a copy somewhere safe. Anyone who has it can spend your balance.</p>
      <Action className="wide" run={async () => {
        const url = await client.keyFile(), a = document.createElement("a");
        a.href = url;
        a.download = "zqash-account-key.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }}>Save key file</Action>
      {sure ? <>
        <p className="note">The account leaves this device. You can open it again only with your key file.</p>
        <Action className="wide" run={async () => { await client.forget(); forgetNow(); location.reload(); }} data-test="forget-yes">I have my key file, sign out</Action>
        <Action kind="soft" className="wide" run={() => setSure(false)}>Stay</Action>
      </> : <Action kind="soft" className="wide" run={() => setSure(true)} data-test="forget">Sign out of this device</Action>}
    </Panel>
  );
}

const X = () => <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M18.200 2.300h3.300l-7.200 8.200 8.500 11.200h-6.700l-5.200-6.800-6 6.800H1.700l7.700-8.800L1.300 2.300h6.800l4.700 6.200zm-1.200 17.500h1.800L7.100 4.100h-2z" /></svg>;
const Social = () => (config.x ? <a className="social" href={config.x} target="_blank" rel="noopener noreferrer" aria-label="Zqash on X"><X /><span>X (Twitter)</span></a> : <a className="social" role="link" aria-disabled="true" aria-label="Zqash on X"><X /><span>X (Twitter)</span></a>);
function Header({ address, name, connect, disconnect, account, home }: { address: string | undefined; name: string | undefined; connect(): void; disconnect(): void; account: (() => void) | undefined; home(): void }) {
  const [menu, setMenu] = useState(false), box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menu) return;
    const out = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setMenu(false); };
    addEventListener("pointerdown", out);
    addEventListener("keydown", out);
    return () => (removeEventListener("pointerdown", out), removeEventListener("keydown", out));
  }, [menu]);
  const pick = (f: () => void) => () => (setMenu(false), f());
  return (
    <header ref={box}>
      <nav className="wrap" aria-label="Main">
        <a className="logo" href="/" onClick={(e) => { e.preventDefault(); home(); }}><img src="/logo-black.svg" width="85" height="25" alt="Zqash home" /></a>
        {config.pool.cluster !== "mainnet" && <span className="net">{config.pool.cluster[0]!.toUpperCase() + config.pool.cluster.slice(1)}</span>}
        <div className={`links ${menu ? "open" : ""}`} id="links">
          <a href="/how-it-works">How it works</a>
          {account && <button type="button" onClick={pick(account)} data-test="account-key">Account key</button>}
          {address && <button type="button" onClick={pick(disconnect)}>Disconnect {name}</button>}
          <Social />
        </div>
        {address ? <span className="who" title={address}>{short(address)}</span> : <button type="button" className="pill dark small" onClick={connect}>Connect</button>}
        <button type="button" className="burger" aria-label="Menu" aria-controls="links" aria-expanded={menu} onClick={() => setMenu(!menu)}><i /><i /></button>
      </nav>
    </header>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
