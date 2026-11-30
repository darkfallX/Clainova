# Formal check

`scripts/formal-check.mjs` runs Solidity's SMTChecker with the z3 prover on ClainovaClaimsV4 (live) and ClainovaPocket (not deployed). It uses the BMC engine, which checks each function for every input and every starting state.

The properties below are `assert` lines that the script puts into an in-memory copy of each contract. The files themselves are never changed, and the script stops if a line it relies on has moved.

```sh
# needs z3 on PATH or in Z3 (https://github.com/Z3Prover/z3/releases)
Z3=/path/to/z3 node scripts/formal-check.mjs
```

Run on 30 November 2026 with solc-js 0.8.28 and z3 5.3.3: about 13 minutes for V4 and 2 minutes for Pocket.

## Proved

| Contract | Property | Result |
|---|---|---|
| V4 | A claim that passes its time checks is for a funded payment before its expiry. Refunds need the expiry to have passed, so a payment can't be both collected and refunded. | Proved |
| V4 | A refund tip never exceeds 0.1 fUSD or the payment, and is zero when the sender refunds. | Proved |
| V4 | No division by zero (4 checks); 16 overflow checks and 1 underflow check. | Proved |
| Pocket | No send takes the day's spending over the limit. | Proved |
| Pocket | A veto always leaves no move queued. | Proved |
| Pocket | No division by zero; overflow checks in 128 and 256 bits. | Proved |

## Not proved, and why

| Where | What the checker reports | Why it is not a bug |
|---|---|---|
| V4 `refund`, `payment.amount - tip` | Underflow is possible | The checker assumes the token's transfer of the tip can call back into the escrow and change the payment. The `nonReentrant` lock stops exactly that, but this engine doesn't model it. The Hardhat and Foundry re-entry tests show the call back is refused. The tip line just before is proved to be at most the payment. |
| V4 `_hex`, `2 + data.length * 2` | Overflow is possible | The checker looks at the helper alone, with an input of any length. The contract only ever passes it 20 or 32 bytes. |
| V4 `guardianNonce = nonce + 1` | Overflow at 2^64 | It would take 2^64 guardian signatures, and Solidity 0.8 would then refuse the call rather than wrap around. |
| Pocket `nonce++`, `recoveryNonce++` | Overflow at 2^64 | The same: 2^64 signed intents, and the call would fail rather than wrap. |

The CHC engine, which also follows sequences of calls, ran for 24 minutes on V4 and every query timed out. That is most likely because each call to a precompile or the token could be any outside code. "The escrow always holds exactly what it owes" therefore rests on the Hardhat and Foundry random-sequence tests, not on a proof.

## What it changed

The first Pocket run found that `spentToday + amount` was summed in 128 bits, so a huge amount stopped with a generic overflow instead of "Over the daily limit". The sum is now done in 256 bits. It also flagged the `nonce - 1` in the `Sent` event, which now uses the nonce read before the signature check. V4 is unchanged.
