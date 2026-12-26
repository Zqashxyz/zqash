// Rows of the lists: history, an operation in progress, a wallet.
import { solscan } from "../config.ts";
import { BAGS } from "../bags/types.ts";
import { ORDERS } from "../orders/types.ts";
import { DROPS } from "../drops/types.ts";
import { money, short } from "../lib/money.ts";
import type { Go } from "../lib/nav.ts";
import { lastReturn, returning, waiting, worth } from "../lib/stats.ts";
import type { HistoryView, OpView, View, WalletView } from "../protocol.ts";
import type { IconName } from "./icons.ts";
import { Icon, Left, Out, Rnd, Spinner, V } from "./parts.tsx";

export const TYPE: Record<HistoryView["type"], [string, IconName]> = { deposit: ["Added", "arrow-down-to-line"], return: ["Sent back", "undo-2"], issue: ["Fresh wallet", "wallet"], withdraw: ["Withdrawn", "arrow-up-from-line"], convert: ["Swapped", "arrow-left-right"], refund: ["Returned to account", "rotate-ccw"], drop: [DROPS ? "Drop" : "Added", DROPS ? "droplet" : "arrow-down-to-line"], ...((BAGS ? { hide: ["Coin hidden", "eye-off"], take: ["Coin taken out", "wallet"], topup: ["SOL for fees", "zap"] } : {}) as Record<"hide" | "take" | "topup", [string, IconName]>), ...((ORDERS ? { placed: ["Order placed", "clock"], sold: ["Order sold", "check"], unsold: ["Order returned", "rotate-ccw"] } : {}) as Record<"placed" | "sold" | "unsold", [string, IconName]>) };
export const opText = (o: OpView) =>
  __SUPPLY__ && o.kind === "hide" ? (o.step === "wallet" ? "Waiting for your wallet" : "Hiding it") : ORDERS && o.kind === "limit" ? "Placing your order" : o.kind === "deposit" ? (o.step === "wallet" ? "Waiting for your wallet" : "Adding funds") : o.kind === "return" ? "Sending it back" : o.kind === "withdraw" ? "Withdrawing" : o.step === "scheduled" ? "Fresh wallet on its way" : o.step === "done" ? "Your wallet is ready" : "Getting a fresh wallet";
export const when = (t: number) => (t ? new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const opened = Date.now() / 1000;

export function HistRow({ h, wide }: { h: HistoryView; wide?: boolean }) {
  const [name, icon] = TYPE[h.type], plus = h.type === "deposit" || h.type === "return" || h.type === "refund" || h.type === "drop" || (BAGS && h.type === "hide") || (ORDERS && (h.type === "sold" || h.type === "unsold"));
  const wallet = h.address && h.walletIndex !== undefined ? `Wallet ${short(h.address)}` : "", from = wallet || (h.type === "convert" ? "" : h.type === "withdraw" && h.address ? `To ${short(h.address)}` : h.type === "deposit" || (__SUPPLY__ && h.type === "hide") ? "Main wallet" : "");
  const sub = ORDERS && h.type === "sold" ? `${money(h.amount, h.asset)} sold` : h.type === "convert" && h.amountOut ? `Came as ${money(h.amountOut, 1)}` : wallet || when(h.time);
  return (
    <Out className={`row ${h.time > opened ? "new" : ""}`} href={solscan("tx", h.signature)}>
      <Rnd n={icon} />
      <span className="c1"><b>{name}</b><small>{wide ? from || sub : from && from !== wallet ? <><span className="nx">{sub}</span><span className="wx">{from}</span></> : sub}</small></span>
      <span className="c2">{when(h.time)}</span>
      <span className="c2 c3">{h.type === "issue" && h.asset === 2 && h.amountOut ? <>Arrived as <V>{money(h.amountOut, 1)}</V></> : ""}</span>
      <span className="c2 c4">Tx {short(h.signature)}</span>
      <span className="r"><V>{(plus ? "+" : "-") + (ORDERS && h.got !== undefined ? money(h.got, 1) : money(h.amount, h.asset))}</V></span>
      <Icon n="external-link" c="s" />
    </Out>
  );
}
export const OpRow = ({ o, go }: { o: OpView; go: Go }) => (
  <button type="button" className="row live new" onClick={() => go.op(o.id)} data-test="op">
    <span className="rnd">{o.step === "done" ? <Icon n="wallet" /> : <Spinner />}</span>
    <span><b>{opText(o)}</b><small>{o.problem ? "Needs a look" : o.step === "scheduled" ? <><Left op={o} /> left</> : o.step === "done" ? "Open it" : "In progress"}</small></span>
    <span className="r">{o.amount ? <V>{money(o.amount, o.asset)}</V> : null}</span>
  </button>
);
export function WalletRow({ v, w, on, go }: { v: View; w: WalletView; on?: boolean; go: Go }) {
  const busy = returning(v, w), op = waiting(v, w), gone = w.state === "returned", coming = w.state === "coming", back = gone ? lastReturn(v, w) : undefined;
  return (
    <div className={`in wcard ${gone ? "gone0" : ""}`} data-on={!!on}>
      <button type="button" className="main" onClick={() => go.wallet(w.index)} data-test="wallet-item" data-state={w.state} aria-label={`Open wallet ${short(w.address)}`} />
      <Rnd n={coming ? "clock" : gone ? "check" : "wallet"} />
      <div><b>{short(w.address)}</b><small><i className={`st ${w.state === "active" ? "" : "e"}`} />{coming ? "On its way" : gone ? "Sent back" : "Active"}</small></div>
      <span className="w3">{w.address}</span>
      <span className="w2">{coming || !w.time ? "" : `Since ${when(w.time)}`}</span>
      <div className="r"><b><V>{back ? "+" + money(back.amount, 1) : money(worth(w), 1)}</V></b>
        {gone ? <small>{when(back?.time ?? w.time)}</small>
          : coming ? <small>{op?.step === "scheduled" ? <><Left op={op} /> left</> : "A few seconds"}</small>
          : busy ? <button type="button" className="link" onClick={() => go.op(busy.id)}>Sending it back…</button>
          : <button type="button" className="link" onClick={() => go.sendBack(w.index)} aria-label={`Send it back, ${short(w.address)}`}>Send it back</button>}
      </div>
    </div>
  );
}
