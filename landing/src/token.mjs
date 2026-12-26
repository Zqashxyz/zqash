// Everything about the token on the landing page. No ZQASH_CA at build time: the page does not mention the token at all.
//   ZQASH_CA=<address> ZQASH_PLANS='[{"name":"Free","minUsd":0,"wallets":1,"feeBps":20},...]' node src/build.mjs
/** ZQASH_SUPPLY=1 adds Dark Supply. The line stays invisible until the update is on in the admin panel: the numbers come from the service. */
export const SUPPLY = process.env.ZQASH_SUPPLY === '1';
export const CA = process.env.ZQASH_CA || '', SYMBOL = '$ZQASH', PLANS = JSON.parse(process.env.ZQASH_PLANS || '[]');
if (CA && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(CA)) throw new Error('ZQASH_CA is not a Solana address');
const buyUrl = `https://pump.fun/coin/${CA}`, on = s => (CA ? s : '');
const buy = (cls, text = `Buy ${SYMBOL}`) => `<a class="${cls}" data-buy href="${buyUrl}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const copyI = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linejoin="round" aria-hidden="true"><rect x="5.500" y="5.500" width="8.500" height="8.500" rx="2.200"/><path d="M10.500 3.200A1.700 1.700 0 0 0 8.900 2H3.700A1.700 1.700 0 0 0 2 3.700v5.200a1.700 1.700 0 0 0 1.200 1.600"/></svg>';
export const navBuy = on(buy('btn sm y nb')), menuBuy = on(`<li>${buy('')}</li>`), footBuy = on(`<li>${buy('')}</li>`);
export const heroToken = on(`<div class="ca"><b>${SYMBOL}</b><button type="button" class="ca-c" data-copy="${CA}" aria-label="Copy the token address ${CA}"><span class="ca-l">${CA}</span><span class="ca-s">${CA.slice(0, 6)}…${CA.slice(-6)}</span>${copyI}<em aria-live="polite"></em></button>${buy('btn sm y', 'Buy')}</div>${SUPPLY ? `<p class="sup-l" data-supply hidden><b></b> of all ${SYMBOL} is hidden. <a target="_blank" rel="noopener noreferrer">Check the vault</a></p>` : ''}`);
export const script = v => on(`<script src="js/token.js?v=${v}"></script>${SUPPLY ? `<script src="js/supply.js?v=${v}"></script>` : ''}`);
export const css = on(`
/* token */
.ca{display:flex;align-items:center;gap:10px;max-width:100%;margin-top:22px;padding:7px 7px 7px 18px;border-radius:32px;background:var(--beige);font-size:14px;line-height:20px;letter-spacing:-.09px;color:var(--k)}.ca b{font-weight:600}.ca-c{display:flex;align-items:center;gap:8px;min-width:0;height:32px;padding:0 8px;border-radius:16px;font-variant-numeric:tabular-nums}.ca-c svg{flex:none;opacity:.7}.ca-c em{font-style:normal;font-weight:500}.ca-c em:empty{display:none}.ca-s{display:none}.ca-c[data-ok] :is(.ca-l,.ca-s,svg){display:none}.js .home .ca{animation:up .937s var(--expo) 1.200s both}
${SUPPLY ? '.sup-l{margin-top:12px;padding-left:18px;font-size:14px;line-height:20px;color:var(--k)}.sup-l b{font-weight:600;font-variant-numeric:tabular-nums}.sup-l a{text-decoration:underline;text-underline-offset:3px}.sup-l[hidden]{display:none}' : ''}
@media (hover:hover){.ca-c:hover{background:var(--btn2h)}.btn.y:hover{background:#F7BD17}}@media (max-width:1071px){.nb{display:none}}@media (max-width:1240px){.ca-l{display:none}.ca-s{display:inline}}
`);
const pct = bps => bps / 100 + '%', usd = n => '$' + n.toLocaleString('en-US');
/** Items for How it works. The numbers come from the admin panel at the moment of the build. */
export const howToken = on(PLANS.length > 1 ? 'yes' : '') && [`${SYMBOL} and tiers`, `Hold ${SYMBOL} on your main wallet and the app gives you more. ${PLANS.slice(1).map(p => `${p.name}, from ${usd(p.minUsd)}: ${p.wallets} active fresh wallets and a ${pct(p.feeBps)} fee when you add funds`).join('. ')}. Without the token: ${PLANS[0]?.wallets} active wallet and ${pct(PLANS[0]?.feeBps)}. The tier follows the market price, and our server reads the token balance of your main wallet to set it. Privacy is the same on every tier. The token on Solana: <code>${CA}</code>.`];
/** Only after launch: search engines get the map of the site. */
export const files = site => (CA ? { 'robots.txt': `User-agent: *\nAllow: /\nSitemap: ${site}/sitemap.xml\n`, 'sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', '/how-it-works'].map(u => `<url><loc>${site}${u}</loc></url>`).join('\n')}\n</urlset>\n` } : {});
