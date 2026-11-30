// Formal check: Solidity's SMTChecker proves properties of the contracts with the
// z3 prover. The default BMC engine checks each function for every input and every
// starting state; SMT_ENGINE=chc also follows sequences of calls, but on these
// contracts its queries time out.
//   Z3=<path to z3> node scripts/formal-check.mjs [file.sol:Contract ...]
// Each query solc asks is answered by z3 through solc-js's SMT callback.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import solc from "solc";

const Z3 = process.env.Z3 || "z3";
const TIMEOUT = Number(process.env.SMT_TIMEOUT || 120000);
const targets = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["contracts/ClainovaClaimsV4.sol:ClainovaClaimsV4", "contracts/ClainovaClaimsV5.sol:ClainovaClaimsV5", "contracts/ClainovaPocket.sol:ClainovaPocket"];

// Properties, as assert statements put into an in-memory copy of the real source
// just before the line named. The files on disk are never changed, and a line
// that has moved stops the check.
const PROPERTIES = {
  "contracts/ClainovaClaimsV4.sol": [
    [
      "a payment is never collected at or after its expiry, so it can't be both collected and refunded",
      '        require(keccak256(abi.encodePacked(secret)) == payment.secretCommit, "Wrong link secret");',
      "        assert(payment.state == State.Funded && block.timestamp < payment.expiry);",
    ],
    [
      "a refund tip never exceeds the cap or the payment, and the sender never tips itself",
      '        if (tip > 0) _call(abi.encodeCall(IFestUSD.transfer, (msg.sender, tip)), "Tip failed");',
      "        assert(tip <= REFUND_TIP_CAP && tip <= payment.amount && (msg.sender != payment.sender || tip == 0));",
    ],
  ],
  // Tried for V5 and left out: "paid + amount <= amount" in _release and "vested <= amount"
  // in _vested are proved inside withdraw and vested() but come back inconclusive inside
  // claim (BMC unrolls the message builders' loops and loses the storage pointer), and
  // "held[asset] >= amount" in refund needs an invariant across calls, which BMC can't
  // assume (it starts from any state). tests/foundry/ClainovaV5.t.sol checks all three.
  "contracts/ClainovaClaimsV5.sol": [
    [
      "v5: a payment is never collected at or after its expiry, so it can't be both collected and refunded",
      '        require(keccak256(abi.encodePacked(secret)) == p.secretCommit, "Wrong link secret");',
      "        assert(p.state == State.Funded && block.timestamp < p.expiry);",
    ],
    [
      "v5: a refund tip is 0.5% of the payment at most, and the sender never tips itself",
      '        if (tip > 0) _send(p.asset, msg.sender, tip, "Tip failed");',
      "        assert(tip <= p.amount / 200 && (msg.sender != p.sender || tip == 0));",
    ],
    [
      "v5: native funding books exactly the QOR attached, and a token funding takes none",
      "        held[asset] += total;",
      "        assert(msg.value == (asset == address(0) ? total : 0));",
    ],
    [
      "v5: fundSent books only QOR the escrow holds beyond what it owes",
      "        held[address(0)] += d.amount;",
      "        assert(address(this).balance - held[address(0)] >= d.amount);",
    ],
  ],
  "contracts/ClainovaPocket.sol": [
    [
      "no send takes the day's spending over the limit",
      "        spentToday += amount;",
      "        assert(uint256(spentToday) + amount <= dailyLimit);",
    ],
    [
      "a veto always leaves no move queued",
      "        emit RecoveryCancelled(queued);",
      "        assert(pendingOwner == address(0) && recoveryReadyAt == 0);",
    ],
  ],
};
function instrument(name, content) {
  const NL = String.fromCharCode(10);
  let out = content.split(String.fromCharCode(13) + NL).join(NL);
  for (const [what, line, check] of PROPERTIES[name] || []) {
    const at = out.indexOf(line + NL);
    if (at < 0 || out.indexOf(line + NL, at + 1) >= 0) throw Error("Property line moved or repeated: " + what);
    out = out.slice(0, at) + check + NL + out.slice(at);
  }
  return out;
}

let queries = 0;
function z3(query) {
  queries++;
  if (process.env.SMT_PROGRESS) process.stderr.write("query " + queries + String.fromCharCode(10));
  const file = path.join(os.tmpdir(), "clainova-smt-" + process.pid + "-" + queries + ".smt2");
  fs.writeFileSync(file, query);
  try {
    return execFileSync(Z3, ["-smt2", "rlimit=200000000", "rewriter.pull_cheap_ite=true", "fp.spacer.q3.use_qgen=true", "fp.spacer.mbqi=false", "fp.spacer.ground_pobs=false", file], {
      encoding: "utf8",
      maxBuffer: 1 << 30,
      timeout: TIMEOUT,
    });
  } catch (e) {
    const out = String(e.stdout || "");
    if (/^(sat|unsat|unknown|\(error|error)/.test(out)) return out;
    return "unknown\n";
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const results = [];
for (const target of targets) {
  const [file, contract] = target.split(":");
  const sources = {};
  const load = (name) => {
    if (sources[name]) return;
    sources[name] = { content: instrument(name, fs.readFileSync(name, "utf8")) };
    for (const [, dep] of sources[name].content.matchAll(/import\s+[^"]*"([^"]+)"/g)) load(path.posix.join(path.posix.dirname(name), dep));
  };
  load(file);
  const input = {
    language: "Solidity",
    sources,
    settings: {
      evmVersion: "paris",
      modelChecker: {
        engine: process.env.SMT_ENGINE || "bmc",
        contracts: { [file]: [contract] },
        targets: ["assert", "underflow", "overflow", "divByZero", "outOfBounds", "popEmptyArray"],
        solvers: ["smtlib2"],
        showProvedSafe: true,
        showUnproved: true,
        timeout: TIMEOUT,
      },
      outputSelection: { "*": { "*": [] } },
    },
  };
  const started = Date.now();
  const out = JSON.parse(solc.compile(JSON.stringify(input), { smtSolver: (q) => ({ contents: z3(q) }) }));
  const notes = (out.errors || []).filter((e) => e.sourceLocation?.file === file || e.severity === "error");
  const lines = notes.map((e) => e.severity + ": " + e.message.split("\n")[0] + (e.sourceLocation ? " (" + e.sourceLocation.file + ")" : ""));
  results.push({ target, seconds: Math.round((Date.now() - started) / 1000), lines });
  console.log("== " + target + " (" + Math.round((Date.now() - started) / 1000) + " s)");
  for (const e of notes) console.log(e.formattedMessage || e.message);
}
for (const [file, props] of Object.entries(PROPERTIES)) for (const [what] of props) console.log("property (" + file.split("/").pop() + "): " + what);
console.log("z3 queries: " + queries);
