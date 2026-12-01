# Test everything, step by step

Everything runs on QoreChain's Diana testnet with test money. You need a laptop with Chrome or Edge; a phone helps for step 2 but isn't required. Each step says what you should see, so you know it worked. About 25 minutes for all of it, 3 minutes for the core.

Site: **https://clainova.onrender.com**

---

## 1. The core: pay a phone number, collect it, spend it (3 minutes)

1. Open **/try** and choose **Send, then collect**. You are the organiser.
2. **Set up the sender wallet:** pick a password (10+ characters). The page makes a wallet with a post-quantum (ML-DSA-87) key.
   - *You should see:* progress lines such as "Registering your post-quantum key" and "Converting faucet fUSD for this payment".
3. **The recipient's number:** keep the sample number and the code will show on the page, or type **your own mobile number** to get the real invitation and code by text, sent from the organiser's phone (one texted payment per browser, 20 a day in all). Then **Continue**, **Review payment** and **Send**.
   - *You should see:* "Payment issued" with a timeline: Escrow funded → Invitation ready (or "Invitation sent" if you typed your number) → Waiting for collection. With your own number, the invitation text arrives on your phone within a minute.
4. Click **Open the invitation** (it opens a new tab). You are now the recipient.
5. **Create my wallet** with a second password. Then **Get verification code**: with the sample number the 6-digit code shows on the page; with your own number it arrives by text. Type it.
6. Leave the options as they are and **Approve and collect**.
   - *You should see:* "Collected" in about 10–20 seconds, then a receipt.
   - *Meanwhile, in the first tab:* the organiser page updates by itself ("sender page updated"), because it listens to QoreChain's own transaction stream.
7. **Read "Asked QoreChain just now"** on the receipt. Your browser asks the chain directly. You should see:

   | Row | Should say |
   |---|---|
   | QoreSign’s grade of the collection | PQC: ML-DSA-87 layer verified against the signer’s key |
   | QoreSign’s grade of the funding | PQC: ML-DSA-87 layer verified against the signer’s key |
   | For contrast: an ordinary EVM transaction | Classical: secp256k1 only |
   | Checked again in your browser (Rust, WebAssembly) | Both signatures valid |
   | The recipient’s own signature / one bit changed | Accepted / Refused |
   | The link secret | Matches the commitment |
   | The second verifier’s signature (another host) | Accepted |
   | The signature that released this payment / one bit changed / another wallet | Accepted / Refused / Refused |
   | This wallet’s ML-DSA-87 key / a wallet without one | Registered and proven / Refused |
   | This wallet’s EVM window | Never opened |

8. **Spend it:** on the receipt, send 0.5 to any 0x address and confirm.
   - *You should see:* "Transfer confirmed" and a note that the wallet holds test QOR to pay its own fees.
9. Optional: **Swap 0.01 fUSD for fees** if the page offers it. It swaps in QoreChain's own fUSD/QOR pool, so the wallet pays its own fees from then on.

**What this proves:** a person with no wallet collected by phone code, every transaction was hybrid-signed with ML-DSA-87, the contract itself checked two verifier keys and the recipient's own key on chain, and no EVM window was ever opened.

## 2. Collect only, and the recipient's extras (5 minutes)

1. On **/try**, choose **Only collect**: a payment is already waiting in the escrow. Collect it as in step 1.5–1.6, ideally on your phone.
2. Before approving, tick **Keep it in my Vault, with at most 5 test fUSD a day**.
   - *You should see:* "Creating your Vault and collecting into it, in one post-quantum transaction", then a **Your Vault** card with the daily limit and **Send from Vault**. A stolen phone can then lose at most the daily limit.
3. On the invitation page, open the **language menu**: English, French, Swahili, Hausa, Yoruba.
4. On the receipt, **Make my recovery code**: you get a `QRC1-…` code from QoreChain's own recovery format. Type its last four characters to confirm.
5. **Sealed notes** (on a collected payment, both sides): write a note; it is sealed with ML-KEM-1024 to both wallets' keys on QoreChain's registry. The server only stores ciphertext.
6. Phone: **Install app**, then turn on airplane mode and reopen it. *You should see:* the wallet's address, its last balance and when it was seen.

## 3. Try to steal a wallet (3 minutes)

Open **/try/steal**.

1. Three wallets hold test money, and their ordinary (secp256k1) private keys are printed on the page. **Copy a key** and import it into MetaMask if you like: MetaMask accepts it, but QoreChain refuses every transaction it signs.
2. **Run the six attacks now.** *You should see:* six "Refused" lines, each with Diana's own reason (for example "must include the hybrid signature extension").
3. **Public log:** the running total of every hourly round since 30 November, all refused, with a link to every round on GitHub.
4. **The same key, two chains:** wallet 1's key also exists on Ethereum's Sepolia testnet. There it signed a transaction on its own (with a link to Etherscan); on QoreChain the same key was refused.
5. **Attack the contract's own checks:** four buttons. Each asks the live contract to pay out with something forged:
   - one flipped bit in a real verifier signature → refused, "Invalid attestation" (and the unflipped one is accepted);
   - an account with no post-quantum key → refused, "Register a possession-proven ML-DSA key", and the second verifier says it had already refused;
   - the guardian's old signature sent again → refused, "Invalid guardian signature";
   - everything valid except the link secret → refused, "Wrong link secret".

## 4. Prove to an auditor which number each payment was for (5 minutes)

Do this in the same browser you used for step 1, after collecting.

1. On the organiser's **Payment issued** page (first tab), click **Payout proof**. *You should see:* every payment this wallet funded, read from Diana alone, each with "Number: committed as 0x…".
2. **Sign in with QoreChain** and unlock the sender wallet. It signs with both its keys; the server checks the ML-DSA-87 one against the key QoreChain has on record.
3. The number field fills in **demo** with "Demo payment: committed to the word demo". (A real payment shows the real number you paid, and a wrong number says "Does not match the commitment on Diana".)
4. For **the auditor's wallet address**, paste the recipient wallet's address from step 1 (shown on its receipt). It got an encryption key on QoreChain when it collected.
5. **Sign and seal for this auditor**, then **Copy link**. Paste the link into the address bar.
6. The page now opens as the auditor: **Open and check it**, unlock the recipient wallet.
   - *You should see:* **The proof holds**: QoreChain's `pqcVerify` accepted the organiser's ML-DSA-87 signature under the key `pqcKeyStatus` reports, and the number matches the commitment stored when the payment was funded.
7. Any other wallet trying to open the link gets "This proof was not sealed to this wallet’s key".

## 5. The judges page and the watchers (2 minutes)

1. **/judges**: every claim, what backs it, and how to check it.
2. **/api/watch**: the watchtower's latest answer. It found every payment from the chain itself and checked that the escrow holds what it owes in all four assets.
3. **https://clainova-cosigner.onrender.com/log**: every attestation the second verifier key signed, on its own host.
4. **https://github.com/darkfallX/Clainova/blob/attack-log/attacks.jsonl**: every attack round, kept on its own branch.

## 6. A list fixed on chain, and a wallet that works without us (5 minutes)

1. Open **https://clainova.onrender.com/proof/0x22f811155496ea77a76af8c4fd2d67d46eaf7fb7**. *You should see:* "Lists paid in one transaction", 6 people, with **List fixed on chain**. The live server recomputed the list's fingerprint from that transaction's own deposits and compared it with the memo the transaction signed.
2. On any payout proof, an auditor whose proof reveals fewer payments than the account funded sees **"The proof holds for N of M payments"**, with the ones left out named.
3. **https://clainova.onrender.com/api/stats**: payments funded, collected, refunded and open, the median time to collect, and how many collections were post-quantum, all read from Diana.
4. **The exit page**, https://darkfallx.github.io/Clainova/exit/: on the receipt from step 1, **Save encrypted backup**, then open that file here with its password (and recovery code, if you made one). *You should see:* the wallet's balances and every payment it funded, read straight from Diana. With a little test QOR it can send, and refund a payment nobody collected before it expired, without Clainova's server.

## 7. Check it from a terminal (optional, 3 minutes)

```sh
git clone https://github.com/darkfallX/Clainova && cd Clainova && npm ci
node scripts/reverify.mjs
```

*You should see:* `150 checks passed, 0 failed`. It re-reads every recorded transaction on Diana, rebuilds every deployed contract from source and compares it, checks V5's accounting and both verifier keys, sends 14 valid and broken signatures to `pqcVerify`, and reads the bait wallets and the attack log. It needs no keys.

---

## What the public demo does not show

- **Other assets and streams.** V5 also pays in test fBTC, fETH and native QOR, streams payouts over 7, 30 or 90 days, and can pay QOR or fETH out as fUSD in the same transaction. The demo organiser only holds faucet fUSD, so the public demo pays fUSD all at once. These ran on Diana with the real server on 30 November: [submission/diana-deployment-v5.json](../submission/diana-deployment-v5.json).
- **WhatsApp, Telegram and email.** Real SMS works in the demo when you type your own number, and ran on real phones in the outside test ([/pilot](https://clainova.onrender.com/pilot)); the other channels need their providers' tokens.
- **The SIM-swap check.** It needs a mobile network's API account, which the demo doesn't have.
- **Assistant keys and the organiser ledger.** They need an organiser sign-in. QoreX needs its browser extension.
