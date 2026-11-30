# Contracts

| File | Status | Address on Diana |
|---|---|---|
| [ClainovaClaimsV4.sol](ClainovaClaimsV4.sol) | **Live since 29 November.** The app uses this one. Reviewed by QCAI stage 4. | `0x014f92c539d57D36d7F3676a93354EB5670B934B` |
| [ClainovaClaimsV3.sol](ClainovaClaimsV3.sol) | Retired V3, reviewed by QCAI stage 3. | `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1` |
| [ClainovaClaims.sol](ClainovaClaims.sol) | Retired v2, kept unchanged because it is the source QCAI stages 1 and 2 reviewed. | `0x5fD1e7D06Eb60AEdDe19B4bFcEA3242F293b65F6` |

V3 is v2 plus an offline ML-DSA-87 guardian that can replace the verifier key or freeze claims, and can never move funds. V4 keeps the guardian and makes a claim need three things: the link secret (only its keccak256 is stored), the recipient's own ML-DSA-87 signature checked against its registered key, and k of n verifier attestations. It adds `fundMany` and a capped tip for whoever returns an expired payment.

Neither contract uses `ecrecover` or any classical signature check. Every signature check goes through QoreChain's precompiles:

- `pqcVerify` at `0x0a01` checks the verifier's ML-DSA-87 signature on each claim, the guardian's (V3, V4) and, in V4, the recipient's own.
- `pqcKeyStatus` at `0x0a02` makes sure the wallet being paid has a registered, possession-proven ML-DSA-87 key, and in V4 returns the key its signature is checked against.

Tests: `tests/contract/`. Audit reports and answers: [docs/AUDIT.md](../docs/AUDIT.md).
