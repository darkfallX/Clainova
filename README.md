# Clainova

[![Built on QoreChain](https://build.qorechain.io/badge/clainova.svg)](https://build.qorechain.io/p/clainova)

![Clainova: pay by phone](submission/cover.png)

**Send money to someone's phone number, even if they have never had a crypto wallet.** They get a text, type a code, pick a password, and the money is theirs. Clainova makes their wallet for them on the spot, and it's protected against future quantum computers.

**Try it in about two minutes, with no phone or wallet needed: [clainova.onrender.com/try](https://clainova.onrender.com/try).** Everything uses test money on QoreChain's Diana test network.

**For judges: every claim, what backs it and how to check it yourself, on one page: [clainova.onrender.com/judges](https://clainova.onrender.com/judges).**

**Watch the 2-minute demo:** [download the video (MP4, 1080p)](https://github.com/darkfallX/Clainova/releases/download/demo-video/clainova-demo.mp4).

| On QoreChain Diana | |
|---|---|
| Live escrow contract | **ClainovaClaimsV5** `0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc` since 30 November, 19:19 UTC, source [contracts/ClainovaClaimsV5.sol](contracts/ClainovaClaimsV5.sol), [deployment record](submission/diana-deployment-v5.json) |
| V4, live 29 to 30 November | **ClainovaClaimsV4** `0x014f92c539d57D36d7F3676a93354EB5670B934B`, source [contracts/ClainovaClaimsV4.sol](contracts/ClainovaClaimsV4.sol), [deployment record](submission/diana-deployment-v4.json) |
| What V5 adds | V4 plus native QOR, fBTC and fETH, streams, a salted phone commitment in every attestation, collecting into a Pocket, and two verifier keys that must both sign. Every feature worked on Diana on 30 November. QCAI stage 5: 72/100, 7 findings, none needing a change. The judge path passed on the public link on V5 the same evening. [Design](docs/v5.md) · [deployment and run record](submission/diana-deployment-v5.json) |
| Post-quantum checks in the contract | In `claim`: `pqcKeyStatus` (0x0a02) for the wallet's proven key, `pqcVerify` (0x0a01) on the wallet's own ML-DSA-87 signature, and `pqcVerify` on the verifier's attestation |
| Audit | Six QCAI reports in [docs/audit/](docs/audit/), five escrow versions and the Vault, every finding answered in [docs/AUDIT.md](docs/AUDIT.md) |
| Earlier versions, retired | v3 `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1` ([contracts/ClainovaClaimsV3.sol](contracts/ClainovaClaimsV3.sol), [record](submission/diana-deployment-v3.json)), v2 `0x5fD1e7D06Eb60AEdDe19B4bFcEA3242F293b65F6` ([contracts/ClainovaClaims.sol](contracts/ClainovaClaims.sol)), v1 `0x72fdfB887a73Ab6aBBEB1602F9d16dB29604d822` |
| Test token | fUSD `0x97143B771D34ddb9130b807b135Ae675A5a963CA` |
| Deployer and sponsor | `qor19ua0dd96enusf63r7fsqlrc7zzezrahvg6h2hy` |
| Organiser for the outside test | `qor1m5nxqeu36kud3d6gg8g3spxjrstzyhqw2xuw22` |
| Try-to-steal wallets | `qor12wv3gfdeuaw27w4gvfg6h09qqa2edrgyqksv4t`, `qor1nddwhs8gk4es7apnc0utj9gzx50awlq285j9w6`, `qor1pw4ygw4pqf66ur9lls706dejdvgur7j52026tg` |
| Re-check everything, read-only | `node scripts/reverify.mjs`: every recorded transaction on Diana, every deployed contract against a fresh build of its source, V5's accounting and keys, 14 FIPS 204 cases on `pqcVerify`, the bait wallets and the attack log. 150 of 150 on 30 November ([result](submission/reverify.json)); it also runs daily in GitHub Actions |
| Attack log | Every hour GitHub Actions attacks the three try-to-steal wallets with their published keys and appends Diana's answers to [attacks.jsonl on the `attack-log` branch](https://github.com/darkfallX/Clainova/blob/attack-log/attacks.jsonl), so the record outlasts the demo host |
| Payout proof | [clainova.onrender.com/proof/0x…](https://clainova.onrender.com/proof/0x2F3AF6B4BAccf904Ea23F2600f8f1E10b221F6Ec): every payment an account funded, read from Diana alone, and a way to prove to one auditor which number each was for |
| What we found and reported to QoreChain | [docs/qorechain-feedback.md](docs/qorechain-feedback.md) |
| Signed release | [releases/](releases/): every file of the V4 release, signed with an offline ML-DSA-87 key (fingerprint `04d04444…d362`); `node scripts/release.mjs verify releases/v4-2026-11-30.json` checks it |
| ClainovaPocket (the "Vault" in the app) | Factory `0xDA6426D73C187264376d178f3c2A61b4c11A3b6A` since 30 November ([record](submission/diana-pocket.json)): a recipient wallet with a daily limit and 48-hour phone recovery. With V5 a recipient creates theirs and collects into it in one transaction. QCAI: 75/100, 5 findings, none needing a change |
| Cryptography inventory | [docs/cbom.json](docs/cbom.json), a CycloneDX 1.6 CBOM made by QoreChain's QoreScan (`node scripts/cbom.mjs`); `tests/cbom.test.mjs` fails if a contract changes without it |

## How it works

1. **You send.** Type the person's phone number, from any country, and the amount. Texts go out from the organiser's own phone, so a text to another country costs what their SIM charges for it.
2. **They get a text** with a private link.
3. **They prove it's their phone.** A second text brings a six-digit code. They type it in, pick a password, and Clainova makes them a new wallet.
4. **The money arrives** in their own wallet. Nobody else can move it, not even us.

| 1. You send | 2. They open the link | 3. They make a wallet | 4. It's theirs |
|---|---|---|---|
| ![Typing the amount](docs/readme/1-send.png) | ![The invitation](docs/readme/2-invitation.png) | ![Picking a password](docs/readme/3-wallet.png) | ![The receipt](docs/readme/4-collected.png) |

*Screens from the practice mode, with a sample number. The live app looks the same.*

```mermaid
flowchart TD
    A["You type a phone number and an amount"] --> B["The money is locked in a contract on QoreChain.<br/>Not with Clainova, not with you."]
    B --> C["A text with a private link goes to that phone"]
    C --> D{"Do they collect it<br/>within 7 days?"}
    D -- "Yes" --> E["They type the code from a second text<br/>and pick a password"]
    E --> F["Clainova makes them a new wallet<br/>with a quantum-safe key"]
    F --> G["The money moves into their wallet"]
    D -- "No" --> H["The money can only go back to you.<br/>It can never go to anyone else."]
```

## Real people tried it

On 28 November 2026 the builder sent test payments to friends' real phone numbers. The texts went out as ordinary SMS from the builder's own phone. These numbers come straight from the chain, not from our server: [the record](submission/pilot.json) is rebuilt by [a script](scripts/pilot-report.mjs) that anyone can rerun, and `node scripts/pilot-report.mjs --check` confirms it still matches.

| | |
|---|---|
| Invitations sent | **5** (1 test fUSD each) |
| Collected | **2**, both into brand-new wallets that had never been used before |
| Not collected | **3**. The money is still locked. From 5 December only the sender can take it back. |
| Time from sending to collecting | 4 minutes 25 seconds, and 1 hour 13 minutes |
| Spent afterwards | Not yet |

| Reference | Sent | Collected |
|---|---|---|
| EBE2D4F4 | [10:45 UTC](https://explore.qore.network/tx/B28F869C86020F60E885F3831DD8AC3D7A9C7F9421C7DCD48225EDA076D06960) | [10:49 UTC](https://explore.qore.network/tx/F5C0ECD10A45D678F86E1E52EE2248F69B27E01AB8B0EFD90A671A4B39DACA61) |
| E379CEDB | [12:41 UTC](https://explore.qore.network/tx/99ABBB8237416CE3EE0249E8C4FD150E70275DF1376CC9349DA18A8A976AC006) | [13:53 UTC](https://explore.qore.network/tx/F560181050036C9787EC7FDC213396ADCEDC334AB8281A14EF8BAE5538510A6D) |
| 3209EB97 | [10:34 UTC](https://explore.qore.network/tx/32A653AFE4911F037FCEF66E514E191C877C8A113A3CE0F5079B8BEC1C40D382) | Not collected |
| 99F4264D | [10:36 UTC](https://explore.qore.network/tx/27FC2EB5CD60D87CBE810769CAF5AD826C996995523958C83CB540CE19A5ED55) | Not collected |
| D75F0071 | [10:38 UTC](https://explore.qore.network/tx/3745910F7064200BC6EF40B3BF0EC52C0BC82053B190C9AB421B98AE977B3407) | Not collected |

Switch the explorer to Testnet to open the links. No phone numbers are published. The same record is a page on the live site: [clainova.onrender.com/pilot](https://clainova.onrender.com/pilot).

**Why 3 weren't collected, honestly:** we don't know for each person. One cause we found the same day: our free host went to sleep when nobody visited for 15 minutes, and waking up wiped invitations nobody had opened yet. Since 28 November the server keeps itself awake. Even when an invitation is lost, the money isn't: it stays locked until the sender takes it back.

## Why it's safe, in plain words

- **Every crypto wallet today has one lock.** Large quantum computers are expected to be able to pick that kind of lock one day.
- **Every Clainova wallet has a second, quantum-safe lock** (ML-DSA-87). QoreChain checks it on every payment, and refuses anything without it.
- **We tried to rob our own wallets in public.** We published the old-style keys of three wallets that hold money. Every attempt to take it is refused by the chain, and you can [try it yourself](https://clainova.onrender.com/try/steal).
- **You can attack the contract itself.** On the same page, three buttons ask the live contract to pay out with a real signature that has one bit changed, with a valid signature but no post-quantum key, or with the guardian's old signature sent again. Diana refuses each one and shows why. These are read-only calls, so nothing can move.
- **And we keep trying, every hour, in public.** A GitHub Action attacks the three wallets again each hour and adds Diana's answers to a log anyone can read. The same published key is also an account on Ethereum's Sepolia test network, where it signs on its own; on QoreChain it doesn't.
- **We never hold the money.** It waits in a contract on QoreChain. A link alone isn't enough to take it, a guessed code isn't either, and unclaimed money can only go back to the sender.

```mermaid
flowchart LR
    T["Someone tries to move the money"] --> L1{"Old-style lock"}
    L1 -- "Opens" --> L2{"Quantum-safe lock"}
    L2 -- "Opens" --> OK["Money moves"]
    L1 -- "Wrong" --> NO["QoreChain refuses"]
    L2 -- "Wrong or missing" --> NO
```

**What it doesn't protect against:** whoever controls the phone number can collect. If someone takes over your SIM, or the carrier gives your old number to someone new, they could collect first. That's why payments expire and the sender can take uncollected money back. A server set up with a mobile network's SIM-swap check (the GSMA's CAMARA standard, or Twilio) sends no code to a number whose SIM changed in the last week until the organiser has checked with the recipient another way. The public demo has no such account yet, so it doesn't run there.

---

## Technical details, for judges and developers

**What QoreChain does in each payment** (since 27 November 2026):

- **No classical-only transaction anywhere.** Funding, collecting, refunding and spending are each one hybrid-signed native transaction carrying `MsgCrossVMCall`. Diana checks the wallet's ML-DSA-87 signature on every one, the escrow sees the wallet as `msg.sender`, and no EVM window is ever opened. A stolen secp256k1 key alone moves nothing: [try to steal one](https://clainova.onrender.com/try/steal), where three wallets' keys are published and Diana's refusals are shown live.
- **The recipient pays their own fees.** One tap swaps 0.01 test fUSD for about 1 test QOR in QoreChain's native fUSD/QOR pool (`MsgSwapExactIn`, pool 2, with a 3% price limit), so the wallet stops depending on the sponsor. From 0.02 test fUSD up, the collection transaction itself keeps 0.01 test fUSD as QOR, with no extra tap: the claim, the conversion and the swap succeed or fail together, and if the pool refuses the price the app collects without it. Checked on the live site on 30 November 2026: a new wallet collected 1 test fUSD on a phone-sized screen in 14.7 seconds and then held 2.60 test QOR, enough to pay for its own spend straight after.
- **The sender sees the collection the moment it happens.** The sender's page subscribes to QoreChain's own transaction stream (the CometBFT websocket, `tm.event='Tx' AND crossvm_request.target_contract='<escrow>'`) and checks the payment as soon as Diana reports a call to the escrow, with a 5-second poll behind it. Checked on 30 November 2026: the sender's page said "QoreChain just reported a transaction to the escrow" and showed the collection 0.6 seconds after the recipient's.
- **Invitations by WhatsApp, Telegram or email too.** SMS stays the default. With their tokens set, the same invitation also goes by WhatsApp to the same number (Meta's WhatsApp Cloud API) and by email to an address the organiser adds; the email carries the link only, never a code. On the invitation page the recipient can ask for the code by WhatsApp, or open Clainova's Telegram bot and share their contact: Telegram vouches that the number belongs to that account, and the bot sends the code only if it matches the invitation's number. Each channel is off until its own token is set, and the [tests](tests/channels.test.mjs) check the providers' request shapes, a forged start link, a saved contact instead of one's own, and a different number. None of the three has carried a real invitation yet.
- **The payout list only the organiser can read.** When an organiser pays someone, their browser also seals the number, amount and note to the organiser wallet's own ML-KEM-1024 key (QoreSeal). The server stores that copy but has no key to open it. Once a payment is collected or refunded, the server deletes its own readable copy of the number, and the sealed one becomes the only full record. "Open sealed details" on the ledger opens it in the organiser's browser.
- **V5: any asset, streams, a Pocket, and two keys.** ClainovaClaimsV5 takes test fUSD, fBTC, fETH or native QOR. Native QOR goes in as a bank send to the escrow and a booking call in one atomic hybrid transaction, because `MsgCrossVMCall` carries no value. A payment can stream over 7, 30 or 90 days. A recipient paid in QOR or fETH can collect it as fUSD, swapped in QoreChain's own pool in the same transaction, and anyone can collect into their own ClainovaPocket, which they create in the same transaction. Every claim needs the recipient's own ML-DSA-87 signature, naming where the money goes, and two verifier signatures, one from the Rust process and one from the Node process, over a salted commitment to the phone number. Checked on Diana on 30 November 2026 with the real server, both keys signing every claim: 0.001 fETH collected as 13.77 test fUSD in one transaction; a 0.2 QOR stream funded, collected and withdrawn; a Pocket created and collected into in one transaction, that sent 0.2 fUSD and then refused 0.2 more over its 0.3 daily limit. [Every transaction](submission/diana-deployment-v5.json) · [design](docs/v5.md)
- **Works offline after the first visit.** With no connection, the installed app opens and shows the wallet's address, its last balance with the time it was seen, and the last payment received, from the device's own record of public facts (no phone number, link or key). It says plainly that the funds are on QoreChain, not on the phone.
- **Notes the server cannot read.** After collection, the organiser and the recipient can exchange notes (a receipt, an event pass, invoice details) sealed with QoreSeal's ML-KEM-1024 to both wallets' keys on QoreChain's encryption-key registry. Each wallet registers its key inside its claim or deposit transaction.
- **In the recipient’s language, installable on any phone.** An invitation page follows the phone’s language: English, French, Swahili, Hausa or Yoruba, with a menu to switch. Checking the code, setting up the wallet, approving and the receipt are all translated; addresses, amounts and the technical checks stay as they are. Checked on the live site on 30 November 2026: a phone set to Yoruba and one set to French each collected a demo payment entirely in their language. Hausa and Yoruba are machine-assisted and still need a native speaker’s review. Clainova is also an installable web app: on a phone it can be added to the home screen and opens like an app, and with no connection it says so plainly instead of failing. Its service worker never stores API answers, invitations or keys.
- **A recovery code QoreChain enforces.** After collecting, the recipient can tap "Make my recovery code". The wallet shows a `QRC1-…` code from QoreChain's own recovery-code format, and the recipient types its last four characters to confirm. One hybrid transaction (`MsgRotatePQCKey`, signed by the old and the new key) then moves the account's ML-DSA-87 key onto the key that code gives. From then on Diana accepts the account's post-quantum signature only from that key, so a stolen backup file alone can't spend. On a new device, restoring the backup asks for the code and accepts it only if it gives the key Diana holds. Checked on the live site on 30 November 2026: the chain refused the old key, the new key spent, and a fresh browser restored the wallet with the code and collected a second payment into it.
- **Assistant keys with a daily limit QoreChain enforces.** On the organiser counter, "Assistants" creates a key for a helper, for example the person at the gate desk. One hybrid transaction from the organiser's wallet sets an account spending rule (`MsgUpdateSpendingRules`: test fUSD only, at most the daily limit, and only the escrow's `fund` and `fundMany`), links the key with an expiry (`MsgRegisterAuthenticator`, with its proof of possession) and approves the escrow for the limit times the days. The helper opens a private link, types a number and an amount, and their key signs one `MsgExecuteEVM` that our sponsor relays and pays for. The payment comes from the organiser's account, so refunds go back to the organiser. Diana refuses anything over the daily limit, and "Revoke" (`MsgRevokeAuthenticator`) stops the link at once. Checked against Diana on 30 November 2026: a 1 fUSD limit paid 0.6, refused 0.6 more ("over the daily cap of 1 test fUSD. 0.4 test fUSD is left for today"), paid 0.4, and stopped after the revoke. The helper's key is classical, because QoreChain links only secp256k1 and Ed25519 keys; the limit, the budget and the expiry are what bound it.
- **Payout proof: show an auditor which number each payment went to, and nobody else.** V5 stores only a salted commitment to each payment's phone number. At `/proof/<account>` anyone sees every payment that account funded, read from Diana alone (found from the account's own cross-VM transactions and the escrow's events), with what happened to each. The organiser signs in with QoreChain (SIWQ, below), gets the salts of their own payments, types the numbers (each is checked against its commitment as they type), and the browser signs a readable statement of id, number and salt with the account's registered ML-DSA-87 key, then seals it with ML-KEM-1024 (QoreSeal) to the auditor's key on QoreChain's encryption-key registry. The sealed proof travels after the `#` in a link, which browsers never send to a server. The auditor's browser opens it and asks Diana three things directly: does `pqcVerify` (0x0a01) accept the signature under the key `pqcKeyStatus` (0x0a02) reports for the funding account, does each number and salt hash to the stored commitment, and did that account fund the payment. Salts go to the funding account only, because a salt with its commitment would let anyone try every number. Seen working end to end on Diana on 30 November with a real organiser and auditor wallet ([web/payout-proof.js](web/payout-proof.js), [server/payout.mjs](server/payout.mjs), 10 tests in `tests/payout.test.mjs`). Why it matters: in September 2026 Nigeria's Auditor-General reported that the National Cash Transfer Office could not show that ₦33.75 billion paid electronically in 2023 reached its 3.29 million households; the office disputes the finding ([allAfrica](https://allafrica.com/stories/202610160003.html)). Payout proof lets a payer show, payment by payment, which number collected, without publishing anyone's number. It does not show that the person behind a number was eligible.
- **Sign In With QoreChain.** The organiser proves they control the funding account with QoreSign's SIWQ v1: the same sign-in text signed by the account's secp256k1 key (ADR-36) and by its ML-DSA-87 key. The server checks the second against the key QoreChain has on record (`pqcKeyStatus`), so a stolen classical key alone signs nobody in. Each nonce works once, for ten minutes; the session is an hour ([server/siwq.mjs](server/siwq.mjs)).
- **QoreChain's own grade on every receipt.** After collecting, the receipt shows QoreSign's `inspectTransaction` verdict on the funding and the collection, the classification QoreChain's explorer uses: both "PQC, ML-DSA-87 layer verified against the signer's key". Beside them, for contrast, an ordinary EVM transaction (this escrow's own deployment) is graded "Classical, secp256k1 only".
- **The second verifier key lives on its own host.** [cosigner/server.mjs](cosigner/server.mjs) holds V5's second key and speaks the same API as the Rust verifier. It doesn't sign what it is handed: it reads Diana itself (the payment is open and unexpired, its phone commitment is the one stored on chain, the wallet's ML-DSA-87 key is proven, the deadline is within 15 minutes), builds the signed bytes itself, caps its volume, and lists every attestation at `/log`. A full claim went through it on Diana on 30 November. A main host that is fully taken over can still request a correct-looking attestation for an unclaimed payment to its own wallet; the claim then also needs the link secret and that wallet's own signature, and the attempt shows in the log. Since 30 November, 22:18 UTC, the public demo uses it: a second Render service, [clainova-cosigner.onrender.com](https://clainova-cosigner.onrender.com/log), with its own copy of the key and nothing else, and `/api/health` says `separate host`. The judge path passed through it on the public link the same night, at desktop and phone width.
- **A SIM-swap check before any code.** See "What it doesn't protect against" above ([server/simswap.mjs](server/simswap.mjs), 7 tests). FBI IC3 counted $17.4 million in US SIM-swap losses in 2025 ([efani summary](https://www.efani.com/blog/sim-swap-fraud-statistics-2026)); Kenyans lost Sh491 million through SIM hijacks ([Business Daily](https://www.businessdailyafrica.com/bd/corporate/technology/how-kenyans-lost-sh491m-cryptos-via-sim-hijack-5547058)). The check would have refused codes to recently swapped SIMs; it does not help with a number the carrier recycled long ago.
- **QoreX without a command line.** QoreX refuses `MsgCrossVMCall`, which it cannot display, so a QoreX account uses QoreX's EVM lane instead: each call is an `eth_sendTransaction` that QoreX decodes and admits through a one-transaction EVM window it opens with the account's ML-DSA-87 key. It needs an Ethereum-style (coin 60) account in QoreX. Clainova's own wallets keep the cross-VM path with no window. Done with the QoreX extension 0.4.5 on 27 November: the claim used 449,528 gas inside a window QoreX limited to one transaction to the escrow. [Record](submission/qorex-collect.json)

| Five new wallets each, no QOR, 25 November 2026, Diana | Could spend the money |
|---|---|
| Paid through Clainova | **5 of 5** |
| Sent the same token directly | **0 of 5** |

The chain refused the direct ones with `account has no PQC key`, and they held no QOR to register one. They could get QOR from the faucet, which needs its own sign-in. Clainova's five needed nothing else. The fastest collected in 27 seconds. [Every transaction and answer](submission/live-check.json) · [the script](scripts/live-check.mjs)

**11 of 11 attacks were refused**, by Diana or by the server: a stolen link without the code, a guessed code, one changed bit in the signature, another registered wallet using the real signature, a wallet with no key, a second wallet for the same payment, an early refund, a second collection, and a leaked classical key trying an EVM transfer, a new window and a native transfer.

**You can ask the chain yourself.** On every collected payment, your own browser asks QoreChain's `pqcVerify` and `pqcKeyStatus` live. The real signature is accepted. The same signature with one bit changed, for another wallet, or for a wallet without a proven key is refused.

**The escrow is watched.** Every hour the server finds every payment ever funded into the live escrow from Diana itself, not from its own database, and checks that the escrow's fUSD covers every payment still open. On 30 November 2026 it found 13 payments, 6 still open owing 6 fUSD, and the escrow held exactly 6 fUSD. The result is on [/try/steal](https://clainova.onrender.com/try/steal) and at [/api/watch](https://clainova.onrender.com/api/watch) (`server/watch.mjs`).

**A real phone, by SMS.** On 26 November 2026 an invitation for 2 test fUSD, and then its six-digit code, reached a handset as ordinary SMS on a Nigerian network. They were sent from the organiser's own phone through [Traccar SMS Gateway](https://github.com/traccar/traccar-sms-gateway), at the SIM's normal rate. On that handset a new wallet verified the code, registered its ML-DSA-87 key and collected the payment on Diana: [funded](https://explore.qore.network/tx/0x78366ccd4a86b1a23fff33fac6e07f370996b5bb79d20f9a36baaabf7376f8e8) at 10:02 UTC, [collected](https://explore.qore.network/tx/0x6b720acf800df27c932cb245965ac6a52be8d10552879074cc02c86edeb84bf9) at 10:17 UTC by the new wallet, which paid its own gas (switch the explorer to Testnet). The first send failed because the server could not reach the relay; it now retries once and says so.

Closest alternative: [Pocket Drop](https://github.com/mohamedwael201193/pocket-drop), also on QoreChain. In its default Confirmed mode, someone who intercepts the link can bind it to their own key but can't claim it (they keep only the small drip that pays for key registration). The money moves only after the recipient reads four words of their key to the sender, aloud or in chat, and the sender confirms that they match. So the sender has to take part again after funding. Clainova needs no second step from the sender: the recipient collects whenever they choose, with a code sent to the phone number, and a link without that code is refused. The price is that the number is the key. Someone who takes over the SIM, or is given the number after the carrier recycles it, can collect if they get there first.

## Why it matters

| What happened | Would Clainova have helped? |
|---|---|
| 20 December 2025: someone copied a lookalike address from their history and lost [49,999,950 USDT](https://finance.yahoo.com/news/crypto-user-loses-50-million-174321722.html). | **Reduced.** The organiser pays a number and never handles an address, so there is nothing to copy. It doesn't help later, when the recipient pastes an address to send onwards. |
| July 2022 to June 2024: Carnegie Mellon counted about 270 million of these attempts, 17 million targets and at least [$83.8 million lost](https://cylab.cmu.edu/news/2026/01/07-blockchain-address-poisoning.html) on Ethereum and BNB Smart Chain. | **Reduced**, for the same first payment. |
| March 2026: Nigeria's regulator called recycled and swapped numbers a significant route for [fraud and identity theft](https://nairametrics.com/2026/03/27/ncc-to-introduce-platform-to-curb-sim-related-fraud/). | **Not helped, and exposed to it.** Someone who takes over the number before collection can collect. Payments expire and are small test amounts. |

## Check it on Diana

On 25 November 2026 a new wallet with no account record and no test QOR collected 20 test fUSD 33 seconds after approving, then spent 1. The payment had been funded 68,759 blocks before that wallet registered its key.

```sh
npm ci
node scripts/verify-run.mjs
```

The script is read-only, needs no keys and runs 76 checks against Diana.

| Step | Transaction |
|---|---|
| Funded by the organiser | `0x941dfc1aa8794f6c15fe1cbf03a0dd0fe0e5320f38cb81afc3c2b9814486553b` |
| Gas sent by the sponsor, hybrid-signed | `B6709E315792A0BE952D08ACC37BFC2B2C465966CF08FB72ACD96D88D7891A32` |
| ML-DSA-87 key registered | `245A9CA04128FB88754764BFFDA1DA8D969891AF85966212CE4EECC686FBA238` |
| One-call window, escrow only | `848F3585270034BEF1F43AD099DD75E857D75083C6FA43CFFEBFA79D13AAB9F6` |
| Collected by the recipient | `0x9b01ecbeed92c1c4e3044add83d89f18d8899ae7d7e30e6d18152a2423bddd83` |
| Recipient's own spend | `0x033c9842f0abdfd5087ae714ab5a1fd336e7c220146ce17d23839e0b50340ab3` |

Five more payments cover a page closed right after the claim was broadcast, a refund triggered by a different account, two collections through the public demo on an emulated slow phone, and one whose invitation and code went through the SMS provider's test handset. [All transactions](submission/diana-run.json)

These were **team runs**: the team operated every wallet. For use by people outside the team, see [Real people tried it](#real-people-tried-it).

### Try it without a phone

A server started with `DEMO_PAYMENTS=on` serves `/try`. It offers two ways in, and every step is a real transaction on Diana.

- **Send, then collect.** The visitor is the organiser. They create a sender wallet in the browser, the sponsor gives it 1 test fUSD and 0.4 test QOR, and that wallet registers its key, converts, opens a window and funds the escrow. Then they open the invitation and collect it with a second, separate wallet. The sender's page updates when Diana records the collection and links both transactions. This needs a sponsor.
- **Only collect.** The visitor takes a payment from a pre-funded pool. `scripts/fund-demo.mjs` fills the pool.

The code appears on the page instead of going to a phone, and the page says so. A sample number stands in for a real one, so no visitor's number is asked for or stored. Demo payments stay out of the ledger's counts. Each visitor sends one payment and holds one pool payment. An unused pool payment is released after two hours. Limits: 40 visitors a day per network address, 20 sends and 30 recipient grants a day.

**Delivery status, 29 November 2026.** The app uses ClainovaClaimsV4, deployed on Diana at `0x014f92c539d57D36d7F3676a93354EB5670B934B`. A claim now needs three independent things: the link secret (the escrow stores only its keccak256; the secret travels in the invitation link's `#fragment`, which browsers never send to a server), the recipient's own ML-DSA-87 signature over a readable QoreSign message ("Clainova: collect payment … into … before …"), checked with `pqcVerify` against the key `pqcKeyStatus` returns for the caller, and attestations from k of n verifier keys (1 of 1 today; the guardian can install up to 3). `fundMany` funds up to 50 payments in one transaction (75,045 gas per payment in a batch of 50, against 135,730 alone), and anyone may return an expired payment for a tip of 0.5%, at most 0.1 fUSD. The deployed code equals this repository's build except the token address (`node scripts/verify-deployment.mjs 0x014f92c539d57D36d7F3676a93354EB5670B934B V4`), its guardian froze and reopened claims on Diana, and the send, collect and spend path passed against it at phone and desktop width. [V4 record](submission/diana-deployment-v4.json)

**27 November 2026.** ClainovaClaimsV3, deployed on Diana at `0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1`. v3 is v2 plus an offline ML-DSA-87 guardian that can replace the verifier key or freeze claims and can never move funds. The guardian was exercised on Diana after deployment: a freeze stopped claims, and a rotation to the same key lifted it. Against v3, 5 of 5 new wallets collected and spent, and 11 of 11 attacks were refused. [v3 receipts](submission/diana-deployment-v3.json) · [v3 checks](submission/live-check-v3.json)

ClainovaClaims v2, used until 27 November, is deployed at `0x5fD1e7D06Eb60AEdDe19B4bFcEA3242F293b65F6`. It returned the expected festival fUSD address and ML-DSA-87 verifier key. v2 adds a reentrancy guard and checked token calls after QCAI audit round 1. The first deployment, `0x72fdfB887a73Ab6aBBEB1602F9d16dB29604d822`, stays on-chain unchanged and is no longer used. [v2 receipts](submission/diana-deployment-v2.json) · [v1 receipts](submission/diana-deployment.json) · [Audit and PQ design](docs/AUDIT.md) · [Security review](docs/security-review.md)

Both QCAI audit stages are complete: 65/100 with six findings on v1, then 85/100 with four on v2, none needing a contract change. A third audit on 27 November covered v3, which adds a post-quantum guardian for the verifier key and is now the deployed contract: 75/100 with four findings, none needing a change. Its HIGH finding is that anyone may submit a guardian-signed rotation, which is the design. A fourth audit on 30 November covered V4, the live contract: 75/100 with five findings, none needing a change. Its HIGH finding, re-entry through the token, is already blocked by the lock on every entry point and has three tests. A fifth audit on 30 November covered V5: 72/100, risk HIGH, with seven findings, none needing a change. Its CRITICAL finding, re-entry through `_send` and `_token`, can't happen: both are private, every external function that moves funds holds the lock, and three tests and a mutant check it. The reports and the response to each finding are in [docs/AUDIT.md](docs/AUDIT.md).

[AI usage](AI_USAGE.md)

## Run locally

Install Node.js 22.13 or later in the Node 22 series. From the project directory run:

```sh
npm ci
npm run build
npm start
```

Open [the payment counter](http://127.0.0.1:4173). Development on Windows can use `npm.cmd` in place of `npm`. The local service binds to loopback. Each organiser browser starts with 1,000 rehearsal test fUSD. Local mode can run offline after installation and build. There is no SMS charge and no on-chain transaction.

1. Enter a sample Nigerian phone number such as **801 234 5678** and choose **Continue**. Enter **20** test fUSD. Open **Payment details** to add a workshop note or change the collection period. Review the payment and issue the invitation.
2. Open **Open recipient inbox**, request the code and enter the six digits from the labelled local inbox. An invite can also be opened in another browser profile on the same machine.
3. Choose a wallet passphrase of at least ten characters. Save the encrypted JSON backup, then approve collection. Use **More wallet options** and select your backup to restore it with the same passphrase.
4. From the receipt, send 1 test fUSD to a second test wallet address. The recipient balance becomes 19. The ledger records the outgoing payment.
5. For a refund, issue another invitation with the **1 minute · rehearsal** collection period. After a minute, refresh the ledger, open the receipt and select **Refund sender**.

Rehearsal balances and receipts survive a server restart in `.data/rehearsal`. The browser's session cookie determines which organiser ledger it can open. Recipient ownership survives through the encrypted wallet backup. A browser that opens a previously collected invitation can view the receipt. Only the destination wallet can authorise its next payment.

## Validate

```sh
npm run build
npm test
npx playwright install chromium
npm run test:browser
node scripts/probe.mjs
```

The last command makes read-only calls to Diana. It checks the chain ID, festival token decimals, a valid ML-DSA-87 signature and a signature presented with different message bytes. It does not require credentials. The contract tests compile using the pinned local Solidity compiler and execute on Hardhat's in-memory EVM. The two QoreChain precompiles have explicit test doubles there. The native signing test independently verifies a real hybrid transaction locally.

**107 contract tests** cover each rule of the deployed escrow at its exact boundary: expiry and deadline to the second, every key status the registry can report, signatures of the wrong length or from another verifier, attestations for another payment, escrow or deadline, refunds, accounting across 25 random payments, tokens that return nothing, return false, take a fee or re-enter. One test runs 300 seeded random steps of funding, collecting, refunding and moving the clock across eight accounts, including duplicates, wrong callers and the exact expiry second. After every step it checks that the escrow holds exactly the payments still open, that every account's balance moved by exactly what was expected (a collection pays only the attested wallet, a refund pays only the original sender), and that no settled payment changes again. A failure prints its seed, and `INVARIANT_SEED=<seed>` replays it.

`npm run coverage` measures the deployed contract with [solidity-coverage](https://github.com/sc-forks/solidity-coverage) on 27 November 2026: **100% of lines (31 of 31) and 100% of branches (28 of 28)**, plus 21 of 21 statements and 7 of 7 functions, in `contracts/ClainovaClaims.sol`. The v3 contract with the guardian (`contracts/ClainovaClaimsV3.sol`, deployed since 27 November) is also at **100% of lines (47 of 47) and 100% of branches (40 of 40)**, plus 32 of 32 statements and 13 of 13 functions. To show the tests would catch a real bug, `node scripts/mutation-check.mjs` breaks one rule at a time and runs them: the same 6 rules in both contracts, plus 7 guardian rules in v3. All 19 broken versions fail, including one with the reentrancy guard removed and one where the guardian's signature is never checked. The script restores both sources and checks they are byte-identical.

**V4, live 29 to 30 November:** 23 more contract tests with real ML-DSA-87 signatures cover the link secret, the recipient's own signature (another key, another wallet, the wrong length), k-of-n verifiers (2 of 3 passes, 1 of 3 and a signature in the wrong slot fail), `fundMany`, refund tips, the guardian, re-entry through fund, batch, claim and payout, and 200 random steps that keep the escrow holding exactly the open payments. Coverage: **100% of lines (92 of 92) and 63 of 64 branches**; the one left is `_decimal(0)`, which no deadline or chain id can reach. `node scripts/mutation-check.mjs V4` breaks 19 rules one at a time, including the secret check, the recipient's signature, the threshold and the tip cap, and all 19 broken versions fail the tests. A test also proves the contract and the app build the signed sentence byte for byte the same.

**ClainovaPocket, the Vault (deployed 30 November, QCAI 75/100 on 1 December, every finding answered in [docs/AUDIT.md](docs/AUDIT.md#vault-findings-and-responses-clainovapocket)):** a small fUSD wallet per recipient, made as an EIP-1167 clone. Every action is an intent signed with the owner's ML-DSA-87 key, checked with `pqcVerify` against the key `pqcKeyStatus` returns, and spending stays under a daily limit. A lost phone is recovered by a fresh phone check, which moves the pocket to a new wallet after 48 hours unless the old key vetoes it. Raising the limit or changing the recovery key needs both the owner's key and that phone check, so a stolen device key alone loses at most the limit each day. 16 tests with real ML-DSA-87 signatures cover each rule. Coverage: **100% of lines (87 of 87) and of branches (60 of 60)**. `node scripts/mutation-check.mjs Pocket` breaks 17 rules one at a time, and all 17 broken versions fail the tests.

**V5 (deployed 30 November):** 30 more contract tests with real ML-DSA-87 signatures cover each asset (native QOR included), wrong or stray `msg.value`, `fundSent` booking only QOR not yet owed, streams to the second (nothing vested, part, all), the payout address bound into the recipient's own signature, the phone commitment bound into each attestation, a stream redirected by its own recipient and nobody else, refunds per asset, the guardian, re-entry through a payout contract, a sender contract and a token, and 150 random steps that keep each asset's ledger equal to what is owed. `node scripts/mutation-check.mjs V5` breaks 52 rules one at a time, and every broken version fails the tests. Foundry adds fuzz tests on the vesting arithmetic and refund split, and an invariant over native QOR and two tokens (960 calls, none reverting) that the escrow always holds at least what it owes in each.

**Foundry, with real ML-DSA-87 signatures.** `forge test` (after `npm ci`) runs fuzz and invariant tests in which Diana's `pqcVerify` is replaced by real FIPS-204 verification from QoreChain's `@qorechain/pqc`, called through `vm.ffi`. Nothing is accepted by a stub. For V4, each run makes 800 random funding, batch, claim, refund and time steps, 172 of them claims with real signatures. After every step the escrow holds exactly the open payments, and no payment closes twice. Any single changed byte in either signature is refused (64 runs), another wallet's real key can't use the signatures made for the recipient (16 runs), and refund splits are exact (256 runs). For Pocket, 400 random steps include 194 thief attempts: sending with the thief's own key, raising the limit with the owner's device key but not the phone, and moving the pocket with a recovery the thief attested. None succeeded, and no day spent more than the limit. Making the verifier accept everything makes the signature tests fail, which shows the real check is doing the work.

**Formal check.** `scripts/formal-check.mjs` runs Solidity's SMTChecker with the z3 prover on each function, for every input and starting state. For V5 it proves that a claim happens only while a payment is funded and unexpired, that a refund tip is at most 0.5% and never paid to the sender, that native funding books exactly the QOR attached and none with a token, and that `fundSent` books only what isn't owed yet. It proves that a V4 payment can't be both collected and refunded, that a refund tip never exceeds 0.1 fUSD or the payment and is zero when the sender refunds, that a Pocket send never takes the day over its limit, and that a Pocket veto always clears the queued move. It also proves there is no division by zero and no overflow in the money arithmetic. Each point it couldn't prove is explained in [docs/formal-check.md](docs/formal-check.md); none is a bug. It led to two small fixes in Pocket.

**Symbolic proofs with Halmos.** [tests/foundry/HalmosChecks.t.sol](tests/foundry/HalmosChecks.t.sol) asks [Halmos](https://github.com/a16z/halmos) to prove properties for every possible input, not a sample. It proves two: V5's `fundSent` books only QOR that is there and not yet owed, whatever was sent and asked for, and a Pocket never sends more in a day than its limit, whatever two amounts are asked for, even with every signature accepted. Two more, that a refund returns every unit and that a stream's vested amount never falls or exceeds the payment, ran out of solver time at 10 minutes each (multiplying and dividing symbolic numbers is hard for the solver); the Foundry fuzz and invariant tests check them instead. Run `halmos --contract HalmosChecks --forge-build-out artifacts/foundry` with `FOUNDRY_DYNAMIC_TEST_LINKING=false`.

**Signed releases.** [releases/](releases/) lists the SHA-256 of every file in a release commit, signed with an ML-DSA-87 key kept offline. `node scripts/release.mjs verify releases/v4-2026-11-30.json` checks it against git, and `--dir <folder>` checks a downloaded copy; changing one byte of one file makes it fail.

Browser tests launch a separate service on port 4283 with a temporary database and no external SMS. They use installed Chrome or Edge on Windows when present. Elsewhere, install Playwright Chromium or set `BROWSER_PATH`. They exercise phone, tablet and desktop widths, keyboard access, error and success states, wallet backup, follow-on payment, privacy between sessions and refund. For a deterministic refund test, the test advances only the disposable payment's expiry. The ordinary UI and the recorded demonstration use elapsed wall-clock time. To record the run as a screenshot and an MP4 in `.data/`, install FFmpeg on PATH, run `npx playwright install ffmpeg` and set `RECORD_DEMO=1` for the browser test.

## How settlement works

| Component | Responsibility |
|---|---|
| Browser | Review the slip, generate a coin-60 wallet, encrypt its recoverable mnemonic in an ethers keystore, sign locally and track progress. An existing QoreX account (Ethereum-style, coin 60) connects through QoreX's EVM provider, found by its EIP-6963 announcement, and signs each call in QoreX. |
| Node and SQLite | Authenticate the single organiser, persist a payment before funding, track delivery and claims, cap verification attempts, encrypt phone records, issue short-lived attestations and reconcile Diana state. |
| ClainovaClaims | Hold one immutable ERC-20 asset. A deposit ID commits to the sender and a random salt. A valid claim needs the registered possession-proven ML-DSA-87 destination, the verifier signature and the recipient as transaction sender. Anyone can trigger an expired refund to the deposit sender. |
| Native lane | QoreSign builds the proof of possession. Every escrow and token call is a `MsgCrossVMCall` inside one hybrid-signed transaction: an approval and its deposit together, a claim (with the ML-KEM-1024 key registration the first time), a refund or a transfer. The server relays only those calls, to this escrow and token. QoreX accounts use a scoped window that QoreX opens in its own approval, one transaction for one contract. Payments before 27 November used Clainova's window path (at most two calls, the required contracts only, 120 blocks and 250,000 uqor), and the runs listed above record it. |
| Optional sponsor | While collecting, a phone-verified recipient who holds less than 0.2 test QOR receives 0.3 from a dedicated test-only account. The transfer is native and hybrid-signed, so paying gas needs no open EVM window. The signed bytes are saved before broadcast. A retry resends those bytes and signs a replacement only once they can no longer land. One grant per wallet and per invitation, 30 a day. Demo senders have a separate allowance of 20. |

The contract binds the attestation to its purpose, chain, contract, payment ID, destination and deadline. It terminates the claim before transferring tokens. The sender authorises the exact shortfall in token allowance by approving the payment amount when needed. The verifier signs once a destination is bound and may reissue a short-lived attestation for that same destination. Reopening a private link and verifying a new code recovers from an expired browser grant.

The browser-created account avoids a second wallet installation. Its QoreSign derivation follows the address-bound, mnemonic-based coin-60 convention. Only locally generated Clainova wallets and their encrypted backups use the built-in signing path. Clainova never asks for an existing wallet's seed phrase. Restore in Clainova with the downloaded backup. Recovery in the QoreX application itself remains untested. [Key binding](https://docs.qorechain.io/build-before-qday/key-binding/) · [Hybrid signing](https://docs.qorechain.io/qoresign/spec/hybrid-signing-v1/)

## Testnet deployment handoff

The [Dockerfile](Dockerfile) builds one process. Give it one persistent volume at `/data`, the settings below and `TRUST_PROXY` for the host in use. The database and the sponsor queue expect a single instance.

The current deployment already has its address and matching verifier seed in the operator's local configuration. Preserve the seed when moving the service to a host. Steps 2 and 3 below describe setup for a fresh deployment.

1. Use a single Node process behind an HTTPS reverse proxy and attach a persistent volume. Build once with `npm ci && npm run build`. Restrict the data directory and secret configuration to the service account. Disable URL logging for private invitation paths. Back up the database and encryption key together. Do not run multiple replicas against the same sponsor account.
2. Copy `.env.example` to `.env`. Generate independent 32-byte hexadecimal values for `DATA_KEY` and `VERIFIER_SEED` with a cryptographic secret generator. Set `OPERATOR_PASSWORD` to a distinct secret of at least 16 characters. Keep the resulting file private.
3. Fund a dedicated coin-60 deployer on Diana, register its PQ key with proof of possession and open a short EVM window allowing contract creation. Set `DEPLOYER_PRIVATE_KEY`, run `npm run deploy:testnet` and record the confirmed address and deployment transaction. Remove the deployer key from the running application environment. Contract creation needs an unrestricted target list for this one deployment. [Deployment guide](https://docs.qorechain.io/getting-started/deploy-in-5-minutes/)
4. Set `MODE=testnet`, `ESCROW_ADDRESS`, `PUBLIC_ORIGIN` to the public HTTPS origin, `ORGANISER_NAME` to the name recipients will recognise in the message, and `AT_USERNAME` and `AT_API_KEY`. For a team run without SMS, set `SMS_PROVIDER=outbox`. Messages then go to a private file in the data folder, receipts say so, and `COHORT=field` is refused. Africa's Talking's `sandbox` username sends to its simulator. Real handsets need an appropriately enabled account and sender configuration for the destination. Set `AT_FROM` only when applicable. The app checks the recipient outcome before showing provider acceptance. Receipt by a handset is a separate observation. [SMS SDK](https://github.com/AfricasTalkingLtd/africastalking-node.js/)

   With no SMS budget, set `SMS_PROVIDER=android`. The organiser's own Android phone then sends each invitation and code as an ordinary SMS from its SIM, through the free, open-source [SMS Gateway for Android](https://github.com/capcom6/android-sms-gateway). Install it, turn on its cloud server, and put the username and password it shows in `SMSGATE_USERNAME` and `SMSGATE_PASSWORD`. Recipients see a message from a number they know. `node --env-file=.env scripts/sms-check.mjs +234…` sends one test message and follows it until the phone reports it delivered. If that app will not install, `SMS_PROVIDER=traccar` does the same with [Traccar SMS Gateway](https://github.com/traccar/traccar-sms-gateway) from Google Play: put the cloud token it shows in `TRACCAR_SMS_TOKEN`. It reports no delivery status, so confirm on the receiving phone.
5. `HOST` defaults to loopback and `PORT` to 4173. Set the host as needed behind the proxy. `RPC_URL` defaults to the Diana EVM endpoint for the backend. Browser EVM and native REST connections are pinned to Diana. `DATA_DIR` defaults to `.data`. The app uses a separate database and requires explicit keys in testnet mode. Set `COHORT=field` only for deliberately observed external trials. The default is `team`.
6. For gas sponsorship, set `SPONSOR_MNEMONIC` to the phrase of a dedicated coin-60 test account and fund it from the faucet. The server registers its PQ key on first use. Each recipient costs about 0.33 test QOR. `GET /api/health` reports the sponsor's balance, the message channel and the latest block. With no sponsor, the UI links to the festival faucet.
7. Start the service and sign in at the organiser counter. The wallet needs test QOR and festival fUSD. The faucet pays bank coins. When using the built-in wallet, the review dialog can convert only the ERC-20 shortfall into the organiser's own address for a disclosed native fee. An external wallet user can convert in advance. For QoreX, select an Ethereum-style (coin 60) account on Diana. QoreX signs each call on its EVM lane and opens the window for it in the same approval. With an older build, prepare a short window with the required targets using the native CLI or SDK. For example, with the release CLI use `qorechaind tx pqc open-evm-window 120 2 250000uqor --allowed-targets TOKEN,ESCROW --from YOUR_KEY --chain-id qorechain-diana` with the account's configured hybrid signer and testnet node. For collection allow just ESCROW and one transaction. The app checks the scope before submitting an external EVM write. [Festival assets](https://docs.qorechain.io/dashboard/faucet/) · [Wallet support](https://docs.qorechain.io/developer-tools/qorex-integrations/)

## Privacy, trust and operating limits

The ledger keeps a random salt and private, authenticated invitation link separate from the public deposit ID. The server encrypts phone numbers using AES-256-GCM. A keyed digest protects each six-digit OTP, which expires after five minutes and is disabled after five guesses. The verifier grants a 15-minute session after verification. Rehearsal deliberately displays the code. Testnet replies never include it. The web server sends private pages with no-store, no-referrer and noindex headers.

The verifier can authorise the wrong wallet if compromised. Telecom reassignment or SIM takeover can give someone else the current code. A forwarded link reveals the receipt and masked number. On-chain amounts, dates and wallet reuse can correlate payments. There is no permanent phone-to-wallet directory. Operators can read the organiser's payment note and decrypt numbers while a payment is open. After it closes, a payment with a sealed copy keeps no readable number on the server. Sealed notes after collection are ML-KEM-1024 ciphertext for keys the operator never holds. Protect and remove settled off-chain records under the organiser's retention policy. The privacy and terms screens describe these properties in the app.

The board counts issued payments, opened links, successful codes and completed claims. Rehearsal measures transfers from its own signed ledger. Diana outgoing transfers recorded through the application require an actual token-transfer receipt. If a recipient's browser closes before reporting a collection, the server finds the event on Diana by payment ID. A new-account observation means Diana returned an absent account record before setup. It is evidence about that address, not unique people or all prior activity. Direct wallet activity outside Clainova and abandoned steps during third-party wallet prompts are not fully indexed. Live EVM receipts include the actual payer and fee when recorded. Native setup fees are displayed before signing. The number of wallet approval screens and device-level completion times require the fresh-device trial.

## Dependencies and licence

Original application code is MIT licensed ([LICENSE](LICENSE)). The app was built from the supplied concept without a starter template. It uses these libraries and QoreChain kits:

| Package | Licence | What it does here |
|---|---|---|
| `@qorechain/pqc` (QoreChain PQC) | Apache-2.0 | ML-DSA-87 keys and signatures |
| `@qorechain/qoresign` (QoreSign) | Apache-2.0 | Key registration with proof of possession and hybrid signatures |
| `@qorechain/wallet-adapter` | Apache-2.0 | Scoped EVM window messages |
| `@qorechain/qoreseal` (QoreSeal) | Apache-2.0 | ML-KEM-1024 sealed notes and the encryption-key registration |
| `@qorechain/qorex-types` | Apache-2.0 | Finding and talking to the QoreX extension |
| `@qorechain/qorex-wallet-mock` | Apache-2.0 | QoreX stand-in for tests |
| `@qorechain/sdk` (QoreChain SDK) | Apache-2.0 | Reads and searches transactions in the evidence scripts |
| `@qorechain/qorescan` (QoreScan) | Apache-2.0 | Makes the cryptography inventory |
| `cosmjs-types` | Apache-2.0 | Encodes native QoreChain transactions |
| `ethers` | MIT | EVM calls, wallet signatures and encrypted backups |
| `libphonenumber-js` | MIT | Checks mobile numbers from every country |
| `africastalking` | MIT | SMS through Africa's Talking |
| SMS Gateway for Android, Traccar SMS Gateway | Apache-2.0 | Send texts from the organiser's own phone (apps, not packages) |
| Hardhat, solc-js, solidity-coverage, esbuild, Playwright, axe-core | MIT and others | Build, contract tests, coverage, browser tests, accessibility checks |
| Outfit font (Fontsource) | SIL Open Font License | The app's typeface ([docs/Outfit-LICENSE.txt](docs/Outfit-LICENSE.txt)) |

Node's built-in SQLite stores the app's records.
