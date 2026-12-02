# Handoff: last build before submission (started 1 Dec 2026, 18:45 UTC)

If you are a new Claude session and the builder typed "continue": this is the job. Read this file, then `HACKATHON.md`, then start at the first unticked item in **Progress**. Tick items here as you finish them, and commit this file as you go.

## The decision (builder approved, 1 Dec)
After a ChatGPT review, the builder chose to add four things **on top of** the current product, with nothing removed:
1. **Pay a list**: this already exists. The organiser's Bulk payouts panel (`web/app.js`, `bulkPayouts()`, `#bulkOpen`) pastes a list, funds everyone in one V5 `fundMany` transaction (`web/wallet.js` `fundMany`), and texts each person.
2. **The committed list and a complete auditor report** (the main new feature). See A below.
3. **The `/stats` page**: measured from the chain alone. See B.
4. **The exit page**: Clainova keeps working if our site disappears. See C.

**Not doing:**
- an SDK (least value to judges; only if everything else is live with time left);
- any claim of "for governments" (no evidence; scholarships, prizes and grants are fine as examples).

**New wording**, for the README and the festival page once the features are live: "Pay anyone by phone, and prove where every payment went."

## Deadline and cut-offs (all UTC)
- Submission deadline **2 Dec 23:59**. Aim to submit by 22:00.
- **A** live and checked on https://clainova.onrender.com by **2 Dec 10:00**, or cut whole.
- **B** by **2 Dec 14:00**, or cut whole.
- **C**: the fee/CORS check comes first (at most 1 hour). Live by **2 Dec 17:00**, or ship it as read-only with the reason stated, or cut.
- **2 Dec 17:00–21:00:**
  - add about 20 s to the video for A (pipeline in `.data/video`, see memory `demo-video-style.md`; the final cut must stay under 3:00);
  - the builder pastes `submission/festival-entry.md` onto the festival page (it may still say V4 there);
  - run **mode-win** on the public link.
- Nothing goes in half-built. Each push restarts Render twice, about 3 minutes apart, so batch pushes and wait before checking.

## A. The committed list and a complete auditor report
**Problem it closes:** today's payout proof (`web/payout-proof.js`, `/proof/0x…` in `web/app.js` around line 1870) reveals whichever payments the organiser picks. The auditor page does list every payment the account funded (read from Diana), but it never says what was left out. It also can't show people who were on the plan but never paid.

**Build:**
- **Commit the list in Bulk payouts.** Before funding, the organiser's browser writes a canonical manifest:
  - one line per person: index, phone commitment (the same salted commitment the contract stores), asset, amount, expiry;
  - a header with the programme name, sender, escrow, chain 9800 and the count.

  Take its keccak256 as the root, then sign a statement with the account's ML-DSA-87 key, in the same `qorechain-msg-v1|qorechain-diana|…` style as `revealStatement`.
- **Anchor the root on chain.** Preferred: in the memo of the same hybrid transaction that runs `fundMany`, so the list and the money are one atomic transaction. First check that the native tx builder in `web/native.js` and `callEvm` can carry a memo, and that `server/native.mjs` relays it. Fallback: a separate hybrid native transaction (a bank send of 1 uqor to self) with memo `clainova-list:<root>`, sent before funding.
- **Auditor report.** The organiser seals the manifest plus salts to the auditor's ML-KEM-1024 key (reuse `sealProof`/`openProof` in `web/wallet.js`). On the auditor side (extend `checkReveal`), show for each person on the list:
  - collected, waiting, refunded, or **never funded**;
  - the root matches the on-chain memo, and pqcVerify accepts the statement under the key pqcKeyStatus reports;
  - per asset: funded = paid + refunded + still locked.
- **Refined after reading the code (1 Dec, 19:10 UTC):**
  - `fundMany` funds the whole list in one transaction, so "never funded" can't happen. What A adds is a **named programme**.
  - The bulk payout's funding transaction carries the memo `clainova-list:v1:<keccak256 of the canonical list>`, along with the programme name.
  - The memo sits inside the hybrid-signed body bytes, so QoreChain itself verifies the account's ML-DSA-87 signature over it. No separate statement signature is needed.
  - **To build:**
    - an optional `memo` argument on `signedCalls` and `callEvm` (`web/native.js`, `TxBody.fromPartial({ messages, memo })`), passed through `wallet.fundMany(rows, conv, memo)`;
    - check that `server/native.mjs` relays a body that has a memo;
    - the organiser's browser keeps the list (phones and salts) in localStorage;
    - the programme report on `/proof` is scoped to the funding tx: each person's state, the totals adding up, and coverage of every payment in that tx.
- **Also, smallest piece (do first, it's cheap):** the existing reveal result says "This proof reveals N of the M payments this account funded" and lists the ones not included.
- **Tests:** unit tests next to `tests/payout.test.mjs` (manifest format, root, a tampered line, an omitted person, the totals). Then run it live once on Diana with the sample list.

## B. `/stats`: onboarding numbers, from the chain alone
- Server-side, cached for 10 minutes. Reuse the watchtower's chain scan (`server/watch.mjs`: `searchNative`, and `DEPLOYED_AT` for V5's start block) over V5 (optionally V4).
- **Metrics:**
  - payments funded;
  - % collected;
  - median time from funding to collection;
  - refunded;
  - waiting;
  - distinct recipient wallets;
  - recipients who later made a transaction of their own;
  - collections signed post-quantum.
- Show the sample size plainly. Small numbers are fine; never pad them.
- Add the route to `server/start.mjs`, the page to `web/app.js` (match the existing style; no arrows on buttons), a link from `/judges`, and a test.

## C. The exit page: Clainova keeps working if we disappear
- **First, at most 1 hour:** can a browser on another origin, such as GitHub Pages, broadcast a hybrid native tx straight to `https://api-testnet.qore.host` (CORS), and does it need our server's fee sponsor (`server/native.mjs` relay)? A recipient wallet that swapped for QOR fees (the AMM step) can pay its own.
- **If yes:** build a static page (e.g. `exit/index.html`, published via GitHub Pages) using the same `web/` modules. It should:
  - restore the wallet from the `QRC1-…` recovery code;
  - show the balance and this wallet's escrow payments;
  - send to an address;
  - refund an expired payment back to the sender, all straight to Diana.
- **If no:** a read-only page (balance and payments) that says plainly why sending needs a fee payer, and what a user does then.
- **Also write down what already survives us:**
  - keys are in the user's browser;
  - the recovery code;
  - every record can be rebuilt from Diana;
  - unclaimed money can only go back to the sender.

## Rules (from the builder; always apply)
- Commits: one file per commit, short simple messages, no Claude co-author line. The builder asked for commits and pushes along the way.
- Never put secrets or phone numbers in committed files. Never `source .data/host.env`; use `node --import ./.data/diana-deployer/env.mjs`.
- Never move or spend crypto yourself; the builder does that.
- Don't edit `contracts/ClainovaClaims.sol`. No new contract (no time to audit one).
- Verify live (desktop and phone width) before saying anything works; run `npm test` and `npm run test:browser` before each push.
- Ask the builder before replacing the public video (GitHub release `demo-video`) or the README video link. The new cut is at `.data/video/out/clainova-demo-v2.mp4` (2:32), not yet approved.

## Progress
- [x] Handoff written (1 Dec 18:45)
- [x] A0: "reveals N of M payments" on the auditor result (code and unit test done 1 Dec 19:10; `coverage()` in `web/payout-proof.js`, UI in `web/app.js` `audit()`). Still to do: full `npm test`, `npm run test:browser`, push, then check live on `/proof`
- [x] A code (1 Dec, about 19:40 UTC, committed, not yet pushed at the time of writing):
  - `listFingerprint` / `listMemo` / `LIST_MEMO` in `web/payout-proof.js`;
  - memo plumbing: `signedCalls` → `callEvm` → `call` → `wallet.fundMany(rows, conv, memo)`;
  - the bulk payout in `web/app.js` computes the memo from `drafts.map(deposit)`;
  - `server/payout.mjs` `escrowCalls` recomputes the fingerprint from the fundMany calldata and compares it with `tx.body.memo` (`funded.list = { count, fingerprint, memo, matches }`);
  - `/proof` shows "Lists paid in one transaction" with a "List fixed on chain" pill;
  - test in `tests/payout.test.mjs`.
- [x] A live (1 Dec, 21:20 UTC): bulk list of 6 on Diana, tx 87ABA1D6…, memo matches on the live ledger. Fixed two bugs it found: V5 bulk gas (now 700k + 300k per person) and the list helpers chunk 404 (loaded through payout.js now). Original note: push, then run ONE real bulk payout on Diana and confirm that `/proof/<organiser>` shows "List fixed on chain".
  - Bulk payouts send a real SMS to each number, so the builder must supply their own numbers, or use the harness in `.data/diana-run/`.
  - Also check that Diana accepted a tx with a memo, that the relay passed it, and that the fee was unchanged.
  - If Diana rejects memos: remove the memo argument in `web/app.js` (one line) and cut A, keeping A0.
- [ ] A docs: one line each in the README, `docs/WALKTHROUGH.md` step 4, and `/judges`.
- [x] B code (1 Dec, about 20:00 UTC, committed):
  - `stats()` in `server/payout.mjs` (funded, collected, refunded, open, senders, collectors, median and fastest time to collect, collections signed post-quantum, lists);
  - the `GET /api/stats` route in `server/start.mjs`;
  - a "Checked now" row on `/judges` ("How people actually collect, measured from the chain"). A separate `/stats` page was not built; the judges row is where judges look.
- [x] B live (1 Dec, 19:20 UTC): `/api/stats` answered 36 funded, 27 collected, median 27 s, 27 post-quantum. The `/judges` row rendered live at 20:40 UTC (it shows "1 bulk list, 0 fixed on chain": an older bulk test made before the memo existed). Original note: after the push, open `/api/stats` and `/judges` and check the numbers are sane (e.g. collected ≤ funded, median in minutes). There is no unit test for `stats()` yet: mocking the rpc Contract is fiddly. Add one if time allows.
- [x] C check (1 Dec 20:05 UTC): `api-testnet.qore.host` and `evm-testnet.qore.host` both answer `Access-Control-Allow-Origin: *`, so a page on GitHub Pages can broadcast directly. Fees come from the wallet's own QOR (the AMM fee swap or the sponsor's earlier top-up), not from our server. **So C is feasible.**
- [x] C build (1 Dec, 20:25 UTC):
  - files: `web/exit.js`, `web/exit.html`, `scripts/build-exit.mjs` (builds into `docs/exit/`), `docs/.nojekyll`, and `tests/exit.test.mjs`;
  - checked in the browser pane from another origin: it opens an encrypted backup, reads fUSD and QOR from Diana, finds the funded payments, and says read-only when the wallet has no QOR. The Diana reads also ran from Node against the demo organiser.
  - **Not tested live:** sending and refunding from the exit page. They need a wallet with test QOR, and the builder must agree to a test transfer. The signing code is the app's own; only the broadcast shim (`dianaApi`) is new.
  - **Limit:** the payments search reads the wallet's last 100 transactions.
- [x] C live (1 Dec, 21:25 UTC): GitHub Pages is on; the exit page sent 0.05 fUSD (tx A2392A84…). Original note: the builder turns on GitHub Pages (repo Settings → Pages → Deploy from a branch → main, /docs). The URL is then https://darkfallx.github.io/Clainova/exit/. Check it loads there, then link it from `/judges`, the README and the receipt.
- [x] README, WALKTHROUGH step 6, and the GitHub description and topics (1 Dec, 21:35 UTC). Still to do: festival page wording. Original note: README and festival wording, `docs/WALKTHROUGH.md` steps for A, B and C
- [x] Public video replaced (2:32): YouTube https://youtu.be/5xwjEs0gIUk; X submission post https://x.com/Darkfall_x/status/2128006344183521400. Pocket Drop mentions removed from README and docs (2 Dec). Original note: Video plus about 20 s for A (builder approves before it goes public)
- [ ] mode-win on the public link, then the builder submits
