// Depth of ZEC to SOL quotes. node quotes.mjs
const Z = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", S = "So11111111111111111111111111111111111111112";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const d of ["", "&dexes=Raydium%20CLMM,Whirlpool,Meteora%20DLMM", "&dexes=Raydium%20CLMM,Whirlpool&onlyDirectRoutes=true"]) {
  console.log(new Date().toISOString(), d || "all routes");
  for (const zec of [0.01, 0.1, 1, 5, 10, 50, 100, 500]) {
    const r = await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${Z}&outputMint=${S}&amount=${Math.round(zec * 1e8)}&slippageBps=100${d}`);
    const q = await r.json();
    if (q.error || !q.outAmount) console.log(zec, "ZEC", r.status, q.error ?? JSON.stringify(q).slice(0, 200));
    else console.log(`${zec} ZEC = ${(q.outAmount / 1e9).toFixed(4)} SOL | per 1 ZEC ${(q.outAmount / 1e9 / zec).toFixed(4)} | impact ${(q.priceImpactPct * 100).toFixed(3)}% | $${(+q.swapUsdValue).toFixed(0)} | ${q.routePlan.map((x) => `${x.swapInfo.label} ${x.percent}%`).join(", ")}`);
    await sleep(1300);
  }
}
