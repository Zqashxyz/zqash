import { useEffect, useRef, useState, type ReactNode } from "react";
import { asset, format, money, parse } from "../lib/money.ts";
import { errorText } from "../lib/problems.ts";

export const Spinner = () => <span className="spinner" aria-hidden="true" />;
export const Hidden = () => (
  <span className="hidden-tag">
    <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M2 8c2 3.300 5 5 8 5s6-1.700 8-5M5 11.500 3.500 14M10 13v3M15 11.500l1.500 2.500" /></svg>
    Hidden
  </span>
);

/** A button that waits for a promise itself and shows the reason of a failure. */
export function Action({ run, children, kind = "dark", disabled, className = "", ...rest }: { run: () => unknown; children: ReactNode; kind?: "gold" | "dark" | "soft"; disabled?: boolean; className?: string; "data-test"?: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const live = useRef(true);
  useEffect(() => ((live.current = true), () => void (live.current = false)), []);
  return (
    <>
      <button
        type="button" className={`pill ${kind} ${className}`} disabled={disabled || busy} aria-busy={busy} {...rest}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await run();
          } catch (e) {
            if (live.current) setError(errorText(e));
          }
          if (live.current) setBusy(false);
        }}
      >
        {children}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="link" onClick={() => navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)), () => {})}>
      {done ? "Copied" : label}
    </button>
  );
}
export const Out = ({ href, children, className = "link" }: { href: string; children: ReactNode; className?: string }) => (
  <a className={className} href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);

/** A panel with a step: title, back, contents. */
export function Panel({ title, back, children, tone = "" }: { title?: ReactNode; back?: () => void; children: ReactNode; tone?: string }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => h.current?.focus({ preventScroll: true }), []);
  return (
    <section className={`panel ${tone}`}>
      {back && <button type="button" className="link back" onClick={back}>Back</button>}
      {title && <h1 ref={h} tabIndex={-1}>{title}</h1>}
      {children}
    </section>
  );
}
export function AssetPicker({ value, set, label }: { value: number; set(n: number): void; label: string }) {
  return (
    <div className="segment" role="group" aria-label={label}>
      {[1, 2].map((id) => <button key={id} type="button" aria-pressed={value === id} onClick={() => set(id)}>{asset(id).symbol}</button>)}
    </div>
  );
}
export function Amount({ id, text, set, chips, max, hint }: { id: number; text: string; set(s: string): void; chips: bigint[]; max?: bigint | undefined; hint?: ReactNode }) {
  const now = parse(text, id);
  return (
    <div className="amount-field">
      <label htmlFor="amount">Amount</label>
      <div className="amount-input">
        <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0.0" value={text} onChange={(e) => /^[\d.,]*$/.test(e.target.value) && set(e.target.value)} aria-describedby="amount-hint" />
        <span>{asset(id).symbol}</span>
      </div>
      <div className="chips">
        {chips.map((c) => <button key={String(c)} type="button" aria-pressed={now === c} onClick={() => set(format(c, id, 9))}>{format(c, id)}</button>)}
        {max !== undefined && max > 0n && <button type="button" aria-pressed={now === max} onClick={() => set(format(max, id, 9).replaceAll(",", ""))}>Max</button>}
      </div>
      <p id="amount-hint" className="hint">{hint}</p>
    </div>
  );
}
export function Timing({ now, set }: { now: boolean; set(b: boolean): void }) {
  return (
    <div className="timing" role="group" aria-label="When">
      <button type="button" aria-pressed={!now} onClick={() => set(false)}><b>In a few minutes</b><span>Random time, harder to match with your deposit</span></button>
      <button type="button" aria-pressed={now} onClick={() => set(true)}><b>Now</b><span>About 15 seconds</span></button>
    </div>
  );
}
export const Row = ({ k, v }: { k: ReactNode; v: ReactNode }) => <div className="row"><span>{k}</span><b>{v}</b></div>;
export const amountError = (v: bigint | null, id: number, min: bigint, max: bigint | undefined, over: string) =>
  v === null || v === 0n ? "" : v < min ? `Minimum is ${money(min, id)}.` : max !== undefined && v > max ? over : "";

/** The current time, once a second. */
export function useNow() {
  const [t, set] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const i = setInterval(() => set(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(i);
  }, []);
  return t;
}
