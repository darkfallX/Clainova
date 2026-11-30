// Mutation check: breaks one rule of the escrow at a time, runs the contract
// tests, and expects them to fail. Shows the tests would catch a real bug.
//   node scripts/mutation-check.mjs
// It edits contracts/ClainovaClaims.sol (v2), ClainovaClaimsV3.sol, V4 and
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
// node scripts/mutation-check.mjs V4 (or Pocket) checks one contract only.
const only = process.argv[2];
for (const [file, mutants] of files.filter(([f]) => !only || f.endsWith(only + ".sol"))) {
  const original = fs.readFileSync(file);
  const source = original.toString("utf8");
  try {
    for (const [name, from, to] of mutants) {
      if (!source.includes(from)) throw Error("Mutation does not apply: " + name);
      fs.writeFileSync(file, source.replace(from, to));
      let out = "";
      try {
        // Only the tests of the contract being broken run, which halves the time.
        out = execSync(npx + " hardhat test --no-compile", {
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
