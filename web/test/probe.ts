// A page without an interface but with the real workers of the app: vite build --mode probe.
import { client, getView, setSigner } from "../src/client.ts";
Object.assign(globalThis, { z: { client, getView, setSigner } });
