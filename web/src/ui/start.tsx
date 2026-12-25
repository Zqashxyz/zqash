// Before the account: sign-in and the account key. One frame, only its middle changes.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppError, client } from "../client.ts";
import { config } from "../config.ts";
import { inApp, saveFile, way } from "../lib/keyfile.ts";
import { short } from "../lib/money.ts";
import { errorText } from "../lib/problems.ts";
import { BUTTONS, choices, enter, type Choice, type Entered, type MainWallet, type WalletState } from "../lib/wallet.ts";
import { watchPointer } from "./eyes.ts";
import type { IconName } from "./icons.ts";
import { Action, Cat, Icon, Logo, Out, Spinner, XMark } from "./parts.tsx";

const Say = ({ children, id }: { children: string; id?: string }) => (children ? <p className="sg-err" role="alert" id={id}>{children}</p> : null);
const Text = ({ children, run, ...rest }: { children: ReactNode; run(): void; "aria-busy"?: boolean | undefined; "data-test"?: string }) => <button type="button" className="sg-a" onClick={run} {...rest}>{children}</button>;
/** A button waits for its promise by itself. Only the last attempt may say something: an older one was replaced by it. */
function useRun() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), last = useRef(0);
  async function run(f: () => unknown) {
    const mine = ++last.current;
    setBusy(true);
    setError("");
    try {
      await f();
    } catch (e) {
      if (mine === last.current) setError(errorText(e));
    }
    if (mine === last.current) setBusy(false);
  }
  return { busy, error, run };
}

/** The frame stays in place, so the logo and the cat do not jump. `id` is the screen: a new one slides in. */
export function Frame({ id, children }: { id: string; children: ReactNode }) {
  const cat = useRef<SVGSVGElement>(null);
  useEffect(() => watchPointer(cat.current!), []);
  return (
    <div className="sg">
      <main className="sg-l" id="start"><div className="sg-c">
        <div className="sg-top">
          <a className="sg-logo" href={config.site.home} aria-label="Zqash, back to the site"><img src="/logo-black.svg" width="95" height="28" alt="" /></a>
          <Out className="sg-x" href={config.x} aria-label="Zqash on X"><XMark /></Out>
        </div>
        <div className="sg-body" key={id}>{children}</div>
        <footer className="sg-ft">
          <p>Zqash is an independent project, not affiliated with Zcash.</p>
          <ul><li><a className="sg-a" href={config.site.how}>How it works</a></li><li><Out className="sg-a" href={config.site.code}>GitHub</Out></li><li><a className="sg-a" href={config.site.faq}>FAQ</a></li></ul>
        </footer>
      </div></main>
      <aside className="sg-r"><div className="sg-p"><p className="sg-q"><span>Hide like Zcash.</span><span>Survive quantum.</span></p><Cat c="sg-cat" box={cat} /></div></aside>
    </div>
  );
}
export const Boot = () => <h1 role="status">Opening Zqash…</h1>;
export const Blocked = () => <><h1 tabIndex={-1}>Your browser blocked storage</h1><p className="sg-sub">Zqash keeps your account on this device. Turn off private browsing or open the page in another browser.</p></>;

// ---------- sign-in ----------
/** Our own list: a button when the wallet is in this browser, otherwise a link to get it. A press while it waits asks the wallet again: its window may be closed already. */
function WalletButton({ w, state, run }: { w: Choice; state: WalletState; run(f: () => Promise<boolean>): void }) {
  if (!w.connect) return <Out className={`sg-b has ${w.hint === "Open in app" ? "far" : ""}`} href={w.href!} data-test={`wallet-${w.name}`}><Logo src={w.icon} s={18} />{w.name}<small>{w.hint}</small></Out>;
  const waits = state.step?.name === w.name;
  return <button type="button" className="sg-b" aria-busy={waits || undefined} onClick={() => run(w.connect!)} data-test={`wallet-${w.name}`}>{waits ? <><Spinner />Waiting for your wallet</> : <><Logo src={w.icon} s={18} />{w.name}</>}</button>;
}
/** Stands where the error stands. */
const Hint = ({ state }: { state: WalletState }) => (state.switched && !state.step ? <p className="sg-hint sg-say" role="status">You switched wallets. Connect the new one.</p> : null);
export function Enter({ state, more }: { state: WalletState; more(): void }) {
  const main = state.current, a = useRun(), step = state.step;
  /** The spinner is there until the window of Privy is on the screen. Without Privy the wallet itself may keep silent: then a press asks it again. */
  const waits = (name: string) => step?.name === name && step.at !== "open", asked = (name: string) => step?.name === name && step.at === "connect";
  const press = (name: string) => {
    if (waits(name) && !asked(name)) return;
    void a.run(async () => {
      const r = await enter(name);
      if (r === "down") more();
      // The pressed button is gone after a sign-in: the keyboard goes on from the title.
      if (r === "connected") document.querySelector<HTMLElement>("#start h1")?.focus({ preventScroll: true });
    });
  };
  return (
    <>
      <h1 tabIndex={-1}>Create your account</h1><p className="sg-sub">{main ? "Your wallet is connected" : "Connect your Solana wallet to get started"}</p>
      {main ? <Connected main={main} />
        : <><div className="sg-ws">{BUTTONS.map(({ name, icon }) => <button key={name} type="button" className="sg-b" aria-busy={waits(name) || undefined} onClick={() => press(name)} data-test={`wallet-${name}`}>{waits(name) ? <Spinner /> : <Logo src={icon} s={18} />}{asked(name) ? "Waiting for your wallet" : `Continue with ${name}`}</button>)}</div>
          {a.error ? <Say>{a.error}</Say> : <Hint state={state} />}
          <p className="sg-more"><Text aria-busy={waits("") || undefined} run={() => press("")} data-test="more-wallets">More wallets</Text></p></>}
      <p className="sg-or">or</p>
      <KeyField kind={main ? "" : "y"} go="Open my account" pick="Use key file" run={(s, p) => client.restore(s, p)} />
      <p className="sg-new">New to Zqash? <a className="sg-a k" href={config.site.how}>How it works</a></p>
    </>
  );
}
function Connected({ main }: { main: MainWallet }) {
  const a = useRun();
  return (
    <>
      <div className="sg-ws"><div className="sg-b sg-me"><Logo src={main.icon} s={18} /><b>{short(main.address)}</b><Text run={() => void main.disconnect()} data-test="disconnect">Disconnect</Text></div>
        <button type="button" className="sg-b y" aria-busy={a.busy || undefined} onClick={() => { if (!a.busy) void a.run(() => client.create()); }} data-test="create">{a.busy && <Spinner />}Create my account</button></div>
      <Say>{a.error}</Say>
    </>
  );
}
/** Without Privy, or when it does not answer: every wallet found in the browser and the ones that can be installed. */
export function More({ state, back }: { state: WalletState; back(): void }) {
  const a = useRun();
  return (
    <>
      <button type="button" className="sg-a sg-back" onClick={back}><Icon n="chevron-left" />Back</button><h1 tabIndex={-1}>Connect your wallet</h1><p className="sg-sub">Use the Solana wallet you add funds from.</p>
      <div className="sg-ws l">{choices(state).map((w) => <WalletButton key={w.name} w={w} state={state} run={(f) => void a.run(async () => { if (await f()) back(); })} />)}</div>
      {a.error ? <Say>{a.error}</Say> : <Hint state={state} />}
    </>
  );
}
/** The same choice inside the account, in its right column. */
export function WalletList({ state, done }: { state: WalletState; done(): void }) {
  const [own, setOwn] = useState(import.meta.env.VITE_LOGIN !== "privy");
  const end = (r: Entered) => { if (r === "connected") done(); if (r === "down") setOwn(true); };
  return (
    <div className="wls">
      {own ? choices(state).map((w) => w.connect
        ? <Action key={w.name} kind="s" run={async () => { if (await w.connect!()) done(); }} data-test={`wallet-${w.name}`}><Logo src={w.icon} s={28} />{w.name}</Action>
        : <Out key={w.name} className="btn s" href={w.href!}><Logo src={w.icon} s={28} />{w.name}<small>{w.hint}</small></Out>)
        : <>{BUTTONS.map(({ name, icon }) => <Action key={name} kind="s" run={async () => end(await enter(name))} data-test={`wallet-${name}`}>{state.step?.name === name && state.step.at !== "open" ? <Spinner /> : <Logo src={icon} s={28} />}Continue with {name}</Action>)}
          <Action kind="w" run={async () => end(await enter())} data-test="more-wallets">More wallets</Action></>}
      {state.switched && !state.step && <p className="hint" role="status">You switched wallets. Connect the new one.</p>}
      {state.step?.at === "connect" && <p className="hint" role="status">Open your wallet and approve the connection.</p>}
    </div>
  );
}

// ---------- the account key ----------
const Pick = ({ children, className, icon, onFile }: { children: string; className: string; icon?: IconName; onFile(f: File): void }) => (
  <label className={className}>{icon && <Icon n={icon} />}{children}<input type="file" className="sr" accept=".json,application/json,text/plain" data-test="key-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} /></label>
);
/** A pasted string or a file, then a password if the file asks for it. The file goes to the worker as a whole, the page does not read it. `folded`: the file first, the string on request. */
function KeyField({ run, kind, go, pick, folded = false }: { run(source: File | string, password?: string): Promise<unknown>; kind: "y" | ""; go: string; pick: string; folded?: boolean }) {
  const [file, setFile] = useState<File | null>(null), [text, setText] = useState(""), [password, setPassword] = useState(""), [ask, setAsk] = useState(false), [wrong, setWrong] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false), [paste, setPaste] = useState(!folded);
  const box = useRef<HTMLDivElement>(null), next = useRef(""), last = useRef(0);
  const focus = (id: string) => box.current?.querySelector<HTMLElement>("#" + id)?.focus({ preventScroll: true });
  // The place for the keyboard after a change: the field that waits for an answer.
  useEffect(() => { if (next.current) focus(next.current); next.current = ""; });
  /** A new source: whatever was said about the previous one, or is still on its way, no longer matters. */
  const clean = () => { last.current++; setBusy(false); setError(""); setPassword(""); setAsk(false); setWrong(false); };
  async function open(source: File | string, pass?: string) {
    const mine = ++last.current;
    setBusy(true);
    setError("");
    try {
      await run(source, pass);
    } catch (e) {
      if (mine !== last.current) return;
      const p = e instanceof AppError ? e.problem : "failed";
      if (p === "password-needed") setAsk(true);
      else setError(errorText(e));
      if (p === "wrong-password") setWrong(true);
      next.current = p === "password-needed" || p === "wrong-password" ? "pw" : typeof source === "string" ? "key" : "";
    }
    if (mine === last.current) setBusy(false);
  }
  const choose = (f: File) => { clean(); setText(""); setFile(f); void open(f); };
  const drop = (typed = !folded) => { clean(); setFile(null); setPaste(typed); next.current = "key"; };
  function submit() {
    if (busy) return;
    if (ask && !password) return focus("pw");
    const s = file ?? text.trim();
    if (s) void open(s, password || undefined);
    else focus("key");
  }
  const row = file && <div className="sg-i sg-file"><Icon n="file-key-2" /><span>{file.name}</span><button type="button" onClick={() => drop()} aria-label="Remove the file"><Icon n="x" /></button></div>, foreign = folded && file && error && !ask;
  if (foreign || !(paste || file)) return (
    <div ref={box}>
      {foreign && <>{row}<Say>{error}</Say></>}
      <Pick className={`sg-b ${kind}`} icon="file-key-2" onFile={choose}>{pick}</Pick>
      <p className="sg-two"><Text run={() => drop(true)} data-test="key-paste">Paste the key instead</Text></p>
    </div>
  );
  const about = error ? { "aria-invalid": true, "aria-describedby": "key-err" } : {};
  return (
    <div ref={box}><form className="sg-f" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="sg-lb">{file ? <span>Account key</span> : <label htmlFor="key">Account key</label>}<Pick className="sg-a" onFile={choose}>{pick}</Pick></div>
      {row || <input className="sg-i" id="key" name="account-key" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="zq1…" value={text} onChange={(e) => { clean(); setText(e.target.value); }} data-test="key-text" {...(!ask && about)} />}
      {ask && <>{!wrong && <p className="sg-hint" role="status">This file has a password. Enter it below.</p>}
        <div className="sg-pw"><div className="sg-lb"><label htmlFor="pw">Password</label></div><input className="sg-i" id="pw" type="password" autoComplete="off" value={password} onChange={(e) => { setError(""); setPassword(e.target.value); }} data-test="key-password" {...about} /></div></>}
      <Say id="key-err">{error}</Say>
      <button className={`sg-b ${kind}`} aria-busy={busy || undefined} data-test="key-submit">{busy && <Spinner />}{go}</button>
    </form></div>
  );
}
/** Nobody tells the page whether the file was really saved, so a press is not a copy yet: the second step checks it, and only then the account can take money. */
export function SaveKey() {
  const [tried, setTried] = useState<"" | "file" | "key">(""), [ask, setAsk] = useState(false), [password, setPassword] = useState(""), [shown, setShown] = useState(""), [copied, setCopied] = useState(false), [how, setHow] = useState(way), a = useRun(), only = how === "copy";
  const save = () => { if (!a.busy) void a.run(async () => {
    const r = await saveFile(password || undefined);
    if (r === "sent") (setTried("file"), setAsk(false));
    // No file here: the key itself is the way.
    if (r === "no") (setHow("copy"), setAsk(false), await reveal());
  }); };
  async function reveal() {
    const key = shown || (await client.keyText()), ok = await Promise.resolve().then(() => navigator.clipboard.writeText(key)).then(() => true, () => false);
    // The clipboard may be closed, and inside an app it may say yes and do nothing: then the key is there to copy by hand.
    if (!ok || inApp()) setShown(key);
    setCopied(ok);
    setTried("key");
  }
  const copy = () => void a.run(reveal);
  return (
    <>
      <h1 tabIndex={-1}>Save your account key</h1><p className="sg-lead">Lose this key, lose the account.</p><p className="sg-sub">{only ? "This key" : "This file"} opens your account and every wallet it gives you, on any device. Nobody can reset it.</p>
      <ol className="sg-st">
        <li><h2><i>1</i>{only ? "Save the key" : "Save the file"}</h2>
          {how === "share" && !tried && <p className="sg-hint">Tap the button, then choose Save to Files.</p>}
          {ask && <form className="sg-f sg-npw" onSubmit={(e) => { e.preventDefault(); save(); }}><input type="text" hidden readOnly autoComplete="username" value="Zqash account key" /><div className="sg-lb"><label htmlFor="npw">Password for this file</label></div><input className="sg-i" id="npw" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} data-test="new-password" /><p className="sg-hint">You'll need both the file and the password.</p></form>}
          {only ? <button type="button" className={`sg-b ${tried ? "" : "y"}`} aria-busy={a.busy || undefined} onClick={copy} data-test="copy-account-key">{tried ? "Copy again" : "Copy the key"}</button>
            : <button type="button" className={`sg-b ${tried ? "" : "y"}`} aria-busy={a.busy || undefined} onClick={save} data-test="save-key">{tried === "file" ? "Save again" : "Save key file"}</button>}
          <Say>{a.error}</Say>
          {!only && <p className="sg-two">{ask || tried ? <span /> : <Text run={() => setAsk(true)} data-test="add-password">Add a password</Text>}<Text run={copy} data-test="copy-account-key">Copy the key instead</Text></p>}
          {shown && <input className="sg-i sg-shown" readOnly value={shown} aria-label="Account key" onFocus={(e) => e.target.select()} data-test="key-shown" />}
          {tried === "key" && <p className="sg-hint sg-say" role="status">{copied ? "Key copied. " : "Select the key and copy it. "}Anyone who has it can spend your whole balance. Put it in a password manager, never in a chat or a screenshot.</p>}
        </li>
        <li className={tried ? "" : "sg-off"} inert={!tried}><h2><i>2</i>Check your copy</h2><p className="sg-hint">{tried === "key" ? "Paste the key from the place where you saved it." : "Pick the file you just saved."} Then you can add funds.</p><KeyField key={tried === "key" ? "key" : "file"} folded={tried !== "key"} kind={tried ? "y" : ""} go="Continue" pick="Choose the saved file" run={(s, p) => client.confirmBackup(s, p)} /></li>
      </ol>
    </>
  );
}
export const Ready = ({ next }: { next(): void }) => <><h1 tabIndex={-1}>Your private account is ready</h1><p className="sg-sub">Add SOL or ZEC. Your balance stays hidden.</p><span className="sg-tag"><Icon n="eye-off" />Hidden</span><button type="button" className="sg-b y" onClick={next} data-test="ready-next">Add funds</button></>;
