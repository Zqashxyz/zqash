# @zqash/swap

ZEC from the hidden account into SOL. `order/`: a crate for the pool program. `src/`: the client. `harness/`: a test pool without a proof, not for deployment.

1. The proof opens an order. It fixes the recipient, the minimum SOL, the deadline and the refund note: none of them can be swapped.
2. The filler takes the ZEC, swaps it and pays in one transaction. If any part fails, everything is rolled back.
3. Deadline passed: anyone can return the ZEC to the hidden account.

- The user is guaranteed `min_out`. The relayer passes on a better rate (`keep`), the program does not force it to.
- An order lives for an hour at most. An expired proof is rejected, the notes are untouched.
- With a delayed issue the rate can drift away from `min_out`. It is safer to `convert` to hidden SOL beforehand and then issue as usual.
- The browser asks for the rate of the same set of amounts every time (`loadLadder`), the user's amount does not get into the request.
- Devnet has neither Jupiter nor this ZEC. The filler pays from its own SOL (`inventorySwap`), the program is the same.

`npm test`: the order in LiteSVM, run `scripts/build-program.sh swap-harness` before it. `node scripts/fork.ts 1 10`: the real Jupiter on mainnet state, nothing is sent to the network.
The full path with services on a fork: `services/scripts/fork.ts`. Checks of the ZEC mint and of quote depth: `scripts/verify-mint.mjs`, `scripts/quotes.mjs`.
