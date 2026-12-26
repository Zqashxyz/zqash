// The stand of services/scripts/drops-fork.ts, opened the way people open the app: under its real address, so that Privy answers for real.
// Everything else (the site, its /api, the relayer, the node) is local. Build the stand with VITE_LOGIN=privy VITE_PRIVY_APP_ID=<id>.
// Firefox and WebKit do not let an https page ask http://127.0.0.1: there the stand is opened directly, Privy refuses that address and the wallet is connected without it.
import { origin } from "./origin.mjs";
import { signIn as press } from "./wallet.mjs";

export const LOCAL = process.env.ZQASH_TEST_SITE ?? "http://127.0.0.1:9481";
/** What the browser may ask: the stand itself, and Privy with its own frame (a Cloudflare check, CSP reports to Datadog). */
export const allowed = (host) => /^127\.0\.0\.1:/.test(host) || ["app.zqash.xyz", "auth.privy.io", "csp-report.browser-intake-datadoghq.com"].includes(host);
export async function stand(playwright, chrome, engine = "chromium") {
  if (engine !== "chromium") return { b: await playwright[engine].launch(), url: LOCAL, options: {}, privy: false };
  // Otherwise Playwright sends the requests to 127.0.0.1 through the proxy too.
  process.env.PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK = "1";
  const site = await origin("app.zqash.xyz", LOCAL);
  return { b: await playwright.chromium.launch({ executablePath: chrome, args: [...site.args, "--disable-features=LocalNetworkAccessChecks"], proxy: site.options.proxy }), url: site.url, options: site.options, privy: true };
}
/** Everything the console said, except the greeting of the Privy SDK. */
export const listen = (c, problems, name) => {
  c.on("console", (m) => m.type() !== "log" && !/^Detected injected providers/.test(m.text()) && problems.push(`${name} ${m.type()}: ${m.text()} ${m.location()?.url ?? ""}`));
  c.on("weberror", (e) => problems.push(`${name} pageerror: ${e.error().message}`));
};
/** The first button of the sign-in page, then the same wallet in the window of Privy. Without Privy there is no window. */
export async function signIn(p, privy) {
  await (privy ? press(p) : p.locator('[data-test="wallet-Phantom"]').click());
  await p.locator('[data-test="create"]').waitFor({ timeout: 60_000 });
  if (privy && !(await p.evaluate(() => !!localStorage.getItem("privy:token")))) throw new Error("signed in without Privy");
}
