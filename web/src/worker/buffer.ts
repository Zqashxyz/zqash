import { Buffer } from "buffer";
// Before web3.js: it needs Buffer, which the browser does not have.
(globalThis as any).Buffer = Buffer;
