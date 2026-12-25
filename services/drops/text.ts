/** What the holder signs. The site builds the same text itself and does not sign anything the server sends. */
export const joinText = (x: { site: string; wallet: string; address: string; nonce: string; until: number }) =>
  `${x.site} wants to send your ZEC drops to a hidden balance.\n\nThis is free, moves no money and gives no access to your wallet.\n\nWallet: ${x.wallet}\nDrop address: ${x.address}\nOne-time code: ${x.nonce}\nValid until: ${new Date(x.until * 1000).toISOString()}`;
