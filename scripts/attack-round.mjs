// One public attack round, run every hour by .github/workflows/attack-log.yml.
// It attacks each bait wallet of /try/steal with its published secp256k1 key
// (and an ML-DSA-87 key of the attacker's own), exactly as the live server does,
// and appends what Diana answered to a JSON Lines log. The log lives on the
// `attack-log` branch, so it survives the demo host restarting.
//
//   node scripts/attack-round.mjs attacks.jsonl
//
// Exit code 1 if Diana accepted any attack, so the failure is loud.
import fs from "node:fs";
import { createBait } from "../server/bait.mjs";
import { createSameKey } from "../server/samekey.mjs";

const file = process.argv[2] || "attacks.jsonl";
const bait = createBait();
if (!bait) throw Error("server/bait-wallets.json is missing.");

const wallets = JSON.parse(fs.readFileSync("server/bait-wallets.json", "utf8")).wallets;
const lines = [];
for (let i = 0; i < wallets.length; i++) {
  const r = await bait.round();
  lines.push({
    at: r.at,
    wallet: r.wallet,
    unchanged: r.unchanged,
    results: r.results.map(({ attack, refused, reason }) => ({ attack, refused, reason })),
    runner: process.env.GITHUB_RUN_ID ? "github-actions/" + process.env.GITHUB_RUN_ID : "local",
  });
}
// The same published key on Ethereum's Sepolia testnet: there it signs alone.
const same = createSameKey({ privateKey: wallets[0].secp256k1PrivateKey });
const eth = await same.round().catch((err) => ({ chain: "Ethereum Sepolia", accepted: false, reason: err.message.slice(0, 160) }));
const line = lines.find((l) => l.wallet === same.address);
if (line) line.ethereum = eth;
console.log("Same key on Ethereum Sepolia: " + (eth.skipped || (eth.accepted ? "accepted, " + eth.hash : "not accepted, " + eth.reason)));
fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

const attempts = lines.flatMap((l) => l.results);
const accepted = attempts.filter((r) => r.refused === false).length;
const unanswered = attempts.filter((r) => r.refused === null).length;
console.log(
  `${lines.length} wallets, ${attempts.length} attacks: ${attempts.length - accepted - unanswered} refused, ${accepted} accepted, ${unanswered} without an answer from Diana.`,
);
for (const l of lines) for (const r of l.results) console.log(`${l.wallet.slice(0, 10)} ${r.refused === true ? "REFUSED " : r.refused === false ? "ACCEPTED" : "NO ANSWER"} ${r.attack}: ${r.reason}`);
process.exit(accepted ? 1 : 0);
