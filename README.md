# Clainova attack log

Every hour, `.github/workflows/attack-log.yml` on `main` attacks the three public bait wallets of [/try/steal](https://clainova.onrender.com/try/steal) on QoreChain's Diana testnet. It uses each wallet's published secp256k1 private key, plus an ML-DSA-87 key of the attacker's own, in six ways. It appends Diana's answer to every attempt to `attacks.jsonl`, one line per wallet per round.

The attacks are in `server/bait.mjs` on `main`. `refused: true` means Diana refused the transaction; `false` would mean it was accepted, and the workflow then fails on purpose. `unchanged` says whether the wallet's fUSD balance was the same after the round. The first three lines were run from the builder's machine (`"runner":"local"`); every later line names its GitHub Actions run.
