# Contracts

| File | Status | Address on Diana |
|---|---|---|
| [ClainovaClaimsV3.sol](ClainovaClaimsV3.sol) | **Live.** The app uses this one. | `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1` |
| [ClainovaClaims.sol](ClainovaClaims.sol) | Retired v2, kept unchanged because it is the source QCAI stages 1 and 2 reviewed. | `0x5fD1e7D06Eb60AEdDe19B4bFcEA3242F293b65F6` |

V3 is v2 plus an offline ML-DSA-87 guardian that can replace the verifier key or freeze claims, and can never move funds.

Neither contract uses `ecrecover` or any classical signature check. Every signature check goes through QoreChain's precompiles:

- `pqcVerify` at `0x0a01` checks the verifier's ML-DSA-87 signature on each claim (and the guardian's, in V3).
- `pqcKeyStatus` at `0x0a02` makes sure the wallet being paid has a registered, possession-proven ML-DSA-87 key.

Tests: `tests/contract/`. Audit reports and answers: [docs/AUDIT.md](../docs/AUDIT.md).
