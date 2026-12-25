// Social card: the hero of the built page, 1200x630.  node test/og.mjs <chrome>   Then build again.
import { chromium } from "../../web/node_modules/playwright-core/index.mjs";
import { serve } from "./server.mjs";
const s = await serve(), b = await chromium.launch({ executablePath: process.argv[2], args: ["--no-sandbox"] });
const p = await b.newPage({ viewport: { width: 1200, height: 630 } });
await p.goto(`http://127.0.0.1:${s.address().port}/`);
await p.waitForTimeout(3500);
await p.screenshot({ path: new URL("../static/assets/og.png", import.meta.url).pathname });
await b.close(); s.close();
