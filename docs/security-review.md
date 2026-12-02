# Clainova security review · 24 November 2026

**Reviewer:** Claude Code (Anthropic, Claude Opus 5.5). This is an AI code review. It is not a human security review and not a substitute for the QCAI audit rounds, which are in [AUDIT.md](AUDIT.md).

**Scope:** `contracts/ClainovaClaims.sol` and the Node service (`server/*.mjs`). The review was done by reading the code and checking each finding against its code path. The browser wallet code was out of scope except where it calls the service.

## Findings

| # | Severity | Area | Finding | Status |
|---|---|---|---|---|
| 1 | Medium (tunnel deployment) | `server/start.mjs` | Rate limits key on the socket address. Behind a Cloudflare tunnel every request arrives from loopback, so all visitors share one bucket. Eight wrong organiser passwords from anyone would block the real organiser's sign-in for ten minutes. | **Fixed.** With `TRUST_PROXY=cloudflare`, a loopback request uses `CF-Connecting-IP`. The header is ignored otherwise, so it can't be spoofed on a directly exposed port. |
| 2 | Low | `ClainovaClaims` | The verifier key is fixed at deployment, and there is no pause or rotation. A compromised verifier seed can authorise any wallet for any funded, unexpired payment. | Reduced in v3, deployed 27 November at `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1`. An offline ML-DSA-87 guardian key can freeze claims and replace the verifier key, checked by `pqcVerify`. It can never move funds, and refunds still pay the sender. Exercised on Diana after deployment (freeze, then rotate). Still true: until the guardian acts, a compromised verifier seed can authorise payments, and noticing the compromise is manual. The seed stays in operator configuration only. |
| 3 | Low | `server/service.mjs` attest | The first attested wallet is bound to the invitation permanently. If the recipient loses that wallet before collecting, they can't rebind, and the funds wait for the organiser's refund at expiry. | Accepted. Binding prevents a later SIM takeover from redirecting a payment. Recovery is the encrypted backup or the refund. |
| 4 | Low | `server/native.mjs` | The native broadcast proxy needs no sign-in. Anyone can relay a key registration, a window opening or a coin conversion through the service. | Accepted. Only three message types are relayed, each is signed by its own account, and requests are size-capped and rate-limited. |
| 5 | Info | `ClainovaClaims` | Checks-effects-interactions holds in `fund`, `claim` and `refund`, because state is set before every token call. The payment ID commits to the sender, so another account can't occupy it. The claim message binds the domain, chain, contract, payment, `msg.sender` and deadline, and the deadline can't exceed expiry. | No action. |
| 6 | Info | Verification | A code has 5 attempts, and each invitation can request 5 codes an hour, so at most 25 guesses an hour against 10⁶ codes. Comparisons are constant-time over hashes. | No action. |
| 7 | Info | HTTP | The service sends a strict CSP, `no-store`, `no-referrer`, `nosniff` and `DENY` framing. Every POST must carry the exact origin and JSON. Organiser cookies are HttpOnly, SameSite=Strict and Secure on testnet. Bodies are capped at 24 kB. | No action. |

## Note, 2 December 2026: `redirect` in ClainovaClaimsV5

Found in an outside AI review and confirmed in the code. It is not fixed in the deployed contract.

| Severity | Area | Finding | Status |
|---|---|---|---|
| Low | `ClainovaClaimsV5.redirect` | After a payment is collected, `redirect(id, payTo)` changes where the rest of a streamed payment goes. It checks only that `msg.sender` is the recipient. Unlike `claim`, it does not check a fresh ML-DSA-87 signature by the recipient's key. | **Accepted, documented.** To call it, a thief needs the recipient's classical key **and** a way onto the EVM lane as that account. QoreChain refuses EVM transactions from an account with a registered key unless a window opened with its ML-DSA-87 signature is live, or the call comes as a hybrid-signed `MsgCrossVMCall`. Clainova's own wallets never open a window; QoreX opens a one-transaction window for one call. So the gap is open only while the recipient has a window live that allows the escrow, for example one opened for another app with no target limit. Lump-sum payments pay out in full at collection, so only streamed payments are affected. A fix needs a new contract and audit: `redirect` would check `pqcVerify` over a message naming the payment, the new address and a deadline, as `claim` does. |

## Update, 25 November 2026

Claude Code's notes on its own changes. This is not an independent review.

| Severity | Area | Change |
|---|---|---|
| Low | Gas sponsor | The sponsor used an EVM transfer, which needed a native-only window kept open by hand. It now sends a hybrid-signed native transfer, so its classical key alone cannot spend. |
| Low | Gas sponsor | A grant could stay blocked behind a stale nonce. A replacement is now signed once the saved bytes can no longer land. Diana's index gets ten seconds before that decision, so a slower index could pay one extra grant. |
| Low | Receipts | A closed browser left a collection without a receipt, so later spends were refused as evidence. The server now finds the event on Diana. |
| Info | `/api/health` | Public and cached for ten seconds. It shows the block, the escrow, the message channel and the sponsor's account and balance, and no phone data. |
| Info | Test outbox | `SMS_PROVIDER=outbox` stores phone numbers and codes in plain text in the data folder. Use it for team runs only and delete the file afterwards. |
| Info | Public demo | `/try` hands out pre-funded payments whose code is shown on the page. Anyone can collect one, so fund only small amounts. Each visitor holds one, and a payment bound to a wallet is never reassigned. Grants count against the sponsor's 30 a day. |
| Low | Public demo | The visitor cookie was unsigned, so invented cookies could get past the per-address limit. It is now signed, and the limit is checked before a cookie is issued. Found and fixed before the public send was added. |
| Info | Public send | A visitor can send one payment of 1 test fUSD. The server fixes the amount, the period and the missing phone number, ignores what the visitor sends for them, and never sends SMS. Visitors cannot reach the organiser's ledger, pool or delivery. A wallet or visitor is funded once, and senders have their own allowance of 20 a day, so they cannot use up the recipients' one. A visitor who takes the tokens without sending costs 1 test fUSD and 0.3 test QOR. |
| Info | Address limit | It is 40 visitors a day per address, because phones on one carrier and people in one room share an address. The daily allowances bound the cost. |
| Info | Wallet encryption | Keystore work moved to a same-origin worker, so a slow phone no longer freezes. The recovery phrase and passphrase are passed to that worker in memory. The encryption strength is unchanged. |
| Info | Proxy headers | `TRUST_PROXY` now also covers Fly.io and hosts that append to `X-Forwarded-For`, using only the entry the nearest proxy added. |
| Info | Recipient page | The organiser menu was visible to recipients because a style overrode its hidden state. Fixed. |

## Operating notes for the tunnel deployment

- The private invitation link is a bearer secret for viewing the receipt. Collection still needs the code sent to the phone. Don't log request URLs. `cloudflared` doesn't log paths at its default level.
- A quick-tunnel URL changes on every restart. Restart the service with the new `PUBLIC_ORIGIN` so the SMS links stay valid.
- Keep `.env` and `.data/` private and back them up together.

## Update, 27 November 2026: post-quantum transactions for every escrow and token call

Claude Code's notes on its own change. This is not an independent review.

| Severity | Area | Change |
|---|---|---|
| Medium (improvement) | Browser wallet | Funding, collection, refunds and spends no longer send ECDSA-only EVM transactions inside a 120-block window. Each is a `MsgCrossVMCall` inside one hybrid-signed native transaction. Diana checks the wallet's ML-DSA-87 signature on every one, and the EVM sees the wallet's own address as `msg.sender`, so the audited contract is unchanged. A wallet that only ever uses Clainova never opens an EVM window, and a stolen secp256k1 key alone cannot move its funds. An approval and its deposit are two calls in one transaction, so they succeed or fail together. Proven on Diana on 27 November: transfer, approve-and-fund, claim and refund, with the wallet's window record still empty. |
| Low | `server/native.mjs` relay | The relay now also forwards cross-VM calls, but only to this deployment's escrow and token, and only `claim`, `refund`, `fund`, `approve` (for the escrow, and only before `fund`) and `transfer`. Queued calls, attached funds, other contracts and other functions are refused before Diana. Each transaction is still signed by its own account. |
| Low | Receipts | Diana records no EVM log for a cross-VM call. A receipt is now checked from the signed payload, the `crossvm_response` event and the escrow's state, so a funding transaction can't pass as a collection and a receipt can't be moved to another payment. Unreported receipts are found through the native transaction index. |
| Info | QoreX accounts | QoreX signs its own EVM transactions and refuses window requests from dApps, so a QoreX account keeps the window path. |

## V4, deployed 29 November: a secret in the link

**The gap it closes.** In V3 the contract pays whoever the verifier's ML-DSA-87 key attests. Anyone who steals that key (the `VERIFIER_SEED` on the server) can attest their own wallet for every open payment and drain them before the guardian freezes claims.

**The change.** When funding, the organiser's browser would make a random 32-byte secret and pass `keccak256(secret)` into `fund`. The secret travels only in the `#fragment` of the invitation link, which browsers never send to a server in a request. `claim` would require the secret, check it against the stored commitment, and still require the verifier's attestation and the wallet's possession-proven key. A stolen verifier key alone would then move nothing, and neither would a link alone.

**The honest limit.** The server writes the text message, so a server that is fully taken over sees the link and its secret as well as the verifier key. The secret protects against a leaked verifier key, a leaked backup or a rogue verifier, not against a hacked server. Sending the text from the organiser's own device without the server would close that too.

**Shipped.** ClainovaClaimsV4 (`0x014f92c539d57D36d7F3676a93354EB5670B934B`) does this, and also checks the recipient's own ML-DSA-87 signature with `pqcVerify` against the key `pqcKeyStatus` returns, and takes attestations from k of n verifier keys. The server derives each link secret from its data key, so it survives restarts; that is the limit above in practice. 23 contract tests with real signatures, 100% of lines and 63 of 64 branches (the missing one is `_decimal(0)`, which no deadline or chain id reaches), and all 19 deliberately broken versions fail them. [Record](../submission/diana-deployment-v4.json)
