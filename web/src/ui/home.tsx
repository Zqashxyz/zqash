// Account: balance, wallets, history. And one wallet in full.
import { useEffect, useState } from "react";
import { client } from "../client.ts";
import { config, solscan } from "../config.ts";
import { money, short } from "../lib/money.ts";
import type { HistoryView, Inspect, OpView, View, WalletView } from "../protocol.ts";
import { Action, Copy, Hidden, Out, Panel, Row, Spinner } from "./parts.tsx";

const open = (o: OpView) => !["done", "refunded", "cancelled"].includes(o.step);
const opText = (o: OpView) =>
  o.kind === "deposit" ? (o.step === "wallet" ? "Waiting for your wallet" : "Adding funds") : o.kind === "return" ? "Sending it back" : o.kind === "withdraw" ? "Withdrawing" : o.step === "scheduled" ? "Fresh wallet on its way" : o.step === "done" ? "Your wallet is ready" : "Getting a fresh wallet";
const H: Record<HistoryView["type"], string> = { deposit: "Added", return: "Sent back", issue: "Fresh wallet", withdraw: "Withdrawn", convert: "Swapped", refund: "Returned to account" };
const when = (t: number) => (t ? new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export function Home({ v, go, openOp, openWallet }: { v: View; go(to: "add" | "issue" | "withdraw" | "tier"): void; openOp(id: string): void; openWallet(i: number): void }) {
  const [sol, zec] = [v.balance[1]!, v.balance[2]!], empty = !sol.total && !zec.total;
  const ops = v.ops.filter((o) => o.kind !== "merge" && (open(o) || (o.kind === "issue" && o.step === "done" && !o.seen))), wallets = v.wallets.filter((w) => w.state !== "returned");
  const lines = !empty && sol.total ? [money(sol.total, 1), ...(zec.total ? [money(zec.total, 2)] : [])] : [zec.total ? money(zec.total, 2) : money(0n, 1)];
  const canIssue = sol.available >= config.assets[1].minIssue || zec.available >= config.assets[2].minIssue;
  return (
    <div className="home">
      <section className="balance" aria-label="Balance">
        <div className="balance-top"><h1>{empty && !v.synced ? "Opening your account…" : `Balance: ${lines[0]}`}</h1>{lines[1] && <p>{lines[1]}</p>}<Hidden /></div>
        <div className="buttons">
          {canIssue ? <Action kind="gold" run={() => go("issue")} data-test="go-issue">Get a fresh wallet</Action> : <Action kind="gold" run={() => go("add")} data-test="go-add">Add funds</Action>}
          {canIssue && <Action kind="soft" run={() => go("add")} data-test="go-add">Add funds</Action>}
          {!empty && <Action kind="soft" run={() => go("withdraw")} data-test="go-withdraw">Withdraw</Action>}
        </div>
        <p className="motto"><span>Hide like Zcash.</span> <span>Survive quantum.</span></p>
      </section>
      {v.terms?.token && <button type="button" className="item" onClick={() => go("tier")} data-test="tier"><i className="dot" /><span>{v.terms.name ?? "Tiers"}<small>{v.terms.active} of {v.terms.wallets} {v.terms.wallets === 1 ? "wallet" : "wallets"} in use, deposit fee {v.terms.feeBps / 100}%</small></span><b>{v.terms.next ? "Upgrade" : ""}</b></button>}
      {ops.length > 0 && <section aria-label="In progress" className="list">
        {ops.map((o) => <button type="button" key={o.id} className="item live" onClick={() => openOp(o.id)} data-test="op">{open(o) ? <Spinner /> : <i className="dot" />}<span>{opText(o)}</span><b>{o.amount ? money(o.amount, o.asset) : ""}</b></button>)}
      </section>}
      {empty && !v.history.length ? (
        <section className="guide"><h2>How a trade goes</h2><ol>
          <li><b>Add funds</b><span>SOL or ZEC goes into your hidden balance.</span></li>
          <li><b>Get a fresh wallet</b><span>It arrives with SOL on it, ready for any terminal.</span></li>
          <li><b>Send it back</b><span>Done trading? The money returns to your hidden balance.</span></li>
        </ol></section>
      ) : <>
        {wallets.length > 0 && <section aria-labelledby="w" className="list"><h2 id="w">Your wallets</h2>
          {wallets.map((w) => <button type="button" key={w.index} className="item" onClick={() => openWallet(w.index)} data-test="wallet-item"><i className="dot" /><span>{short(w.address)}<small>{w.state === "coming" ? "On its way" : "Active"}</small></span><b>{money(w.balance ?? w.issued, 1)}</b></button>)}
        </section>}
        {v.history.length > 0 && <section aria-labelledby="h" className="list"><h2 id="h">History</h2><p className="hint">Only you see this list.</p>
          {v.history.slice(0, 30).map((h, i) => (
            <Out key={h.signature + i} className="item" href={solscan("tx", h.signature)}><span>{H[h.type]}<small>{h.type === "issue" || h.type === "return" ? `Wallet ${short(h.address!)}` : when(h.time)}</small></span><b>{h.type === "deposit" || h.type === "return" || h.type === "refund" ? "+" : "-"}{money(h.amount, h.asset)}</b></Out>
          ))}
        </section>}
      </>}
    </div>
  );
}

export function Wallet({ w, busy, back, openOp }: { w: WalletView; busy: OpView | undefined; back(): void; openOp(id: string): void }) {
  const apps = config.wallets, [app, setApp] = useState(apps[0]!), [shown, setShown] = useState(""), [copied, setCopied] = useState(false), [confirm, setConfirm] = useState<Inspect>();
  useEffect(() => void client.inspect(w.index).catch(() => {}), [w.index]);
  async function copyKey() {
    const k = await client.walletSecret(w.index);
    try {
      await navigator.clipboard.writeText(k);
      setCopied(true);
    } catch {
      setShown(k);
    }
  }
  if (confirm) return (
    <Panel title="Send it back" back={() => setConfirm(undefined)}>
      <p className="big">{money(confirm.sol + confirm.extra, 1)}</p>
      <p>Everything on {short(w.address)} returns to your hidden balance.</p>
      {confirm.tokens.length > 0 && <p className="note" role="status">{confirm.tokens.length === 1 ? "1 token is" : `${confirm.tokens.length} tokens are`} still on this wallet. Sell {confirm.tokens.length === 1 ? "it" : "them"} before you send the SOL back, or it stays there.</p>}
      <Action kind="gold" className="wide" disabled={confirm.sol + confirm.extra < 1_100_000n} run={async () => openOp(await client.sendBack(w.index))} data-test="send-back-confirm">Send it back</Action>
    </Panel>
  );
  return (
    <Panel title={w.state === "returned" ? "Wallet sent back" : "Your fresh wallet"} back={back}>
      <p className="address">{w.address} <Copy text={w.address} /></p>
      <div className="rows"><Row k="Status" v={w.state === "active" ? "Active" : w.state === "coming" ? "On its way" : "Empty"} /><Row k="Balance" v={w.balance === undefined ? "…" : money(w.balance, 1)} /></div>
      <Out href={solscan("account", w.address)}>Open on Solscan</Out>
      {w.state !== "coming" && <div className="import">
        <h2>Add it to your wallet</h2>
        <div className="segment" role="group" aria-label="Wallet app">{apps.map((x) => <button key={x.name} type="button" aria-pressed={x === app} onClick={() => setApp(x)}>{x.name}</button>)}</div>
        <ol className="plain">{app.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <Action className="wide" run={copyKey} data-test="copy-key">{copied ? "Private key copied" : "Copy private key"}</Action>
        {shown && <label className="field">Private key<input readOnly value={shown} onFocus={(e) => e.target.select()} /></label>}
        <p className="hint">This key opens only this wallet. Your main wallet and account key stay out of it.</p>
      </div>}
      {w.state === "active" && (busy
        ? <Action kind="gold" className="wide" run={() => openOp(busy.id)}>Sending it back…</Action>
        : <><Action kind="gold" className="wide" run={async () => setConfirm(await client.inspect(w.index))} data-test="send-back">Send it back</Action>
          <p className="hint">Always return money this way. A direct transfer to your main wallet links the two.</p></>)}
    </Panel>
  );
}
