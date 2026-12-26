# Security

**No external audit has been done.** Zqash runs on mainnet with a pool limit of 50 SOL and 4 ZEC. The limit stays until an external audit. A mistake in the program could cost you the money in the pool.

## Report a problem

Use **Security, Report a vulnerability** on the GitHub page of this repository. Please do not open a public issue and do not test against other people's accounts.

Useful in a report: what an attacker gains, the steps, and a transaction or a test that shows it.

## What matters most

1. Taking money out of the pool that is not yours: a forged proof, a double spend, a wrong payout.
2. Linking a fresh wallet to the main wallet or to an account.
3. The account key leaving the browser.
4. Money that gets stuck.

## Known limits

- The upgrade key of the program belongs to the team.
- The proof has 111 proven bits against a classical computer on mainnet, 103 on devnet. Against a quantum computer we estimate about half of that.
- A malicious script or extension on the page can ask the app for anything the user can.
- The relayer sees the address of a fresh wallet when it sends the payout. It does not learn which account it belongs to.
- For Dark perps our server passes on three kinds of requests to GUM Perps: opening an account there, and moving money into it and out of it. For these it sees the address of the fresh wallet together with the IP address. It writes down neither. GUM and Jupiter see both too. While a position is open, its margin is held by GUM, not by the pool.
- Privy, the sign-in service, sees the main wallet, its signature, the names of the Solana wallets in the browser and the IP address of the person who signs in. Its window also uses Cloudflare (bot check) and Datadog (error reports), which see the IP address. It never gets the account key or a fresh wallet. The app works without it.
- The number of active wallets per tier is kept by the site, not by the program: a custom client can go around it. This does not put money at risk.
- ZEC on Solana is a bridged token. Its safety depends on the bridge.
