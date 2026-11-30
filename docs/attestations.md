# Signed messages and replay

Every signature in Clainova is over a message that names its purpose, its version, the chain, the contract and a one-time value. This page lists each one and why it cannot be reused anywhere else. `tests/contract/domains.cjs` checks that no two kinds of message start the same way, and that each contract message carries its chain id and contract address.

## The messages

| Message | Signed by | Starts with | Also binds | One-time value | Where checked |
|---|---|---|---|---|---|
| V4 attestation | Verifier keys (k of n) | `keccak256("Clainova/collect/v4")` | chain id, escrow address, payment id, wallet, deadline | the payment closes when collected | `ClainovaClaimsV4.claim`, through `pqcVerify` |
| V4 recipient sentence | The wallet's own ML-DSA-87 key | `qorechain-msg-v1\|qorechain-diana\|Clainova: collect payment` | payment id, wallet, deadline, escrow address, EVM chain id | same payment | `claim`, `pqcVerify` against the key `pqcKeyStatus` returns |
| V4 rotate verifiers | Guardian key | `keccak256("Clainova/rotate-verifiers/v4")` | chain, escrow, new keys' hash, threshold | `guardianNonce` | `rotateVerifiers` |
| V4 freeze | Guardian key | `keccak256("Clainova/freeze-claims/v4")` | chain, escrow | `guardianNonce` | `freeze` |
| v3 attestation, rotate, freeze | Verifier, guardian | `Clainova/collect/v1`, `…/rotate-verifier/v3`, `…/freeze-claims/v3` | chain, escrow, … | payment state, `guardianNonce` | ClainovaClaimsV3 (retired) |
| Pocket send, limit, recovery key, cancel | Owner's ML-DSA-87 key | `ClainovaPocket/send/v1`, `/limit/v1`, `/recovery-key/v1`, `/cancel-recovery/v1` | chain, pocket address, deadline, arguments | the pocket's `nonce` | ClainovaPocket (not deployed) |
| Pocket recover | Recovery key | `ClainovaPocket/recover/v1` | chain, pocket, new owner, deadline | `recoveryNonce` | `startRecovery` |
| Pocket ERC-1271 | Owner's key | `ClainovaPocket/erc1271/v1` | chain, pocket, the hash | the caller's own scheme | `isValidSignature` |
| Key rotation | Old and new ML-DSA-87 keys | `qorechain-pqc-rotate-v1\|qorechain-diana\|1\|` | account, old key, new key | the old key stops working | QoreChain (`MsgRotatePQCKey`) |
| Assistant link proof | Assistant key (secp256k1) | `QoreChain authenticator link v1` | chain, account, key | linking twice is refused | QoreChain (`MsgRegisterAuthenticator`) |
| Assistant call | Assistant key | `sha256("qorechain-evm-auth-v2" ‖ …)` | chain, account, key, target, value, data, gas | the key's `auth_nonce` | QoreChain (`MsgExecuteEVM`) |
| Hybrid transactions | Wallet keys | QoreChain's sign-bytes v2 domain | chain, account number | account sequence | QoreChain |

## Ways a signature could be replayed, and why each fails

| Attempt | Refused because | Test |
|---|---|---|
| Use an attestation for another payment | The payment id is in the signed bytes | "refuses an attestation for another wallet or payment, by the wrong verifier, or after its deadline" |
| Use it for another wallet (front-running a claim) | The wallet is in the signed bytes and must be `msg.sender` | same |
| Use it on another escrow, another chain or another version | The escrow address and chain id are signed, and V4's tag differs from v2/v3's | "binds chain, claim, contract and deadline" (v2, v3); domains test (V4) |
| Use it after its deadline | `block.timestamp < deadline <= expiry` | same as the first row |
| Collect twice | The payment leaves the Funded state | "never refunds a collected payment", the 200-step and differential tests |
| Present the recipient's sentence as an attestation, or the reverse | Different signers and different first bytes | domains test |
| Replay a guardian freeze or rotation | `guardianNonce` must equal the signed nonce and then moves on | "uses each guardian signature once, and only the guardian's"; `/try/steal` replays the real freeze on Diana |
| Replay a Pocket intent | The pocket's nonce is signed and moves on | "sends with the owner's ML-DSA-87 signature, submitted by anyone, each signature once" |
| Replay a recovery attestation | `recoveryNonce` is signed and moves on | "refuses a recovery attested by another key, for another owner, replayed or late" |
| Use a key-rotation signature twice | After it the account's key is the new one; the old key's signature no longer matches | Diana run on 30 November (`MsgRotatePQCKey`) |
| Replay an assistant's call | QoreChain's per-key `auth_nonce` | Diana runs on 30 November (`submission/diana-assistant.json`) |
| Reuse one signature across message types (cross-protocol) | Every type has its own leading tag or text, so the same bytes can never mean two things | `tests/contract/domains.cjs` |

## What versioning means

Each tag ends in a version (`/v1`, `/v3`, `/v4`). A new contract version that changes what a message means gets a new tag, so signatures made under the old meaning are refused by the new contract even when everything else matches. V4's attestation tag changed from `/v1` to `/v4` for that reason, although its layout is the same as v3's.
