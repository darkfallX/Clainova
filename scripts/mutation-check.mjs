// Mutation check: breaks one rule of the escrow at a time, runs the contract
// tests, and expects them to fail. Shows the tests would catch a real bug.
//   node scripts/mutation-check.mjs
// It edits contracts/ClainovaClaims.sol (v2), ClainovaClaimsV3.sol, V4, V5 and
// ClainovaPocket.sol
// in place for each run, always restores the original bytes, and then confirms
// each file is unchanged.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";

const digest = (b) => createHash("sha256").update(b).digest("hex");
// The same six rules hold in both versions; v3 adds its guardian's.
const shared = [
  ["claim deadline may exceed the payment expiry", "deadline <= payment.expiry", "true"],
  ["refund allowed one second early", "block.timestamp >= payment.expiry", "block.timestamp + 1 >= payment.expiry"],
  ["reentrancy guard removed", 'require(unlocked == 1, "Reentrant call");', ""],
  ["claim message ignores the caller", "message(id, msg.sender, deadline)", "message(id, payment.sender, deadline)"],
  ["proof of possession not required", "active && algorithm == 1 && proven", "active && algorithm == 1"],
  ["token returning false accepted", "(result.length == 32 && abi.decode(result, (bool)))", "result.length == 32"],
];
const files = [
  ["contracts/ClainovaClaims.sol", shared],
  [
    "contracts/ClainovaClaimsV3.sol",
    [
      ...shared,
      ["v3: a stale guardian nonce accepted", 'require(nonce == guardianNonce, "Stale nonce");', ""],
      ["v3: the guardian nonce never advances", "guardianNonce = nonce + 1;", ""],
      ["v3: the guardian signature not checked", "PQ.pqcVerify(guardianKey, signature, signed)", "true"],
      ["v3: the rotation message ignores the new key", "address(this), nonce, keccak256(newKey));", "address(this), nonce, bytes32(0));"],
      ["v3: a freeze does not stop claims", 'require(!frozen, "Claims frozen");', ""],
      ["v3: a rotation keeps the freeze", "frozen = false;", ""],
      ["v3: the guardian may be the verifier", " && keccak256(key) != keccak256(guardian)", ""],
    ],
  ],
  [
    "contracts/ClainovaClaimsV4.sol",
    [
      ...shared,
      ["v4: a stale guardian nonce accepted", 'require(nonce == guardianNonce, "Stale nonce");', ""],
      ["v4: the guardian nonce never advances", "guardianNonce = nonce + 1;", ""],
      ["v4: a freeze does not stop claims", 'require(!frozen, "Claims frozen");', ""],
      ["v4: the link secret not checked", 'require(keccak256(abi.encodePacked(secret)) == payment.secretCommit, "Wrong link secret");', ""],
      ["v4: a zero secret commitment accepted", "d.secretCommit != bytes32(0)", "true"],
      ["v4: the recipient's signature not checked", "PQ.pqcVerify(key, signature, recipientMessage(id, msg.sender, deadline))", "true"],
      ["v4: the recipient message ignores the wallet", "_hex(abi.encodePacked(destination))", "_hex(abi.encodePacked(address(0)))"],
      ["v4: one attestation is enough", "return valid >= threshold;", "return valid >= 1;"],
      ["v4: the attestation count not checked", "if (attestations.length != n) return false;", ""],
      ["v4: duplicate verifier keys allowed", 'for (uint256 j = 0; j < i; j++) require(keccak256(keys[i]) != keccak256(keys[j]), "Invalid verifiers");', ""],
      ["v4: a batch takes less than its total", "total += deposits[i].amount;", ""],
      ["v4: the refund tip is not capped", "if (tip > REFUND_TIP_CAP) tip = REFUND_TIP_CAP;", ""],
      ["v4: the sender tips itself", "if (msg.sender != payment.sender) {", "if (true) {"],
    ],
  ],
  [
    "contracts/ClainovaClaimsV5.sol",
    [
      // V4's rules, as V5 writes them.
      ["v5: claim deadline may exceed the payment expiry", "deadline <= p.expiry", "true"],
      ["v5: refund allowed one second early", "block.timestamp >= p.expiry", "block.timestamp + 1 >= p.expiry"],
      ["v5: reentrancy guard removed", 'require(unlocked == 1, "Reentrant call");', ""],
      ["v5: claim message ignores the caller", "message(id, msg.sender, deadline)", "message(id, p.sender, deadline)"],
      ["v5: proof of possession not required", "active && algorithm == 1 && proven", "active && algorithm == 1"],
      ["v5: token returning false accepted", "(result.length == 32 && abi.decode(result, (bool)))", "result.length == 32"],
      ["v5: a stale guardian nonce accepted", 'require(nonce == guardianNonce, "Stale nonce");', ""],
      ["v5: the guardian nonce never advances", "guardianNonce = nonce + 1;", ""],
      ["v5: the guardian signature not checked", "PQ.pqcVerify(guardianKey, signature, signed)", "true"],
      ["v5: a freeze does not stop claims", 'require(!frozen, "Claims frozen");', ""],
      ["v5: a rotation keeps the freeze", "frozen = false;", ""],
      ["v5: the link secret not checked", 'require(keccak256(abi.encodePacked(secret)) == p.secretCommit, "Wrong link secret");', ""],
      ["v5: a zero secret commitment accepted", "d.secretCommit != bytes32(0)", "true"],
      ["v5: the recipient's signature not checked", "PQ.pqcVerify(key, signature, signed)", "true"],
      ["v5: the recipient message ignores the wallet", "_hex(abi.encodePacked(wallet))", "_hex(abi.encodePacked(address(0)))"],
      ["v5: one attestation is enough", "return valid >= threshold;", "return valid >= 1;"],
      ["v5: the attestation count not checked", "if (attestations.length != n) return false;", ""],
      ["v5: duplicate verifier keys allowed", 'for (uint256 j = 0; j < i; j++) require(keccak256(keys[i]) != keccak256(keys[j]), "Invalid verifiers");', ""],
      ["v5: a batch takes less than its total", "total += deposits[i].amount;", ""],
      ["v5: the sender tips itself", "msg.sender == p.sender ? 0 :", "false ? 0 :"],
      ["v5: a closed payment can be claimed again", 'require(p.state == State.Funded, "Payment closed");', ""],
      ["v5: a collected payment can be refunded", "p.state == State.Funded && block.timestamp >= p.expiry", "p.state != State.Refunded && block.timestamp >= p.expiry"],
      // Vesting. (elapsed >= vestSeconds -> elapsed > vestSeconds is not listed: at
      // elapsed == vestSeconds the formula gives amount * v / v == amount, so that
      // mutant behaves identically and no test can tell them apart.)
      ["v5: a stream completes one second early", "if (elapsed >= p.vestSeconds) return p.amount;", "if (elapsed + 1 >= p.vestSeconds) return p.amount;"],
      ["v5: vesting rounds up", "return (uint256(p.amount) * elapsed) / p.vestSeconds;", "return (uint256(p.amount) * elapsed + p.vestSeconds - 1) / p.vestSeconds;"],
      ["v5: vesting starts a second early", "uint256 elapsed = block.timestamp - p.vestStart;", "uint256 elapsed = block.timestamp - p.vestStart + 1;"],
      ["v5: a lump sum treated as a stream", "if (p.vestSeconds == 0) return p.amount;", ""],
      ["v5: a vest over a year accepted", "d.vestSeconds <= MAX_VEST &&", ""],
      // Accounting.
      ["v5: held not decremented on refund", "held[p.asset] -= p.amount;", ""],
      ["v5: held not decremented on payout", "held[p.asset] -= amount;", ""],
      ["v5: a payout not recorded as paid", "p.paid += uint128(amount);", ""],
      ["v5: fundSent counts the whole balance, not balance - held", "address(this).balance - held[address(0)] >= d.amount", "address(this).balance >= d.amount"],
      ["v5: fundSent does not book what it funds", "held[address(0)] += d.amount;", ""],
      // QOR and assets.
      ["v5: native funding takes any msg.value", 'require(msg.value == total, "Wrong QOR amount");', ""],
      ["v5: QOR accepted alongside a token", 'require(msg.value == 0, "Wrong QOR amount");', ""],
      ["v5: any asset accepted", 'require(asset == address(0) || isAsset[asset], "Asset not accepted");', ""],
      ["v5: duplicate assets accepted", " && !isAsset[accepted[i]]", ""],
      ["v5: an asset without code accepted", "accepted[i].code.length > 0 && ", ""],
      ["v5: more than four assets accepted", "accepted.length <= MAX_ASSETS && ", ""],
      ["v5: no assets accepted", "accepted.length > 0 && ", ""],
      // Phone commitment and payout address.
      ["v5: a zero phone commitment accepted", " && d.phoneCommit != bytes32(0)", ""],
      ["v5: the phone commitment dropped from the attestation", ", deadline, payments[id].phoneCommit);", ", deadline);"],
      ["v5: payTo ignored in the recipient message", "_hex(abi.encodePacked(payTo))", "_hex(abi.encodePacked(wallet))"],
      ["v5: a payout into the escrow itself allowed", "payTo != address(0) && payTo != address(this)", "payTo != address(0)"],
      ["v5: a payout to address zero allowed", "payTo != address(0) && payTo != address(this)", "payTo != address(this)"],
      ["v5: payout to the caller, not payTo", '_send(p.asset, p.payTo, amount, "Payout failed");', '_send(p.asset, msg.sender, amount, "Payout failed");'],
      ["v5: withdraw before collection", 'require(p.state == State.Collected, "Not collected");', 'require(p.state != State.Missing, "Not collected");'],
      ["v5: withdraw of nothing succeeds", 'require(amount > 0, "Nothing vested yet");', ""],
      ["v5: anyone redirects a stream", 'require(p.state == State.Collected && msg.sender == p.recipient, "Only the recipient");', 'require(p.state == State.Collected, "Only the recipient");'],
      ["v5: redirect to zero or the escrow", 'require(payTo != address(0) && payTo != address(this), "Invalid payout address");\n        p.payTo = payTo;', "p.payTo = payTo;"],
      // Refunds.
      ["v5: the refund tip goes to the sender", 'if (tip > 0) _send(p.asset, msg.sender, tip, "Tip failed");', 'if (tip > 0) _send(p.asset, p.sender, tip, "Tip failed");'],
      ["v5: the refund goes to the caller", '_send(p.asset, p.sender, p.amount - tip, "Refund failed");', '_send(p.asset, msg.sender, p.amount - tip, "Refund failed");'],
      ["v5: the refund tip is 5%, not 0.5%", "uint256 public constant REFUND_TIP_BPS = 50;", "uint256 public constant REFUND_TIP_BPS = 500;"],
    ],
    // The V5 suite stops at its first failing test: one is enough to catch a mutant.
    { bail: true },
  ],
  [
    "contracts/ClainovaPocket.sol",
    [
      ["pocket: anyone may initialise", "msg.sender == factory && ", ""],
      ["pocket: reentrancy guard removed", 'require(!locked, "Reentrant call");', ""],
      ["pocket: the owner's signature not checked", "PQ.pqcVerify(key, signature, signed)", "true"],
      ["pocket: an owner without a proven key accepted", "active && algorithm == 1 && proven, ", "true, "],
      ["pocket: an intent works twice", "nonce++;", ""],
      ["pocket: an expired recovery attestation accepted", 'require(block.timestamp <= deadline, "Signature expired");', ""],
      ["pocket: the daily limit not checked", "uint256(spentToday) + amount <= dailyLimit", "true"],
      ["pocket: spending never resets", "spentToday = 0;", ""],
      ["pocket: a raise needs no recovery attestation", "if (limit > dailyLimit) require(", "if (false) require("],
      ["pocket: the recovery key changes without its attestation", "require(attested, ", "require(true, "],
      ["pocket: the recovery key not bound", "keccak256(recoveryKey) == recoveryKeyHash && ", ""],
      ["pocket: the recovery attestation not checked", "PQ.pqcVerify(recoveryKey, attestation, signed)", "true"],
      ["pocket: a recovery attestation works twice", "recoveryNonce++;", ""],
      ["pocket: a veto does not stop the recovery", "pendingOwner = address(0);", ""],
      ["pocket: recovery without the 48-hour wait", "block.timestamp >= recoveryReadyAt", "true"],
      ["pocket: the new owner needs no proven key", "_key(next);", ""],
      ["pocket: ERC-1271 ignores the pocket's domain", "abi.encode(ERC1271, block.chainid, address(this), hash)", "abi.encodePacked(hash)"],
    ],
  ],
];
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
let caught = 0,
  total = 0;
// node scripts/mutation-check.mjs V4 (or V5, or Pocket) checks one contract only.
const only = process.argv[2];
for (const [file, mutants, options = {}] of files.filter(([f]) => !only || f.endsWith(only + ".sol"))) {
  const original = fs.readFileSync(file);
  const source = original.toString("utf8");
  try {
    for (const [name, from, to] of mutants) {
      if (!source.includes(from)) throw Error("Mutation does not apply: " + name);
      fs.writeFileSync(file, source.replace(from, to));
      let out = "";
      try {
        // Only the tests of the contract being broken run, which halves the time.
        out = execSync(npx + " hardhat test --no-compile" + (options.bail ? " --bail" : ""), {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          // Many failing tests print long traces; the default 1 MB buffer would cut
          // off the summary line and make a caught mutant look missed.
          maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, MUTATION: "1", ESCROW_ONLY: file.split("/").pop().replace(".sol", "") },
        });
      } catch (e) {
        out = (e.stdout || "") + (e.stderr || "");
      }
      const failing = Number((out.match(/(\d+) failing/) || [0, 0])[1]);
      // No summary at all means the run broke, which proves nothing either way.
      if (!/\d+ passing/.test(out) && !failing)
        throw Error("Test run did not finish for: " + name + "\n" + out.slice(-800));
      total++;
      if (failing) caught++;
      console.log((failing ? "caught   " : "MISSED   ") + file.split("/").pop() + ": " + name + (failing ? ` (${failing} failing)` : ""));
    }
  } finally {
    fs.writeFileSync(file, original);
  }
  if (digest(fs.readFileSync(file)) !== digest(original)) throw Error(file + " was not restored.");
}
console.log(`${caught} of ${total} broken versions caught. Contracts restored.`);
process.exitCode = caught === total ? 0 : 1;
