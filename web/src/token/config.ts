import { network } from "../config.ts";

/** Terms and tickets. No secrets. */
export const termsConfig = {
  api: "/api",
  /** Site name in the sign-in message. Must equal ZQASH_SITE on the server. */
  site: "app.zqash.xyz",
  /** Public ticket key, the same for everyone. Built in: the server cannot slip a special one to somebody and mark their tickets. */
  ticketKey: network.ticketKey,
};
