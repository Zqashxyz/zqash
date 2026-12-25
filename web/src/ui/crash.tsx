// The last screen: the interface broke. The account is in the storage of the browser, a reload brings it back.
import { Component, type ReactNode } from "react";

export class Crash extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError = () => ({ broken: true });
  override componentDidCatch() {
    document.body.className = "start";
    document.body.style.overflow = "";
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="sg"><main className="sg-l"><div className="sg-c" role="alert">
        <div className="sg-top"><span className="sg-logo"><img src="/logo-black.svg" width="95" height="28" alt="Zqash" /></span></div>
        <h1>This page stopped working</h1><p className="sg-sub">Your account is still on this device. Reload the page to open it.</p>
        <button type="button" className="sg-b y sg-go" onClick={() => location.reload()} data-test="reload">Reload the page</button>
      </div></main></div>
    );
  }
}
