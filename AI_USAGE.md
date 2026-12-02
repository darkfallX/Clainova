# AI usage

Clainova was built by one developer working with AI coding assistants under a fixed workflow. The developer owned the product, the decisions, the accounts, the money and the final call on every change. The assistants did most of the writing of code, tests and documents, and the developer reviewed, ran and approved that work.

## Roles

| | Responsible for |
|---|---|
| **Developer** | Product concept, name and target users; what to build and in what order; approving every plan before work started; every account, key, secret and payment (Render, GitHub, QoreChain dashboard, SMS gateway); funding test accounts; running QoreX and the SMS gateway on real devices; recruiting outside testers; approving each QCAI audit after seeing its cost; approving the demo video, the README and every push |
| **Claude Code** (Anthropic, Claude Opus 5.5) | Main coding assistant from 24 November: application, contracts, tests, documents, live runs on Diana, and the demo video's production |
| **OpenAI Codex** | First build, 21 to 23 November: research, first escrow, first application and the UI concepts |
| **ChatGPT and Gemini** | Independent outside reviews of the finished project. Each claim was checked against the code before anything was changed |

## Workflow

1. **Plan first.** For any change bigger than a fix, the assistant restated the goal, checked it against the contest rules and wrote a plan. Nothing was built before the developer approved it.
2. **Build in small steps.** One file per commit, short messages, pushed only with the developer's yes.
3. **Prove it live.** A change counted as done only after it ran on QoreChain's Diana testnet or on the public site, at phone and desktop width, with the transactions recorded. Test runs that used scripts or emulated devices are labelled as such.
4. **Attack it.** New contract checks were tested with deliberately broken versions of the contract (mutation tests), and live features with deliberate attacks on Diana.
5. **Review from outside.** Reviews by other AI models were run against the finished project. Their findings were checked against the code: the true ones were fixed or documented, the rest were answered.
6. **Report, don't hide.** What could not be made to work was written up for QoreChain in [docs/qorechain-feedback.md](docs/qorechain-feedback.md), and open limits are kept in [docs/security-review.md](docs/security-review.md) and [docs/AUDIT.md](docs/AUDIT.md).

## Guardrails

- The assistants worked only with test accounts and test tokens on Diana. The developer entered every service token and API key (Render, GitHub, SMS gateway), funded the accounts and approved every audit charge.
- Every contract version was deployed only with the developer's go and went through a QCAI audit stage, with every finding answered. Late in the contest, the assistant advised against changing the money-holding contract and against adding features only to tick a box; the developer agreed.
- Claims in the README are measured on Diana or link to a record anyone can re-check (`node scripts/reverify.mjs`, read-only, no keys).

## What was generated, and how it was checked

| Area | Generated with AI | Checked by |
|---|---|---|
| Smart contracts (V1 to V5, Vault) | Code, Hardhat and Foundry tests, mutation tests, SMTChecker and Halmos properties | Six QCAI audit stages with every finding answered; tests on every push; mutants caught; deployed bytecode matched to source |
| Application and server | Wallet in the browser, cross-VM transactions, fee sponsor, SMS delivery, sealed notes, payout proof, exit page | Unit and browser tests; full journeys on Diana at phone and desktop width |
| Evidence | Read-only re-check (150 checks), outside-test report rebuilt from Diana, attack log, live checks on every receipt | Run against Diana; results committed in `submission/` |
| Documents | README, walkthrough, audit responses, security review, feedback to QoreChain | Read and approved by the developer |
| Demo video | Narration script, voice (Microsoft neural voice via `edge-tts`), screen recordings of the live app, motion graphics rendered from code, sound mix. Music by Kevin MacLeod, CC BY 4.0 | Voice chosen and final cut approved by the developer |
| UI design | Ten original concepts; the envelope image extracted with an image tool | The developer chose the Pocket Fold direction |

## Human contribution

- Product direction: paying a phone number before a wallet exists, the workshop-organiser use case, and the later additions (paying a list, payout proof, the exit page).
- Every decision between options the assistants offered, including what to cut.
- All real-world steps the assistants could not take: accounts, secrets, funding, installing QoreX and the SMS gateway on a phone, sending real texts, and getting outside people to test it.
- Review of the work and the final approval of each push, audit, deployment and the video.

## Timeline

| Dates | Main work |
|---|---|
| 21 to 23 Nov | First build with Codex: escrow, application, UI concepts, first deployment on Diana |
| 24 to 25 Nov | Claude Code: readiness review, QCAI stages 1 and 2, fee sponsor, live runs on Diana, public demo, live post-quantum checks on every receipt |
| 26 to 29 Nov | Real SMS from the organiser's phone, permanent host, cross-VM transactions, fee swap, QoreSeal notes, QoreX, V3 and V4 contracts, outside test with five people, demo video |
| 30 Nov | V5 contract (several assets, streams, two verifier keys on separate hosts), Vault, formal checks, payout proof, attack log, page for judges |
| 1 to 2 Dec | Paying a list fixed on chain, onboarding numbers from the chain, exit page, final review and fixes |
