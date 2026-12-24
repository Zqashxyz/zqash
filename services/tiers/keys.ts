// Ticket key. One for the tier service and the relayer, it does not touch money. The public part is built into the site.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { hex, unhex } from "../../packages/account/src/bytes.ts";
import { ticketSuite } from "../../packages/account/src/index.ts";

export interface TicketKey {
  secret: Uint8Array;
  public: Uint8Array;
}
export function loadTicketKey(path: string): TicketKey {
  const j = JSON.parse(readFileSync(path, "utf8"));
  return { secret: unhex(j.secret), public: unhex(j.public) };
}
/** Creates the key once. Replacing it would void all issued tickets, so we never write over the old one. */
export function createTicketKey(path: string): string {
  if (!existsSync(path)) {
    const k = ticketSuite(0).generateKeyPair();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const f = openSync(path, "wx", 0o600);
    writeSync(f, JSON.stringify({ secret: hex(k.secretKey), public: hex(k.publicKey) }) + "\n");
    fsyncSync(f);
    closeSync(f);
  }
  return hex(loadTicketKey(path).public);
}
