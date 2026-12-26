// One operation from start to end. Everything comes from the worker, so the screen is the same after a closed tab.
import { useEffect, useState, type ReactNode } from "react";
import { client, sendNow } from "../client.ts";
import { solscan } from "../config.ts";
import { format, money, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import { problemText } from "../lib/problems.ts";
import { isFinal } from "../lib/stats.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { OpView, Step, Trace, View, WalletView } from "../protocol.ts";
import type { IconName } from "./icons.ts";
import { Action, Cat, Coin, Copy, Hidden, Icon, Logo, Out, Panel, Row, Seal, V, calm, leftText, say, useNow } from "./parts.tsx";

interface Props {
  op: OpView;
  v: View;
  main: MainWallet | null;
  /** the wallet window is open */
  signing: boolean;
  sign(id: string): Promise<void>;
  go: Go;
}
const TITLE: Partial<Record<Step, string>> = { proof: "Building quantum-safe proof…", asking: "Sending your request…", sending: "Sending on Solana…", swapping: "Swapping ZEC to SOL…", adding: "Adding to your account…", checking: "Checking your last try…" };

const COLORS = ["#FFC931", "#1B1A1A", "#FFE196", "#FFC931", "#EFA41C", "#E9DDC8", "#1B1A1A", "#FFC931"];
const CELLS = Array.from({ length: 36 }, (_, i) => {
  const a = i * 2.399, r = 74 + ((i * 37) % 60);
  return { "--c": COLORS[(i * 5 + Math.floor(i / 6)) % 8], "--x": `${Math.round(Math.cos(a) * r * 1.5)}px`, "--y0": `${Math.round(Math.sin(a) * r)}px`, "--q": `${((i * 47) % 180) - 90}deg`, "--d": (i * 29) % 200 } as React.CSSProperties;
});
const Stage = ({ children, c = "" }: { children: ReactNode; c?: string }) => <div className={`stage ${c}`}>{children}</div>;
const Tile = ({ n, c = "" }: { n: IconName; c?: string }) => <Stage><span className={`tile ${c}`}><Icon n={n} /></span></Stage>;
const Pool = () => <img src="/icon-yellow-rounded.svg" width="62" height="62" alt="" />;
const Path = ({ from, to, id }: { from: ReactNode; to: ReactNode; id: number }) => <Stage><div className="path"><span className="nd">{from}</span><Coin id={id} c="coin mv" /><span className="nd">{to}</span></div></Stage>;
const Mine = ({ main, s }: { main: MainWallet | null; s: number }) => (main?.icon ? <Logo src={main.icon} s={s} /> : <Icon n="wallet" />);

/** Coins that go back together with the SOL. */
const Coins = ({ op }: { op: OpView }) => <div className="rows">{op.coins!.map((c) => <Row key={c.mint} k={__BAGS__ ? (c.done ? "Hidden" : "Hiding") : ""} v={<V>{c.amount ? `${format(c.amount, c)} ${c.symbol}` : c.symbol}</V>} />)}</div>;
/** The part of the random delay that is left. The whole one runs from the moment the request was made. */
function Ring({ op }: { op: OpView }) {
  const left = Math.max(0, op.notBefore - useNow()), all = Math.max(1, op.notBefore - op.createdAt), on = Math.min(40, Math.max(1, Math.round((left / all) * 40)));
  return <Stage><div className="ring">{Array.from({ length: 40 }, (_, i) => <i key={i} className={i < on ? "" : "p"} style={{ transform: `rotate(${i * 9}deg)` }} />)}<p role="timer"><span className="big">{leftText(left)}</span></p></div></Stage>;
}
function Steps({ op }: { op: OpView }) {
  const list = op.kind === "deposit" || (__SUPPLY__ && op.kind === "hide") ? ["Your wallet", "Solana"] : op.kind === "return" ? ["Collect", "Solana"] : __ORDERS__ && op.kind === "limit" ? ["Proof", "Send", "Solana"] : op.asset === 2 && op.kind === "issue" ? ["Proof", "Wait", "Solana", "Swap"] : ["Proof", "Wait", "Solana"];
  // "asking": the proof is ready, the relayer has not confirmed the request yet, so nothing is on Solana.
  const at = ({ adding: 1, asking: 1, scheduled: 1, sending: 2, swapping: 3 } as Partial<Record<Step, number>>)[op.step] ?? 0;
  return <ol className="steps3">{list.map((x, i) => <li key={x} className={i < at ? "ok" : i === at ? "on" : ""} aria-current={i === at ? "step" : undefined}>{x}</li>)}</ol>;
}

export function Operation({ op, v, main, signing, sign, go }: Props) {
  const amount = money(op.amount, op.asset), key = `op-${op.id}-${op.step}${signing ? "s" : ""}${op.problem ?? ""}`, title = op.kind === "return" && !isFinal(op) ? "Sending it back…" : TITLE[op.step];
  useEffect(() => {
    if (isFinal(op) && !op.seen && op.kind !== "issue") void client.seen(op.id);
    if (title) say(title);
  }, [op.step, op.id]);
  const toAccount = <Action kind="s" run={go.close}>Back to account</Action>, all = { id: key, back: go.close, size: op.problem ? "lg" : "md" } as const;

  if (__ORDERS__ && op.kind === "limit" && isFinal(op)) return op.step === "done"
    ? <Panel {...all} title="Your order is in" foot={toAccount}><Stage><Seal /></Stage><p className="big" data-test="order-placed"><V>{amount}</V></p><p className="txt">You can close this tab. When the price comes, it sells and the SOL lands in your hidden balance.</p></Panel>
    : <Panel {...all} title="Not placed" foot={toAccount}><Tile n="x" /><p className="txt">The order wasn’t placed. The coin is still in your hidden balance.</p></Panel>;
  if (op.step === "cancelled") return <Panel {...all} title="Cancelled" foot={toAccount}><Tile n="x" /><p className="txt">Nothing was sent. Your balance is the same.</p></Panel>;
  if (op.step === "refunded") return (
    <Panel {...all} title="Your ZEC is back" foot={<><Action kind="y" run={() => go.panel({ at: "issue" })}>Try again</Action>{toAccount}</>}>
      <Stage><span className="tile"><Coin id={2} /></span></Stage>
      <p className="txt">The swap didn't go through at your price, so {amount} returned to your account.</p><p><Hidden /></p>
    </Panel>
  );
  if (__SUPPLY__ && op.kind === "hide" && op.step === "done") return (
    <Panel {...all} size="lg" title="Hidden" foot={<><Action kind="y" run={() => go.page("tiers")} data-test="to-supply">See what it keeps</Action>{toAccount}</>}>
      <Stage><Seal /></Stage><p className="big" data-test="op-amount"><V>{amount}</V></p>
      <p className="txt">It’s in your hidden balance now, and it counts for your tier.</p><p><Hidden /></p>
    </Panel>
  );
  if (op.step === "done") {
    // Its place is the window over the page (Reveal), this card stays behind it.
    if (op.kind === "issue") return <Panel {...all} title="Your wallet is ready"><Stage c="y"><Seal /></Stage><p className="big"><V>{op.gas ? amount : money(op.amountOut ?? op.amount, 1)}</V></p></Panel>;
    if (op.kind === "withdraw") return (
      <Panel {...all} title="Done" foot={<>{op.signature && <Out className="btn k" href={solscan("tx", op.signature)}>Open on Solscan</Out>}{toAccount}</>}>
        <Stage><Seal /></Stage><p className="big" data-test="op-amount"><V>{amount}</V></p><p className="txt">Sent to {short(op.to!)}</p>
      </Panel>
    );
    return (
      <Panel {...all} size="lg" title={op.kind === "return" ? "Back in your account" : "Added to your account"} foot={<><Action kind="y" run={() => go.panel({ at: "issue" })} data-test="next-issue">Get a fresh wallet</Action>{toAccount}</>}>
        <Stage><Seal /></Stage>{(op.amount > 0n || !op.coins) && <p className="big" data-test="op-amount"><V>{"+" + amount}</V></p>}
        {__BAGS__ && op.coins && <Coins op={op} />}
        <div className="rows"><Row k="Balance" v={<V>{money(v.balance[op.asset]!.total, op.asset)}</V>} /></div><p><Hidden /></p>
      </Panel>
    );
  }
  if (op.step === "wallet") {
    if (signing) return <Panel {...all} back={undefined} title="Confirm in your wallet"><Stage><span className="ask">{main?.icon ? <Logo src={main.icon} s={86} /> : <span className="tile"><Icon n="wallet" /></span>}</span></Stage><Steps op={op} /><p className="big"><V>{amount}</V></p><p className="txt">From {short(op.from!)}</p></Panel>;
    const other = main && op.from !== main.address;
    return (
      <Panel {...all} title={`${__SUPPLY__ && op.kind === "hide" ? "Hide" : "Add"} ${amount}`} foot={<>
        {main ? <Action kind="y" disabled={!!other} run={() => sign(op.id)} data-test="continue">Continue in {main.name}</Action> : <Action kind="y" run={go.connect}>Connect wallet</Action>}
        <Action kind="s" run={async () => { await client.cancel(op.id); go.close(); }} data-test="cancel">Cancel</Action>
      </>}>
        <Tile n="wallet" /><Steps op={op} />
        {op.problem && <p className="error" role="alert">{problemText(op.problem)}</p>}
        <p className="txt">{other ? `Switch to ${short(op.from!)} in ${main.name}, or cancel.` : "Nothing has been sent yet."}</p>
      </Panel>
    );
  }
  if (op.step === "scheduled") return (
    <Panel {...all} title={op.kind === "issue" ? "Your wallet is on its way" : "Your withdrawal is on its way"} foot={<><Action kind="y" run={() => sendNow(op.id)} data-test="now">Now</Action>{toAccount}</>}>
      <Ring op={op} /><Steps op={op} />
      <p className="txt"><span><V>{amount}</V> leaves the pool at a random time. The proof is ready, so you can close this tab.</span></p>
    </Panel>
  );
  const stage = op.problem ? <Tile n="triangle-alert" c="e" />
    : op.step === "proof" ? <Stage><div className="cells">{CELLS.map((s, i) => <i key={i} style={s} />)}</div><Seal /></Stage>
    : op.step === "asking" ? <Stage><span className="ask"><span className="tile"><Icon n="send-horizontal" /></span></span></Stage>
    : op.step === "swapping" ? <Stage><div className="swp"><Coin id={2} /><Coin id={1} /></div></Stage>
    : op.step === "checking" ? <Tile n="search" />
    : op.kind === "deposit" || (__SUPPLY__ && op.kind === "hide") ? <Path from={<Mine main={main} s={62} />} to={<Pool />} id={op.asset} />
    : op.kind === "return" ? <Path from={<Icon n="wallet" />} to={<Pool />} id={1} />
    : <Path from={<Pool />} to={<Icon n={op.kind === "issue" ? "wallet" : __ORDERS__ && op.kind === "limit" ? "clock" : "arrow-up-from-line"} />} id={op.asset} />;
  return (
    <Panel {...all} title={title} foot={<>
      {op.problem && <Action kind="y" run={() => client.retry(op.id)}>Try again</Action>}
      {op.problem && op.canCancel && <Action kind="s" run={() => client.cancel(op.id)}>Cancel</Action>}
      {toAccount}
    </>}>
      {stage}<Steps op={op} />
      <p className="big"><V>{op.kind === "return" && !op.amount ? "Everything" : amount}</V></p>
      {__BAGS__ && op.coins && <Coins op={op} />}
      {op.kind === "return" && <p className="txt">Collecting everything from the wallet</p>}
      {op.step === "sending" && op.queue && op.queue.ahead > 0 && !op.problem && <p className="note" role="status" data-test="queue">{op.queue.ahead === 1 ? "1 request goes" : `${op.queue.ahead} requests go`} before yours, about {op.queue.wait < 90 ? `${op.queue.wait} sec` : `${Math.ceil(op.queue.wait / 60)} min`}. Until it is sent, the money stays in your hidden balance.</p>}
      {op.problem ? <p className="error" role="alert">{problemText(op.problem)}</p> : <p className="hint">{op.step === "asking" ? "Keep this tab open until it goes through. If you close it, the app finishes when you come back." : "You can close this tab and come back. It picks up where it stopped."}</p>}
    </Panel>
  );
}

const pupils = (x: number, y: number) => document.querySelectorAll<SVGGElement>(".rv-l .pup").forEach((p) => (p.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`));
/** The key moment: the wallet is ready, and the user looks for themselves in it. The search is real, over the wallet history from the network. */
export function Reveal({ w, op, home, open }: { w: WalletView | undefined; op: OpView; home(): void; open(): void }) {
  const [t, setT] = useState<Trace>(), [typed, setTyped] = useState(0), [checked, setChecked] = useState(0);
  useEffect(() => {
    document.getElementById("h-r")?.focus({ preventScroll: true });
    let on = true;
    (async () => {
      for (let i = 0; on && i < 6; i++) {
        const r = await client.trace(op.walletIndex!).catch(() => null);
        if (r) return on && setT(r);
        await new Promise((r) => setTimeout(r, 1500));
      }
    })();
    return () => void (on = false);
  }, [op.id]);
  const me = t?.mains[0] ?? "", all = t?.addresses ?? 0;
  useEffect(() => {
    if (!me) return;
    if (calm()) return setTyped(me.length), setChecked(all);
    const t0 = performance.now(), each = Math.min(130, 1600 / all);
    const i = setInterval(() => {
      const at = performance.now() - t0 - 400, a = Math.max(0, Math.min(me.length, Math.floor(at / 35))), b = Math.max(0, Math.min(all, Math.floor((at - me.length * 35 - 250) / each)));
      setTyped(a);
      setChecked(b);
      pupils(b >= all ? 0 : -3 + 6 * (b ? b / all : a / me.length), b >= all ? 0 : 1);
      if (b >= all) clearInterval(i);
    }, 35);
    return () => clearInterval(i);
  }, [me, all]);
  const done = !!me && checked >= all, amount = op.gas ? money(op.amount, op.asset) : money(op.amountOut ?? op.amount, 1), cells = Math.min(24, all || 12), gas = op.gas ? ` and ${money(op.gas, 1)}` : "";
  const verdict = t?.found ? "Your main wallet is in this history." : <>Your main wallet: <b>not found</b></>;
  return (
    <div className="veil" role="dialog" aria-modal="true" aria-labelledby="h-r"><section className="rev" data-test="reveal">
      <div className="rv-l"><h1 id="h-r" tabIndex={-1}>Your wallet is ready</h1><p className="sum0">{amount}</p>{gas && <p className="ad">{gas.slice(1)}</p>}<p className="ad">{short(op.to!)}<Copy text={op.to!} /></p><Cat /></div>
      <div className="hunt">
        <div className="hh"><b>History of {short(op.to!)}</b><span>{t ? `${t.transactions} ${t.transactions === 1 ? "transaction" : "transactions"}` : ""}</span></div>
        <div className="hr0"><span className="rnd"><Icon n="arrow-down-to-line" /></span><span><b>{!t ? "Loading history" : op.asset !== 1 && !op.gas ? "Zqash swap" : t.fromPool ? "Zqash pool" : "Unknown"}</b><small>Sender</small></span><span className="r">+{amount}</span></div>
        <div className="sbox"><Icon n="search" c="s" /><span>{typed ? me.slice(0, typed) : "Your main wallet"}</span></div>
        <div className="chk" aria-hidden="true">{Array.from({ length: cells }, (_, i) => <i key={i} className={all && i < Math.round((checked / all) * cells) ? "on" : ""} />)}</div>
        <p>{checked ? `${checked} of ${all} addresses checked` : "Every address in this history"}</p>
        <div className={`verd ${done ? "on" : ""}`} aria-live="polite"><Icon n={t?.found ? "eye" : "eye-off"} /><span>{done ? verdict : "Looking for you"}</span></div>
        <div className="push"><Out className="btn k" href={solscan("account", op.to!)}>Open on Solscan. Try to find yourself.</Out><div className="duo"><Action kind="s" run={open} data-test="use-wallet" disabled={!w}>Use this wallet</Action><Action kind="s" run={home}>Back to account</Action></div></div>
      </div>
    </section></div>
  );
}
