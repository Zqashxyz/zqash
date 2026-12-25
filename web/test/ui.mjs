// Moves that differ between a computer and a phone, shared by the browser tests. `page`: a function, tests open new tabs on the way.
export const ui = (page) => {
  const balance = (want, timeout = 90_000) => page().waitForFunction(([s, f]) => [...document.querySelectorAll('[data-test="balance"],[data-test="balance-2"]')].some((e) => new RegExp(s, f).test(e.textContent)), [want.source ?? `^${want.replace(/\./g, "\\.")}$`, want.flags ?? ""], { timeout });
  return {
    /** The hidden balance on Home. On a phone it is under the sheet, so we read it and do not wait for it to be visible. */
    balance,
    /** Close the card on the right and go to Home. */
    async home() {
      const p = page(), back = p.locator("#right .back").locator("visible=true");
      if (await back.count()) await back.click();
      await p.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Home", exact: true }).click();
      await p.locator('[data-test="balance"]').waitFor();
    },
    /** The form for a new wallet: from a finished operation or from Home. */
    async issue() {
      const p = page(), next = p.locator('[data-test="next-issue"]');
      await ((await next.count()) ? next : p.locator('[data-test="go-issue"]')).click();
    },
    async coin(symbol) {
      const c = page().locator('#right [data-test="coin"]');
      // One coin in the account: there is nothing to change.
      if ((await c.count()) && (await c.getAttribute("aria-label")).endsWith(symbol)) await c.click();
    },
    /** A line of the history on Home. */
    line: (name, timeout = 90_000) => page().locator("#left a.row", { hasText: name }).first().waitFor({ state: "attached", timeout }),
    history: () => page().locator('#left a.row[href*="/tx/"]').evaluateAll((l) => l.map((a) => [a.querySelector("b").textContent, new URL(a.href).pathname.split("/").at(-1)])),
  };
};
