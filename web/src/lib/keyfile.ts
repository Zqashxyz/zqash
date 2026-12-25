// Saving the account key file. A usual browser downloads it. The browser inside a wallet app cannot: it opens the file instead of the app, or does nothing.
// There the file goes to the share sheet of the phone, and without one the key is shown to copy.
import { client } from "../client.ts";
import { config } from "../config.ts";
import { walletState } from "./wallet.ts";

const NAME = "zqash-account-key.json", TYPE = "application/json";
/** The page is open inside an app, not in a browser. Wallets on a phone live only in their own apps, so a wallet found on the page means the same. */
export function inApp() {
  const ua = navigator.userAgent, ios = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1), android = /android/i.test(ua);
  if (!ios && !android) return false;
  return /phantom|solflare|backpack|; wv\)/i.test(ua) || (ios && !/safari\//i.test(ua)) || walletState().found.some((w) => config.wallets.some((k) => k.standard && w.name.startsWith(k.standard)));
}
const canShare = (f: File) => { try { return !!navigator.share && !!navigator.canShare?.({ files: [f] }); } catch { return false; } };
/** download: a usual browser. share: the share sheet. copy: no way to save a file here. */
export const way = () => (!inApp() ? "download" : canShare(new File(["{}"], NAME, { type: TYPE })) ? "share" : "copy");

/** sent: given to the browser or to the share sheet, nobody tells us whether the file is really there. closed: the share sheet was closed. no: the file cannot be saved here. */
export async function saveFile(password?: string): Promise<"sent" | "closed" | "no"> {
  const how = way();
  if (how === "copy") return "no";
  const blob = await client.keyFile(password);
  if (how === "share") {
    try {
      await navigator.share({ files: [new File([blob], NAME, { type: TYPE })] });
      return "sent";
    } catch (e) {
      return (e as Error)?.name === "AbortError" ? "closed" : "no";
    }
  }
  const url = URL.createObjectURL(blob), a = document.createElement("a"), f = document.createElement("iframe");
  // A browser that does not save files follows the link. It may only do so in this hidden frame, the app stays where it is.
  f.name = "key-file";
  f.hidden = true;
  document.body.append(f);
  a.href = url;
  a.download = NAME;
  a.target = f.name;
  a.click();
  setTimeout(() => (URL.revokeObjectURL(url), f.remove()), 60_000);
  return "sent";
}
