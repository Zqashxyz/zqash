// Small blocks every screen is made of. Class names come from the design, see app.css.
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from "react";
import type { WalletApp } from "../config.ts";
import { asset, format, money, parse } from "../lib/money.ts";
import { errorText } from "../lib/problems.ts";
import type { OpView } from "../protocol.ts";
import { CAT, ICONS, type IconName } from "./icons.ts";

export function Icon({ n, c = "", style }: { n: IconName; c?: string; style?: CSSProperties }) {
  const solid = n.endsWith("!");
  return <svg className={`i ${solid ? "f " : ""}${c}`} style={style} viewBox={solid ? "0 0 256 256" : "0 0 24 24"} aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[n] }} />;
}
export const XMark = () => <svg className="i f s" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.2 2.3h3.3l-7.2 8.2 8.5 11.2h-6.7l-5.2-6.8-6 6.8H1.7l7.7-8.8L1.3 2.3h6.8l4.7 6.2zm-1.2 17.5h1.8L7.1 4.1h-2z" /></svg>;
const Eyes = () => <>{([1, 3] as const).map((i) => <g className="eye" key={i}><path d={CAT[i]} fill="#fff" /><g className="pup"><path d={CAT[i === 1 ? 2 : 4]} fill="#1B1A1A" /></g></g>)}</>;
export const Cat = ({ c = "cat", box }: { c?: string; box?: Ref<SVGSVGElement> }) => <svg className={c} ref={box} viewBox="32.8 31.21 232.06 137.62" aria-hidden="true"><path className="b" d={CAT[0]} fill="#1B1A1A" /><Eyes /></svg>;
const DOTS = Array.from({ length: 16 }, (_, i) => (i * 22.5 * Math.PI) / 180);
export const Seal = () => (
  <div className="seal"><svg viewBox="0 0 128 128" aria-hidden="true">
    <g fill="#FFC931"><circle cx="64" cy="64" r="52" />{DOTS.map((a) => <circle key={a} cx={(64 + Math.cos(a) * 50).toFixed(1)} cy={(64 + Math.sin(a) * 50).toFixed(1)} r="12.5" />)}</g>
    <circle cx="64" cy="64" r="46" fill="#1B1A1A" /><g transform="translate(64 66) scale(.46) translate(-153 -132)"><Eyes /></g>
  </svg></div>
);
interface SvgBox { x?: number; y?: number; width?: number; height?: number }
export const Coin = ({ id, c = "coin", ...box }: { id: number; c?: string } & SvgBox) => __BAGS__ && id > 255
  ? <svg className={c} {...box} viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="#1B1A1A" /><text x="20" y="27" textAnchor="middle" fontSize="20" fontWeight="600" fill="#FFC931">{asset(id).symbol.slice(0, 1).toUpperCase()}</text></svg>
  : id === 1
  ? <svg className={c} {...box} viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="#1B1A1A" /><g transform="translate(10.6 12.6) scale(.0473)" fill="#fff"><path d="M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7zM64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8zM333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z" /></g></svg>
  : <svg className={c} {...box} viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="#F4B728" /><path fill="#fff" d="M15.096 19.846h6.297v3.35h-3.875c.064.958.097 1.847.161 2.804h-3.261v-2.77h-3.876c0-1.093-.129-2.187.065-3.213.097-.547.678-1.026 1.033-1.504a462.137 462.137 0 013.714-4.581c.485-.582.969-1.129 1.518-1.778h-6.04v-3.35h3.586V6h3.132v2.735h3.908c0 1.128.129 2.222-.065 3.248-.097.547-.678 1.026-1.065 1.504a462.138 462.138 0 01-3.714 4.581 37.083 37.083 0 01-1.518 1.778z" /></svg>;

export const Spinner = () => <span className="spin" aria-hidden="true" />;
export const Rnd = ({ n, c = "", style }: { n: IconName; c?: string; style?: CSSProperties }) => <span className={`rnd ${c}`} style={style}><Icon n={n} /></span>;
export const Hidden = ({ c = "" }: { c?: string }) => <span className={`tagh ${c}`}><Icon n="eye-off" c="xs" />Hidden</span>;
/** A picture that takes the free space of a card. */
export const Art = ({ f, c = "" }: { f: "box" | "key" | "shield" | "wallet"; c?: string }) => <div className={`art ${c}`} aria-hidden="true"><img src={`/art/${f}.svg`} alt="" /></div>;
export const Logo = ({ src, s }: { src: string; s: number }) => <img className="lg" src={src} width={s} height={s} alt="" />;
export const appLabel = (a: WalletApp) => a.label ?? a.name;
export const Row = ({ k, v }: { k: ReactNode; v: ReactNode }) => <div className="rw"><span>{k}</span><b>{v}</b></div>;
export const pct = (bps: number) => bps / 100 + "%";
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Width of an amount in its own font size, a little more than the real one. The styles make a long amount smaller by it, so it stays in its card. */
const ems = (s: string) => [...s].reduce((a, c) => a + (/[.,\s]/.test(c) ? 0.23 : /\d/.test(c) ? 0.6 : 0.62), 0);
/** An amount: the eye button covers it. With `run` a new value is reached in 250 ms instead of a jump. */
export function V({ children, run }: { children: string; run?: boolean }) {
  const [shown, show] = useState(children), from = useRef(children);
  useEffect(() => {
    const a = from.current, b = children, [x, y] = [a, b].map((s) => parseFloat(s.replace(/,/g, ""))) as [number, number], unit = b.split(" ")[1];
    from.current = b;
    if (!run || a === b || isNaN(x) || isNaN(y) || unit !== a.split(" ")[1] || document.body.classList.contains("covered") || calm()) return show(b);
    const t0 = performance.now(), digits = (b.split(" ")[0]!.split(".")[1] ?? "").length;
    let f = requestAnimationFrame(function step(t) {
      const p = Math.min(1, Math.max(0, t - t0) / 250);
      show(p < 1 ? `${(x + (y - x) * (1 - (1 - p) ** 3)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}` : b);
      if (p < 1) f = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(f);
  }, [children, run]);
  const text = run ? shown : children;
  return <span className="v" style={{ "--l": ems(text).toFixed(2) } as CSSProperties}>{text}</span>;
}

/** A button that waits for a promise itself and shows the reason of a failure. */
export function Action({ run, children, kind = "k", disabled, className = "", style, ...rest }: { run: () => unknown; children: ReactNode; kind?: "y" | "k" | "s" | "w"; disabled?: boolean | undefined; className?: string; style?: CSSProperties; "data-test"?: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const live = useRef(true);
  useEffect(() => ((live.current = true), () => void (live.current = false)), []);
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <button
        type="button" className={`btn ${kind} ${className}`} style={style} disabled={disabled || busy} aria-busy={busy} {...rest}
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
    </>
  );
}
export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="link" onClick={() => navigator.clipboard.writeText(text).then(() => (setDone(true), say("Copied"), setTimeout(() => setDone(false), 1500)), () => {})}>
      <Icon n={done ? "check" : "copy"} c="xs" />{done ? "Copied" : label}
    </button>
  );
}
export const Out = ({ href, children, className = "link", ...rest }: { href: string; children: ReactNode; className?: string; "aria-label"?: string; "data-tip"?: string }) => (
  <a className={className} href={href} target="_blank" rel="noopener noreferrer" {...rest}>{children}</a>
);

/** The right column card. `id` changes with the contents: the body slides in again. `size`: long forms push the account card out in a low window. */
export function Panel({ id, title, back, onlyPhoneBack, size = "", foot, children }: { id: string; title: ReactNode; back?: (() => void) | undefined; onlyPhoneBack?: boolean | undefined; size?: "" | "md" | "lg"; foot?: ReactNode; children?: ReactNode }) {
  return (
    <section className={`card pan ${size}`} aria-labelledby="h-p">
      <div className="hd">{back && <button type="button" className={`back ${onlyPhoneBack ? "ph" : ""}`} onClick={back} aria-label="Back"><Icon n="chevron-left" c="s" /></button>}<h2 id="h-p" tabIndex={-1}>{title}</h2></div>
      <div className="fbody" key={id}>{children}{foot && <div className="push">{foot}</div>}</div>
    </section>
  );
}
const other = (id: number) => (id === 1 ? 2 : 1);
export const CoinPick = ({ label, id, sub, change }: { label: string; id: number; sub: ReactNode; change?: ((id: number) => void) | undefined }) => (
  <div className="in pick"><Coin id={id} width={46} height={46} /><span><b>{label} {asset(id).symbol}</b><small>{sub}</small></span>
    {change && <button type="button" className="pill" onClick={() => change(other(id))} aria-label={`Change to ${asset(other(id)).symbol}`} data-test="coin">Change</button>}
  </div>
);
export function Amount({ id, text, set, chips, max, error, hint, fee }: { id: number; text: string; set(s: string): void; chips: bigint[]; max?: bigint | undefined; error?: string; hint?: ReactNode; fee?: [string, string] | undefined }) {
  const now = parse(text, id);
  return (
    <div className={`in amt ${error ? "bad" : ""}`}>
      <div className="top"><label htmlFor="amount">Amount</label><span className="unit"><Coin id={id} />{asset(id).symbol}</span></div>
      <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0.0" value={text} onChange={(e) => /^[\d.,]*$/.test(e.target.value) && set(e.target.value)} aria-describedby="amount-hint" aria-invalid={error ? true : undefined} />
      {(chips.length > 0 || !!max) && <div className="chips">
        {chips.map((c) => <button key={String(c)} type="button" aria-pressed={now === c} onClick={() => set(format(c, id, 9))}>{format(c, id)}</button>)}
        {!!max && <button type="button" aria-pressed={now === max} onClick={() => set(format(max, id, 9).replaceAll(",", ""))}>Max</button>}
      </div>}
      <div id="amount-hint">{error ? <p className="hint error" role="alert">{error}</p> : hint ? <p className="hint">{hint}</p> : null}</div>
      {fee && <p className="fee"><Icon n="info" c="xs" />{fee[0]}<b>{fee[1]}</b></p>}
    </div>
  );
}
export const Timing = ({ now, set, later = ["In a few minutes", "Random time, harder to match with your deposit"] }: { now: boolean; set(b: boolean): void; later?: [string, string] }) => (
  <div className="in pick" role="group" aria-label="When"><Rnd n={now ? "zap" : "clock"} style={{ background: "var(--soft)" }} />
    <span><b>{now ? "Now" : later[0]}</b><small>{now ? "About 15 seconds" : later[1]}</small></span>
    <button type="button" className="pill" onClick={() => set(!now)} aria-label={`Change to ${now ? later[0] : "Now"}`} data-test="timing">Change</button>
  </div>
);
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
export const leftText = (left: number) => (left >= 60 ? `${Math.ceil(left / 60)} min` : `${Math.max(1, left)} sec`);
export const Left = ({ op }: { op: OpView }) => <>{leftText(op.notBefore - useNow())}</>;

function useMedia(q: string) {
  return useSyncExternalStore((f) => { const m = matchMedia(q); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, () => matchMedia(q).matches);
}
export const usePhone = () => useMedia("(max-width:819px)");
/** For screen readers: what changed without a new page. */
export const say = (t: string) => { const e = document.getElementById("say"); if (e) e.textContent = t; };

/** A menu: closes on a click outside and on Escape, before anything else reacts to that key. */
export function useMenu<T extends HTMLElement>() {
  const [open, set] = useState(false), box = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => void (box.current?.contains(e.target as Node) || set(false));
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      set(false);
      box.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
    };
    addEventListener("pointerdown", out, true);
    addEventListener("keydown", key, true);
    return () => (removeEventListener("pointerdown", out, true), removeEventListener("keydown", key, true));
  }, [open]);
  return { open, set, box };
}
