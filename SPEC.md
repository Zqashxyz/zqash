# Zqash: core specification, version 1

The contract between the program, the prover, the account, the relayer and the indexer. It changes only together with the code in `crates/` and `program/`.
All numbers are little-endian. Addresses are 32 bytes.

## 1. Field and hash

- The KoalaBear field, `p = 2^31 - 2^24 + 1 = 2130706433`.
- `Digest`: 8 field elements. On the wire 32 bytes: 8 u32 words in canonical form (each `< p`). Non-canonical bytes are rejected.
- `C(L, R)`: Poseidon2 compression of width 16 (Plonky3 constants): `out[i] = P(L || R)[i] + L[i]`, `i < 8`.
- SHA-256: the proof context, Merkle trees and the STARK transcript.

Constants of the right half (u32 numbers, the other elements are 0):

| Name | Value |
|---|---|
| `DOM_NF` | `[0x5a510001, index, 0, 0, 0, 0, 0, 0]` |
| `DOM_OWNER` | `[0x5a510002, 0, 0, 0, 0, 0, 0, 0]` |
| `DOM_NOTE` | element 5 of `VAL` equals `0x5a510003` |

## 2. Note

| Field | Type | Meaning |
|---|---|---|
| `sk` | 8 elements | spending secret |
| `rho` | 8 elements | note randomness |
| `asset` | u8 | 1 = SOL, 2 and up: tokens from the pool list |
| `amount` | u64 | lamports or the smallest units of the token |

```
owner   = C(sk, DOM_OWNER)
partial = C(owner, rho)
VAL     = [asset, a0, a1, a2, a3, 0x5a510003, 0, 0]     a_i: 16-bit limbs of amount, a0 is the lowest
cm      = C(partial, VAL)
nf      = C(sk, [0x5a510001, index, 0, 0, 0, 0, 0, 0])  index: leaf index in the tree
```

- On a deposit and a refund the program itself computes `cm` from `partial`, the asset and the amount. So the amount in a note always equals the money that arrived.
- `nf` depends on the leaf index. The index uniquely determines `cm` (the tree only grows), so `cm` is not needed in the hash. Two devices with the same note number get different `nf`: nothing is burned.
- `sk` and `rho` are derived from the account key by the note number (`packages/account`). `sk` must not repeat between pools and networks: otherwise the `nf` match and the operations become linked.
- You can give `owner` to someone else: the sender chooses `rho`, and only the holder of `sk` can spend.

## 3. Tree

- Binary, depth 24, a node is `C(left, right)`, an empty leaf is `[0; 8]`.
- Every operation adds exactly TWO leaves starting from an even index. Where there is only one note, the second leaf is empty.
- Roots: a journal. `root_seq` = 0 for an empty tree and grows by 1 with every operation. It lies in cell `root_seq % capacity`, `capacity` = 512 (set by the account size).
- A proof refers to a root by `root_seq`. A root is valid while `root_seq > last - capacity`.
- Deposits stop at 3/4 of the tree. The rest is only for spends and refunds.

## 4. Proof

One circuit for all operations: 2 inputs, 2 outputs, one asset. A STARK (Plonky3 0.8.0, hiding FRI), hashes only.

The circuit checks:
1. for every input: `owner`, `partial`, `cm` from `sk`, `rho`, `asset`, `amount`; `nf` from the same `sk` and the leaf index;
2. an input with a non-zero amount lies in the tree with the public root. An input with amount 0 may be a dummy, this is not visible from outside;
3. every output is `C(partial, VAL)` with the same asset;
4. all amount limbs are 16-bit, `in1 + in2 = out1 + out2 + total` over the integers, not modulo p;
5. if the public asset is not 0, it equals the asset of the notes.

Public values (61 elements, the order matters):

| Positions | What |
|---|---|
| 0..8 | `nf1` |
| 8..16 | `nf2` |
| 16..24 | `root` |
| 24..32 | `cm1` |
| 32..40 | `cm2` |
| 40 | `asset`: 0 only when `total = 0` |
| 41..45 | `total = amount + fee`, 4 limbs of 16 bits |
| 45..61 | `context`: 32 bytes of SHA-256 as 16 words of 16 bits |

```
context = SHA256(
  "zqash/transact/v1" || program || pool || cluster || params u8 || action u8 || asset u8 ||
  amount u64 || fee u64 || recipient [32] || relayer [32] || ct1 [72] || ct2 [72] || ext )
```
`ext` is empty except for `action = 2`: `terms [89] || refund_ct [72] || out_ct [72]`.
`cluster`: the genesis hash of the network. `params`: the parameter set number. A new set strengthens the proof and does not change the notes.

Parameter sets (degree 5 extension, folding by 8, final polynomial 2^5, 20 bits of grinding):

| `params` | blowup | queries | proven bits | for |
|---|---|---|---|---|
| 1 | 64 | 28 | 102 | desktop |
| 2 | 32 | 34 | 103 | phone: half the memory and time |
| 3 | 64 | 33 | 111 | mainnet |

The build decides which sets the program accepts (`scripts/build-program.sh`). The pool admin cannot change this. Any other number: error 112.

| Build | Accepts | Where |
|---|---|---|
| no arguments | 1, 2 | devnet now |
| `set3` | 1, 2, 3 | testing the transition, localnet |
| `mainnet` | 3 only | mainnet, localnet |

`params` in `pool.json` sets which set the account proves with and which one the relayer takes: 2 on devnet, 3 on mainnet. With the mainnet cluster and another number `pool.json` does not load. The set number is visible on chain, so it is the same for everyone on one network. Numbers from 100: measurement builds only. The figures are in `docs/core-report.md`.

Prover for the browser: `crates/wasm/js/prover.mjs` and `zqash_prover.wasm` next to it (`prove`, `verify`, `hashPair`).

The program rejects `nf1 = nf2`. A dummy input has a new random `sk` every time.

## 5. Actions

| `action` | What | `amount` | `recipient` |
|---|---|---|---|
| 0 | internal transfer | 0 | zeros |
| 1 | exit to an address | above 0 | SOL: a wallet. Token: the recipient's token account |
| 2 | exit with a swap to SOL (order) | above 0 | zeros, the recipient is in `terms` |

- The relayer receives `fee` in the asset of the operation. With `action = 0` and `fee = 0` the asset is publicly 0, that is, hidden.
- Order (`packages/swap/order`): `terms = out_kind u8 || amount_in u64 || min_out u64 || deadline i64 || recipient [32] || refund_partial [32]`. `amount_in` equals `amount`. The output is always SOL. `refund_partial`, and `recipient` when `out_kind = 1`, is a canonical `Digest`.
- An order filled with `out_kind = 1`: the program adds the note `C(recipient, VAL(SOL, amount_out))`. Deadline passed: the note `C(refund_partial, VAL(asset, amount_in))`. No proof is needed for this.

## 6. Encrypted note, 72 bytes

XChaCha20-Poly1305, a 32-byte key derived from the account key: `nonce [24] || ct [32] || tag [16]`. AAD = `"zqash/note/v1"`. `nonce` is random.

Plaintext, 32 bytes:

| Bytes | Field |
|---|---|
| 0 | version = 1 |
| 1 | `asset` |
| 2 | `kind`: 0 change or empty, 1 deposit, 2 order refund, 3 order proceeds, 4 transfer |
| 3 | 0 |
| 4..8 | u32 at the discretion of the account (fresh wallet number) |
| 8..16 | `amount` u64 |
| 16..24 | note number u64 |
| 24..32 | zeros or account data. The change of an issue holds a ticket here: period u16, slot u16, 4 bytes of the hash of whoever received it (`packages/account/src/tickets.ts`) |

- The scanner tries the key on every ciphertext, then recomputes `cm` and compares it with the leaf. If it does not match, the note is not shown.
- The amount of order notes is not known in advance: take it from event 3 or 4.
- An output with amount 0 is encrypted too, otherwise it would be visible that there is no change.
- Ciphertexts are part of `context`: the relayer cannot swap them.

## 7. Accounts

| Account | Address | Owner |
|---|---|---|
| Pool | PDA `["pool", creator, id u16]` | program |
| Tree | an ordinary account, its address is stored in Pool | program |
| Vault | PDA `["vault", pool, asset u8]` | SOL: system program. Token: SPL Token, authority = Pool |
| Nullifier | PDA `["nf", pool, nf]`, 0 bytes | program |
| Buffer | an ordinary account | program |
| Order | PDA `["order", nf1]`, token account PDA `["order_token", order]` | program, SPL Token |

Pool, 1024 bytes:

| Offset | Field |
|---|---|
| 0 | `"ZQPOOL01"` |
| 8 | `creator` |
| 40 | `admin` |
| 72 | `pending_admin` |
| 104 | `fee_signer` |
| 136 | `treasury` |
| 168 | `cluster` |
| 200 | `tree` |
| 232 | `id` u16, `fee_bps` u16, `bump` u8, `paused` u8, `assets` u8, 0 |
| 240 | 16 reserved bytes |
| 256 | 8 entries of 96 bytes: `mint [32]`, `total` u64, `cap` u64, `min_deposit` u64, `fees` u64, `vault_bump` u8, `decimals` u8, 30 reserved bytes |

Entry `i` describes `asset = i + 1`. `total`: how much the pool owes to note owners.

Tree: `0 "ZQTREE01"`, `8 pool`, `40 next_index u64`, `48 root_seq u64`, `56 capacity u64`, `64 filled [24][32]`, `832 roots [capacity][32]`.

Buffer: `0 "ZQPROOF1"`, `8 authority`, `40 length u32`, `44` 20 reserved bytes, `64` the proof.

## 8. Instructions

The leading data byte is the number. `w` is writable, `s` signs.

| No. | Name | Accounts | Data |
|---|---|---|---|
| 0 | Initialize | pool w, tree w, sol_vault w, creator s w, system | `id u16, cluster [32], cap u64, min_deposit u64, fee_bps u16, fee_signer [32], treasury [32]` |
| 1 | AddAsset | pool w, vault w, mint, admin s w, system, token | `cap u64, min_deposit u64` |
| 2 | Configure | pool w, admin s | `paused u8, fee_bps u16, fee_signer [32], treasury [32]` |
| 3 | SetLimits | pool w, admin s | `asset u8, cap u64, min_deposit u64` |
| 4 | ProposeAdmin | pool w, admin s | `new_admin [32]` |
| 5 | AcceptAdmin | pool w, new_admin s | none |
| 6 | CollectFees | pool w, vault w, dest w, admin s, system or token | `asset u8` |
| 7 | Deposit | pool w, tree w, depositor s w, vault w, fee_signer, system or token, [source w] | `asset u8, amount u64, fee u64, partial [32], ct [72]` |
| 8 | InitBuffer | buffer w, authority s | none |
| 9 | WriteBuffer | buffer w, authority s | `offset u32, bytes` |
| 10 | CloseBuffer | buffer w, authority s w | none |
| 11 | TakeOrder | order w, filler s w, order_token w, filler_token w, rent_payer w, instructions sysvar, token | `order_bump u8` |
| 12 | SettleOrder | order w, filler s w, recipient w, rent_payer w, sol_vault w, system, pool w, tree w | `mode u8, value u64` |
| 13 | RefundOrder | order w, order_token w, vault w, rent_payer w, token, pool w, tree w | `order_bump u8` |
| 14 | Transact | see below | see below |

Transact, data: `params u8, action u8, asset u8, bump1 u8, bump2 u8, amount u64, fee u64, root_seq u64, nf1 [32], nf2 [32], cm1 [32], cm2 [32], ct1 [72], ct2 [72]` = 301 bytes. With `action = 2` also `order_bump u8, token_bump u8, terms [89], refund_ct [72], out_ct [72]`.

Transact, accounts in order:
1. always: pool w, tree w, buffer w, relayer s w, nullifier1 w, nullifier2 w, system;
2. if `amount + fee > 0`: vault w; for a token also fee_token w (the relayer's token account) and token program;
3. `action = 1`: recipient w. `action = 2`: order w, order_token w, mint.

Rules:
- Deposit: the depositor pays `amount + fee`, the note gets `amount`. `fee` is at least `amount * fee_bps / 10000`, a lower one needs the signature of `fee_signer`. Without it the system program takes this place. The depositor pays no rent: SOL can be deposited down to zero.
- `fee_bps` is at most 100 (1%).
- The pause and `cap` apply to Deposit. `cap` also applies to SettleOrder with a note: if it does not pass, the order is refunded at its deadline. Nothing stops Transact, RefundOrder and CloseBuffer, the admin has no influence on them.
- The admin cannot take the money of notes: CollectFees takes only `fees`.
- Initialize: the pool address contains `creator`, a foreign address cannot be taken. The client keeps the address of the production pool as a constant.
- The buffer rent deposit and the order rent go back to whoever paid them. The rent of two nullifiers stays forever, the relayer pays it.
- Tokens are SPL Token only (not Token-2022).

## 9. Events

A log line `Program data: <base64>`. The leading 4 bytes are `"ZQ1" || number`. Trust only the lines inside a call of our program. Everything can also be recovered from the instruction data.

| No. | Event | Fields after the header |
|---|---|---|
| 1 | Deposit | `pool, index u64, root_seq u64, root, asset u8, amount u64, fee u64, depositor, cm, ct` |
| 2 | Transact | `pool, index u64, root_seq u64, root, action u8, asset u8, amount u64, fee u64, recipient, nf1, nf2, cm1, cm2, ct1, ct2`, with `action = 2` also `terms, refund_ct, out_ct` |
| 3 | OrderSettled | `pool, nf1, out_kind u8, amount_out u64`, with `out_kind = 1` also `index u64, root_seq u64, root, cm` |
| 4 | OrderRefunded | `pool, nf1, asset u8, amount u64, index u64, root_seq u64, root, cm` |

`index`: the index of the leading leaf of the two.

## 10. Errors (Custom)

| Code | Meaning |
|---|---|
| 1..12 | proof verification: 1 length, 2 non-canonical number, 3 grinding, 4 point in the domain, 5 constraints, 6 7 8 9 Merkle, 10 11 FRI, 12 zero denominator |
| 100 | wrong account |
| 101 | the root is not in the journal |
| 102 | the note is already spent |
| 103 | fee |
| 104 | non-canonical data |
| 105 | no permission |
| 106 | the tree is full |
| 107 | deposits are paused |
| 108 | the cap is exceeded |
| 109 | the amount is below the minimum or wrong |
| 110 | wrong asset |
| 111 | already created |
| 112 | the parameter set is not supported |
| 113 | equal nullifiers |
| 114 | the accounting does not add up |
| 200..210 | order, `packages/swap/order` |

## 11. How a spend goes

1. Build the proof and verify it locally.
2. The relayer creates a buffer (`create_account` + InitBuffer), writes chunks (up to 3800 bytes in tx v1), then sends Transact.
3. Transact does everything in one transaction: checks that the `nf` are free, verifies the proof, creates the `nf`, adds 2 leaves, pays, closes the buffer. If any part fails, nothing has changed.

A new attempt with another relayer needs a new proof: the relayer is bound by it. The old one becomes useless afterwards, because the `nf` are the same.

## 12. Drops: money sent by somebody else

A deposit does not ask who owns the note, so the program has no part in this section.

- `sk_d = field("drop/sk", cluster, pool, 0)`, `cipher_d = derive("drop/cipher", 32, cluster, pool)`: one pair per account, separate from the keys of its other notes.
- Address: `"zqd1" + base58(owner_d (32) | cipher_d (32) | checksum (4))`, `owner_d = Owner(sk_d)`, `checksum = SHA-256("zqash-drop-address/1" | cluster | pool | owner_d | cipher_d)[0..4]`.
- The sender picks a random `number` (u64). `rho = HKDF-SHA256(ikm = cipher_d, salt = "zqash/drop/v1", info = "rho" | u64le(number), 64)`: 8 u64le words mod P. `partial = Compress(owner_d, rho)`.
- `ct` is the usual note (section 4) under `cipher_d`, kind 5, the same `number`.
- The account tries `cipher_d` on deposits it cannot open with its own key, takes the amount from the event and compares the commitment. Several drops share `sk_d`; the spent mark depends on the place in the tree, so they do not burn each other.
- The sender knows `owner_d`, `rho` and the place. Spending and the spent mark need `sk_d`: the sender cannot spend and cannot see when the note is spent.
