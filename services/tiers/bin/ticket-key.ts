// Ticket key: creates it once and prints the public part.  node ticket-key.mjs <file>
import { createTicketKey } from "../keys.ts";

console.log(createTicketKey(process.argv[2]!));
