# Clainova

[![Built on QoreChain](https://build.qorechain.io/badge/clainova.svg)](https://build.qorechain.io/p/clainova)

![Clainova: pay by phone](submission/cover.png)

**Pay anyone by phone, and prove where every payment went.**

Send money to a phone number, even if its owner has never had a crypto wallet. They get a text, prove the phone is theirs with a code, and collect into a wallet Clainova makes for them on the spot, protected by a post-quantum key from its first transaction. Pay one person or a whole list in one transaction. Then show an auditor exactly which number each payment went to, and what you left out, without publishing a single number. If Clainova disappears, every wallet still works without it.

Built for QoreChain's *Build Before Q-Day* festival, Post-Quantum dApp category. Everything runs on QoreChain's Diana testnet with test money.

| | |
|---|---|
| **Try it, 2 minutes, nothing to install** | [clainova.onrender.com/try](https://clainova.onrender.com/try): send a payment, then collect it as the recipient |
| **Every claim and how to check it** | [clainova.onrender.com/judges](https://clainova.onrender.com/judges) |
| **Test every feature yourself** | [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md), step by step, with what you should see |
| **Demo video, 2½ minutes** | [Watch on YouTube](https://youtu.be/5xwjEs0gIUk) · [MP4](https://github.com/darkfallX/Clainova/releases/download/demo-video/clainova-demo.mp4) |
| **Onboarding numbers, live from the chain** | [/api/stats](https://clainova.onrender.com/api/stats): payments funded, collected, median time to collect (about 30 seconds), and how many were post-quantum |
| **Works without us** | [The exit page](https://darkfallx.github.io/Clainova/exit/), hosted on GitHub Pages: open your wallet, send, and take back expired payments, straight to Diana |
| **Re-check everything from a terminal** | `node scripts/reverify.mjs`: 150 checks against Diana, read-only, no keys ([last result](submission/reverify.json)) |
| **Live contract** | ClainovaClaimsV5, `0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc` on Diana (EVM chain 9800) |

### The four requirements of the Post-Quantum dApp category

| Required | In Clainova | Check it |
|---|---|---|
| **Scoped EVM window** | QoreX accounts collect inside a window QoreX opens with the account's ML-DSA-87 key: one transaction, the escrow as the only allowed target, 100 blocks. Clainova's own wallets go a step further: they call the escrow through hybrid-signed `MsgCrossVMCall`, so no window is open at all. Clainova's wallets used scoped windows until 27 November. | [QoreX record](submission/qorex-collect.json) (V3 escrow, 27 November: `max_txs` 1, used 1, one allowed target). "EVM window (incl. scoped)" shows Verified on the [festival entry](https://build.qorechain.io/p/clainova) |
| **`pqcVerify`** | The escrow calls it three times per claim: two verifier attestations and the recipient's own signature. `pqcKeyStatus` checks the wallet's key first. | [contracts/ClainovaClaimsV5.sol](contracts/ClainovaClaimsV5.sol), and live on every receipt from your own browser |
| **Two-stage QCAI audit** | Five escrow stages (65, 85, 75, 75 and 72) and one for the Vault (75), every finding answered with a fix, a test or a reason | [docs/AUDIT.md](docs/AUDIT.md), [the reports](docs/audit/) |
| **Hardhat or Foundry tests** | 298 Hardhat tests and 19 Foundry tests, run on every push | `npm test`, [GitHub Actions](https://github.com/darkfallX/Clainova/actions/workflows/test.yml) |

---

## The problem

Paying someone in crypto today assumes they already have a wallet and can read an address back to you. Someone being paid for the first time often has neither, and when they do, the payer still types or pastes an address, which is where money goes missing. And the wallets they would get still rest on a single key type that a large quantum computer is expected to break.

| What happened | Would Clainova have helped? |
|---|---|
| 20 December 2025: someone copied a lookalike address from their history and lost [49,999,950 USDT](https://finance.yahoo.com/news/crypto-user-loses-50-million-174321722.html). | **Reduced.** The payer pays a phone number and never handles an address, so there is nothing to copy. It doesn't help later, when the recipient pastes an address to send onwards. |
| July 2022 to June 2024: Carnegie Mellon counted about 270 million address-poisoning attempts and at least [$83.8 million lost](https://cylab.cmu.edu/news/2026/01/07-blockchain-address-poisoning.html) on Ethereum and BNB Smart Chain. | **Reduced**, for the same first payment. |
| September 2026: Nigeria's Auditor-General reported that the National Cash Transfer Office could not show that ₦33.75 billion paid electronically in 2023 reached its 3.29 million households; the office disputes it ([allAfrica](https://allafrica.com/stories/202610160003.html)). | **Reduced.** A list paid through Clainova is fixed on chain by a signed fingerprint, and [payout proof](#what-is-new-here) lets the payer show an auditor which number each payment was for, which were collected, and which the proof leaves out, without publishing numbers. It cannot show that the person behind a number was eligible. |
| March 2026: Nigeria's regulator called recycled and swapped numbers a significant route for [fraud and identity theft](https://nairametrics.com/2026/03/27/ncc-to-introduce-platform-to-curb-sim-related-fraud/). FBI IC3 counted $17.4 million in US SIM-swap losses in 2025 ([summary](https://www.efani.com/blog/sim-swap-fraud-statistics-2026)). | **Exposed to it, partly mitigated.** Whoever holds the SIM gets the code. A server with a mobile network's SIM-swap check refuses codes to a SIM changed in the last week; payments also expire and can only go back to the sender. |

## How one payment works

1. **The organiser pays a phone number.** The money goes into an escrow contract on QoreChain, not to Clainova.
2. **The recipient gets a text** with a private link, then a second text with a six-digit code.
3. **They prove the phone is theirs and pick a password.** Their browser makes a wallet with an ML-DSA-87 post-quantum key and registers it on QoreChain.
4. **They collect.** The contract checks everything below, on chain, and pays the wallet. From then on, every transaction from that wallet must carry its post-quantum signature.

| 1. You send | 2. They open the link | 3. They make a wallet | 4. It's theirs |
|---|---|---|---|
| ![Typing the amount](docs/readme/1-send.png) | ![The invitation](docs/readme/2-invitation.png) | ![Picking a password](docs/readme/3-wallet.png) | ![The receipt](docs/readme/4-collected.png) |

```mermaid
sequenceDiagram
    participant O as Organiser's browser
    participant R as Recipient's browser
    participant S as Clainova server
    participant C as Second verifier (own host)
    participant Q as QoreChain Diana
    O->>Q: fund(payment, salted phone commitment), ML-DSA-87 hybrid-signed
    S-->>R: SMS: private link, then a 6-digit code
    R->>Q: register the wallet's ML-DSA-87 key (proof of possession)
    R->>S: the code
    S->>Q: read the payment
    S->>R: attestation, ML-DSA-87 key 1
    C->>Q: read the payment, its commitment and the wallet's key
    C->>R: attestation, ML-DSA-87 key 2
    R->>Q: claim: link secret + both attestations + the wallet's own ML-DSA-87 signature
    Q->>Q: pqcKeyStatus (0x0a02), pqcVerify (0x0a01) three times
    Q-->>R: paid, in a hybrid-signed transaction with no EVM window
```

To collect, a claim must pass **four independent checks**, all inside the contract:

| The claim needs | Checked by | So that |
|---|---|---|
| The link secret from the invitation | its keccak256, stored at funding | a code without the link is useless |
| Two verifier attestations, over the payment, the wallet and the salted phone commitment | `pqcVerify` (0x0a01), 2 of 2 keys, on two separate hosts | one compromised process can't release a payment |
| The recipient's own ML-DSA-87 signature, naming where the money goes | `pqcVerify` against the key `pqcKeyStatus` (0x0a02) reports | nobody can redirect the payout |
| A registered, possession-proven ML-DSA-87 key on the wallet | `pqcKeyStatus` | the wallet is post-quantum before it holds anything |

Unclaimed money can only go back to the sender after expiry.

## What QoreChain does in every payment

| QoreChain feature | What Clainova uses it for | Where |
|---|---|---|
| Hybrid ML-DSA-87 transactions with `MsgCrossVMCall` | Funding, collecting, refunding and spending are each one native transaction signed with both keys, calling the escrow with the wallet as `msg.sender`. No EVM window is open during these calls. QoreX accounts use a scoped one-transaction window instead (see the requirements above). | [web/native.js](web/native.js), [server/native.mjs](server/native.mjs) |
| `pqcVerify` precompile (0x0a01) | The escrow checks both verifier attestations and the recipient's own signature. The Vault checks its owner's signatures. Your browser asks it again on every receipt. | [contracts/ClainovaClaimsV5.sol](contracts/ClainovaClaimsV5.sol), [web/proof.js](web/proof.js) |
| `pqcKeyStatus` precompile (0x0a02) | Only a wallet with an active, possession-proven key can collect. Sign-in and payout proof check keys against it. | same, [server/siwq.mjs](server/siwq.mjs) |
| Key registration with proof of possession (`MsgRegisterPQCKeyV2`) | Every new wallet registers its key before it holds money. | [web/wallet.js](web/wallet.js) |
| QoreSeal and the encryption-key registry (ML-KEM-1024, `MsgRegisterKEMKey`) | Notes between organiser and recipient, the organiser's own payout list, and payout proofs for auditors are sealed so the server can't read them. | [web/wallet.js](web/wallet.js), [web/payout-proof.js](web/payout-proof.js) |
| AMM pools (`MsgSwapExactIn`) and ERC-20/bank conversion | The recipient keeps 0.01 fUSD as QOR to pay their own fees; QOR or fETH can be collected as fUSD in the same transaction. | [web/native.js](web/native.js) |
| Account spending rules and authenticators | An organiser's helper gets a key that QoreChain itself limits to a daily amount. | [web/assistant.js](web/assistant.js) |
| `MsgRotatePQCKey` and `QRC1` recovery codes | A recipient moves their key onto a recovery code, so a stolen backup file alone can't spend. | [web/native.js](web/native.js) |
| QoreSign: SIWQ sign-in and `inspectTransaction` | The organiser signs in with both keys; every receipt shows QoreChain's own grade of its transactions ("PQC" against "Classical"). | [server/siwq.mjs](server/siwq.mjs), [web/proof.js](web/proof.js) |
| CometBFT transaction stream | The organiser's page updates the moment Diana records the collection. | [web/app.js](web/app.js) |
| QoreX | QoreX users collect through its EVM lane, in a one-transaction window QoreX opens. | [web/wallet.js](web/wallet.js), [record](submission/qorex-collect.json) |
| QCAI auditor and QoreScan | Six audits, every finding answered; a CycloneDX cryptography inventory that the tests keep in step with the contracts. | [docs/AUDIT.md](docs/AUDIT.md), [docs/cbom.json](docs/cbom.json) |

## Why the money is safe

**1. A leaked classical key moves nothing.** Every Clainova wallet has two locks, and QoreChain refuses any transaction without the post-quantum one. We publish the ordinary private keys of three funded wallets on [/try/steal](https://clainova.onrender.com/try/steal). Anyone can attack them, and GitHub Actions does so in six ways each time it runs, adding Diana's answers to a [public log on its own branch](https://github.com/darkfallX/Clainova/blob/attack-log/attacks.jsonl). None has been accepted. The same key is also an account on Ethereum's Sepolia testnet, where on 30 November it [signed a transaction on its own](https://sepolia.etherscan.io/tx/0xd9c7502935ad250130926bb0120b18c6994d4fe6a6cbd0441565478cdddeb7f3); on QoreChain, in the same run, all 18 attacks were refused.

**2. The contract can be attacked directly, live.** Four buttons on the same page ask the escrow to pay with something forged: a real attestation with one bit changed, an account with no post-quantum key, the guardian's old signature sent again, and everything valid except the link secret. Diana refuses each one and shows why.

**3. No single machine can release a payment.** The two verifier keys sign on two hosts. The second, [cosigner/server.mjs](cosigner/server.mjs), reads Diana itself before signing (the payment is open, its phone commitment is the stored one, the wallet's key is proven), builds the signed bytes itself, and lists every attestation at [its public log](https://clainova-cosigner.onrender.com/log). An offline ML-DSA-87 guardian can freeze claims or replace either key, and can never move funds.

**4. A stolen phone loses little.** A recipient can collect into their **Vault** (ClainovaPocket), a wallet with a daily limit that only their ML-DSA-87 key can spend from. Raising the limit needs a fresh phone check too; a lost phone is recovered after 48 hours unless the owner's key vetoes it.

**5. The escrow is watched.** Every hour the server finds every payment from the chain itself and checks the escrow holds what it owes in all four assets ([/api/watch](https://clainova.onrender.com/api/watch)).

**What it does not protect against:** whoever controls the phone number before collection can collect. The SIM-swap check ([server/simswap.mjs](server/simswap.mjs)) refuses codes to a recently swapped SIM, but needs a mobile network's API account, which the public demo doesn't have; it doesn't help with a number recycled long ago. Both verifier hosts are on one provider, Render.

## What is new here

**1. Paying a person, not an address.** The payer needs only a phone number, and acts exactly once. After funding there is no address to check, no confirmation to give, and no waiting for the recipient to get set up: they collect whenever they choose, with a code sent to that number, into a wallet that is post-quantum from its first transaction. The phone number is also the weak point, and we say so above.

**2. Two verifier keys, one of them reading the chain before it signs.** Not two signatures from one server, but a second service that refuses requests Diana doesn't support.

**3. Payouts as money, not just tokens.** One escrow pays test fUSD, fBTC, fETH or native QOR, as a lump sum or streamed over 7, 30 or 90 days. QOR or fETH can arrive as fUSD, swapped in QoreChain's own pool inside the claim. Native QOR is funded without an EVM window: a bank send and a booking call in one atomic hybrid transaction, because `MsgCrossVMCall` carries no value.

**4. Proving a payout without publishing anyone's number.** Each payment stores only a salted commitment to its phone number. At [/proof/&lt;account&gt;](https://clainova.onrender.com/proof/0x2F3AF6B4BAccf904Ea23F2600f8f1E10b221F6Ec) anyone sees what an account paid, read from Diana alone. The account can sign in with QoreChain (both keys), sign the numbers with its ML-DSA-87 key and seal them with ML-KEM-1024 to one auditor's registered key. The proof travels after the `#` in a link, which browsers never send to a server. The auditor's browser checks the signature with `pqcVerify`, each commitment, and who funded each payment, on Diana.

**5. Paying a list, fixed on chain.** An organiser pastes a list and funds everyone in one hybrid-signed transaction. That transaction's memo carries a fingerprint of the whole list: every amount, expiry and salted phone commitment. The memo is inside the bytes QoreChain checks the ML-DSA-87 signature over, so the list and the money are one signed record, and anyone can recompute the fingerprint from the transaction itself. The payout-proof page marks each list "fixed on chain", and an auditor sees "this proof covers 8 of 10 payments", with the two it leaves out named. An organiser can choose what to reveal, but not hide that they chose.

**6. It keeps working if we don't.** Keys live in the user's browser, every record is rebuilt from Diana, and unclaimed money can only return to its sender. The [exit page](https://darkfallx.github.io/Clainova/exit/) runs on GitHub Pages, not on our host. It opens a wallet from its backup file (and recovery code), shows its balances and payments, sends, and refunds expired payments, all straight to Diana with the wallet's own QOR for fees.

## Proof you can check

| Claim | Evidence | Check it |
|---|---|---|
| It works end to end, in public | The judge path passed on the public link on 30 November at desktop and phone width: send 11 to 17 s, collect 11 to 14 s, spend confirmed, every live check right, 0 accessibility faults | [/try](https://clainova.onrender.com/try) |
| It works for people who had nothing | 25 November: 5 new wallets paid through Clainova all spent the money; 5 paid the same token directly could not (`account has no PQC key`). 11 of 11 attacks refused | [submission/live-check.json](submission/live-check.json), `scripts/live-check.mjs` |
| A paid list is fixed on chain | 1 December: 6 people paid in one transaction ([87ABA1D6…](https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/87ABA1D615CA9CEFF4BB2476A526909A5E6CF33ABC9B4AF3CDA8792BD0CD02AC)), memo `clainova-list:v1:0xcde5…d950`; the live server recomputed the fingerprint from the transaction's deposits and it matches | [/proof page](https://clainova.onrender.com/proof/0x22f811155496ea77a76af8c4fd2d67d46eaf7fb7) |
| A wallet works without Clainova | 1 December: the exit page, served apart from Clainova, opened a wallet from its backup and sent 0.05 test fUSD in a hybrid-signed transaction straight to Diana ([A2392A84…](https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/A2392A8475768756805A66482399A3B666507A6905642B6B69C719CA364C9511)) | [exit page](https://darkfallx.github.io/Clainova/exit/) |
| Every recorded transaction is real | 103 transactions re-read on Diana; 53 of the 61 native ones are ML-DSA-87 hybrid-signed (the rest register keys, which is classical by design) | `node scripts/reverify.mjs` |
| The deployed code is this code | Every deployed contract equals a fresh build of its source in this repository | `node scripts/reverify.mjs` |
| `pqcVerify` behaves as FIPS 204 says | 14 valid and broken ML-DSA-87 cases answered as the reference library answers them | `node scripts/reverify.mjs` |
| The contracts are tested hard | 298 Hardhat tests with real ML-DSA-87 signatures; 107 deliberately broken contracts all fail them; Foundry fuzz and invariant tests; SMTChecker and Halmos proofs | [docs/TECHNICAL.md](docs/TECHNICAL.md#validate) |
| Audited | QCAI: 65, 85, 75, 75 and 72 out of 100 for the escrow, v1 to V5, and 75 for the Vault; every finding answered, none needing a change after v2 | [docs/AUDIT.md](docs/AUDIT.md), public reports for [V4](https://dashboard.qorechain.io/audits/QCAIA-1796001308825-0CB2B785) and [V5](https://dashboard.qorechain.io/audits/QCAIA-1796065205238-1D4DC1BA) |
| Signed, inventoried releases | Every file of the V4 release signed with an offline ML-DSA-87 key; a QoreScan cryptography inventory | [releases/](releases/), [docs/cbom.json](docs/cbom.json) |

### Real people used it

On 28 November 2026 the builder sent test payments to friends' real phone numbers, as ordinary SMS from the builder's own phone. These numbers come from the chain, not from our server: [the record](submission/pilot.json) is rebuilt by [a script](scripts/pilot-report.mjs) anyone can rerun (`--check`).

| Invitations sent | Collected | Time to collect | Not collected |
|---|---|---|---|
| 5 (1 test fUSD each) | 2, both into brand-new wallets | 4 min 25 s, and 1 h 13 min | 3, still locked; only the sender can take them back |

On 1 December, six more invitations went by real SMS to six Nigerian numbers from the public demo. Whether each was collected is counted live, from the chain, at [/api/stats](https://clainova.onrender.com/api/stats).

Why three weren't collected, honestly: we don't know for each person. One cause we found the same day: our free host slept when nobody visited, and waking wiped invitations nobody had opened. The server has kept itself awake since. A lost invitation never loses money: it stays locked until the sender takes it back. Earlier, on 26 November, an invitation and its code reached a handset on a Nigerian network as ordinary SMS, and a new wallet on that phone collected 2 test fUSD and paid its own gas.

## On Diana

| | |
|---|---|
| Escrow, live | **ClainovaClaimsV5** `0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc`, since 30 November ([record](submission/diana-deployment-v5.json), [design](docs/v5.md)) |
| Vault factory | **ClainovaPocketFactory** `0xDA6426D73C187264376d178f3c2A61b4c11A3b6A` ([record](submission/diana-pocket.json)) |
| Earlier escrows | V4 `0x014f92c539d57D36d7F3676a93354EB5670B934B`, v3 `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1`, v2 `0x5fD1e7D06Eb60AEdDe19B4bFcEA3242F293b65F6`, v1 `0x72fdfB887a73Ab6aBBEB1602F9d16dB29604d822` |
| Test tokens | fUSD `0x97143B771D34ddb9130b807b135Ae675A5a963CA`, fBTC `0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A`, fETH `0x02292293c13880a26242690eb70a0e42B8E91c28` |
| Our accounts | Deployer and sponsor `qor19ua0dd96enusf63r7fsqlrc7zzezrahvg6h2hy`; outside-test organiser `qor1m5nxqeu36kud3d6gg8g3spxjrstzyhqw2xuw22`; try-to-steal wallets `qor12wv3gfdeuaw27w4gvfg6h09qqa2edrgyqksv4t`, `qor1nddwhs8gk4es7apnc0utj9gzx50awlq285j9w6`, `qor1pw4ygw4pqf66ur9lls706dejdvgur7j52026tg` |

## What the public demo leaves out

- **Other assets and streams.** The demo organiser only holds faucet fUSD, so the public demo pays fUSD all at once. fETH collected as fUSD, a native QOR stream and a Vault payout ran on Diana with the real server on 30 November ([every transaction](submission/diana-deployment-v5.json)).
- **Messages other than SMS.** In the demo you can keep a sample number and see the code on the page, or type your own number and get the real invitation and code by text from the organiser's phone (one per browser, 20 a day). WhatsApp, Telegram and email delivery are built and tested against the providers' request shapes, but need their tokens and have not carried a real invitation.
- **The SIM-swap check** needs a mobile network's API account.
- **Hausa and Yoruba** translations are machine-assisted and still need a native speaker.

## Run it, test it, read more

```sh
npm ci && npm run build && npm start     # practice mode at http://127.0.0.1:4173, no chain, no SMS
npm test                                  # unit and contract tests
node scripts/reverify.mjs                 # every claim against Diana, read-only
```

| Read | For |
|---|---|
| [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) | Testing every feature on the live site |
| [docs/TECHNICAL.md](docs/TECHNICAL.md) | Every technical detail, older runs, validation, settlement, deployment, privacy |
| [docs/AUDIT.md](docs/AUDIT.md) | The six QCAI audits and the answer to each finding |
| [docs/v5.md](docs/v5.md) | The V5 escrow's design |
| [docs/security-review.md](docs/security-review.md) | Threats and what stops them |
| [docs/qorechain-feedback.md](docs/qorechain-feedback.md) | Eleven faults we found in QoreChain while building, with suggested fixes |
| [AI_USAGE.md](AI_USAGE.md) | How AI was used, and what the builder decided |

Original code is MIT licensed ([LICENSE](LICENSE)). QoreChain's kits (`@qorechain/pqc`, `qoresign`, `qoreseal`, `sdk`, `qorescan`, `wallet-adapter`, `qorex-types`) are Apache-2.0; the full dependency list is in [docs/TECHNICAL.md](docs/TECHNICAL.md#dependencies-and-licence).
