// One operation from start to end. Everything comes from the worker, so the screen is the same after a closed tab.
import { useEffect, useState } from "react";
import { client, sendNow } from "../client.ts";
import { solscan } from "../config.ts";
import { money, short } from "../lib/money.ts";
import { problemText } from "../lib/problems.ts";
import type { MainWallet } from "../lib/wallet.ts";
import type { OpView, Trace, View, WalletView } from "../protocol.ts";
import { Action, Copy, Hidden, Out, Panel, Spinner, useNow } from "./parts.tsx";

interface Props {
  op: OpView;
  v: View;
  main: MainWallet | null;
  /** the wallet window is open */
  signing: boolean;
  sign(id: string): Promise<void>;
  onConnect(): void;
  home(): void;
  go(to: "add" | "issue"): void;
  openWallet(index: number): void;
}
const TITLE: Record<string, string> = { proof: "Building quantum-safe proof…", asking: "Sending your request…", sending: "Sending on Solana…", swapping: "Swapping ZEC to SOL…", adding: "Adding to your account…", checking: "Checking your last try…" };

export function Operation(p: Props) {
  const { op, v } = p, now = useNow();
  useEffect(() => {
    if (["done", "refunded", "cancelled"].includes(op.step) && !op.seen && op.kind !== "issue") void client.seen(op.id);
  }, [op.step, op.id]);

  if (op.step === "cancelled") return <Panel title="Cancelled" back={p.home}><p>Nothing was sent. Your balance is the same.</p></Panel>;
  if (op.step === "refunded") return (
    <Panel title="Your ZEC is back" back={p.home}>
      <p>The swap didn't go through at your price, so {money(op.amount, op.asset)} returned to your account. <Hidden /></p>
      <Action run={() => p.go("issue")}>Try again</Action>
    </Panel>
  );
  if (op.step === "done") {
    if (op.kind === "issue") {
      const w = v.wallets.find((x) => x.index === op.walletIndex);
      return <Reveal w={w} op={op} home={() => (void client.seen(op.id), p.home())} open={() => (void client.seen(op.id), p.openWallet(op.walletIndex!))} />;
    }
    if (op.kind === "withdraw") return (
      <Panel title="Done" back={p.home}>
        <p className="big">{money(op.amount, op.asset)}</p>
        <p>Sent to {short(op.to!)}</p>
        <Out href={solscan("tx", op.signature!)}>Open on Solscan</Out>
      </Panel>
    );
    return (
      <Panel title={op.kind === "return" ? `+${money(op.amount, op.asset)}` : `Balance: ${money(v.balance[op.asset]!.total, op.asset)}`} back={p.home} tone="gold">
        <p><Hidden /></p>
        {op.kind === "return" && <p>Balance: {money(v.balance[op.asset]!.total, op.asset)}</p>}
        <Action run={() => p.go("issue")} data-test="next-issue">Get a fresh wallet</Action>
        <img className="cat" src="/cat.svg" alt="" width="180" height="107" />
      </Panel>
    );
  }

  const left = op.notBefore - now;
  if (op.step === "wallet") {
    const other = p.main && op.from !== p.main.address;
    return (
      <Panel title={p.signing ? "Confirm in your wallet" : `Add ${money(op.amount, op.asset)}`}>
        {p.signing ? <><Spinner /><p>{money(op.amount, op.asset)} from {short(op.from!)}</p></> : <>
          {op.problem && <p className="error" role="alert">{problemText(op.problem)}</p>}
          {other ? <p>Switch to {short(op.from!)} in {p.main!.name}, or cancel.</p> : <p>Nothing has been sent yet.</p>}
          {p.main ? <Action kind="gold" className="wide" disabled={!!other} run={() => p.sign(op.id)} data-test="continue">Continue in {p.main.name}</Action> : <Action kind="gold" className="wide" run={p.onConnect}>Connect wallet</Action>}
          <Action kind="soft" className="wide" run={async () => { await client.cancel(op.id); p.home(); }} data-test="cancel">Cancel</Action>
        </>}
      </Panel>
    );
  }
  if (op.step === "scheduled") return (
    <Panel title={op.kind === "issue" ? "Your wallet is on its way" : "Your withdrawal is on its way"}>
      <p className="big" role="timer">{left >= 60 ? `${Math.ceil(left / 60)} min` : `${Math.max(1, left)} sec`}</p>
      <p>{money(op.amount, op.asset)} leaves the pool at a random time. The proof is ready, so you can close this tab.</p>
      <Action className="wide" run={() => sendNow(op.id)} data-test="now">Now</Action>
      <Action kind="soft" className="wide" run={p.home}>Back to account</Action>
    </Panel>
  );
  return (
    <Panel title={op.kind === "return" ? "Sending it back…" : TITLE[op.step]}>
      <Spinner />
      <p>{op.kind === "return" && !op.amount ? "Collecting everything from the wallet" : money(op.amount, op.asset)}</p>
      {op.step === "sending" && op.queue && op.queue.ahead > 0 && !op.problem && <p className="note" role="status" data-test="queue">{op.queue.ahead === 1 ? "1 request goes" : `${op.queue.ahead} requests go`} before yours, about {op.queue.wait < 90 ? `${op.queue.wait} sec` : `${Math.ceil(op.queue.wait / 60)} min`}. Until it is sent, the money stays in your hidden balance.</p>}
      {op.problem ? <p className="error" role="alert">{problemText(op.problem)}</p> : <p className="hint">{op.step === "asking" ? "Keep this tab open until it goes through. If you close it, the app finishes when you come back." : "You can close this tab and come back. It picks up where it stopped."}</p>}
      {op.problem && <Action className="wide" run={() => client.retry(op.id)}>Try again</Action>}
      {op.problem && op.canCancel && <Action kind="soft" className="wide" run={() => client.cancel(op.id)}>Cancel</Action>}
      <Action kind="soft" className="wide" run={p.home}>Back to account</Action>
    </Panel>
  );
}

/** The key moment: the wallet is ready, and the user looks for themselves in it. The search is real, over the wallet history from the network. */
function Reveal({ w, op, home, open }: { w: WalletView | undefined; op: OpView; home(): void; open(): void }) {
  const [t, setT] = useState<Trace>(), [typed, setTyped] = useState(0);
  useEffect(() => {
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
  const me = t?.mains[0] ?? "", still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!me) return;
    if (still) return setTyped(me.length);
    const i = setInterval(() => setTyped((n) => (n >= me.length ? (clearInterval(i), n) : n + 1)), 35);
    return () => clearInterval(i);
  }, [me]);
  const searched = !!me && typed >= me.length, amount = op.amountOut ?? op.amount;
  return (
    <section className="panel gold reveal" data-test="reveal">
      <h1>Your wallet is ready</h1>
      <p className="big">{money(amount, 1)}</p>
      <p className="address">{op.to} <Copy text={op.to!} /></p>
      <div className="hunt" aria-live="polite">
        <div className="hunt-head"><span>History of {short(op.to!)}</span><span>{t ? `${t.transactions} ${t.transactions === 1 ? "transaction" : "transactions"}` : ""}</span></div>
        <div className="hunt-row"><i className="dot" /><span>{!t ? "Loading history" : op.asset !== 1 ? "Zqash swap" : t.fromPool ? "Zqash pool" : "Sender"}</span><b>+{money(amount, 1)}</b></div>
        <div className="hunt-search">
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="8.500" cy="8.500" r="5.500" /><path d="m13 13 4 4" /></svg>
          <span>{me ? me.slice(0, typed) : "Your main wallet"}</span>
        </div>
        <p className={`verdict ${searched ? "on" : ""}`}>{searched ? (t!.found ? "Your main wallet is in this history." : "Your main wallet: not found") : "\u00a0"}</p>
      </div>
      <Out className="pill dark wide" href={solscan("account", op.to!)}>Open on Solscan. Try to find yourself.</Out>
      <div className="pair">
        <Action kind="soft" run={open} data-test="use-wallet" disabled={!w}>Use this wallet</Action>
        <Action kind="soft" run={home}>Back to account</Action>
      </div>
      <img className="cat" src="/cat.svg" alt="" width="200" height="119" />
    </section>
  );
}
