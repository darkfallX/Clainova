// The steal page's attacks on the escrow: they only read, report Diana's
// answer, and never hand out a signature.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Wallet } from "ethers";
import { authority } from "../server/network.mjs";
import { createProbes } from "../server/probe.mjs";

function fakeEscrow(signer, keyed) {
  const seen = [];
  const revert = (reason) => Object.assign(Error("execution reverted"), { reason });
  return {
    seen,
    target: "0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1",
    message: async (id, to, deadline) => "0x" + Buffer.from(id + to + deadline).toString("hex"),
    claim: {
      staticCall: async (id, deadline, signature, { from }) => {
        seen.push({ id, from, signature });
        if (from !== keyed) throw revert("Register a possession-proven ML-DSA key");
        const msg = "0x" + Buffer.from(id + from + deadline).toString("hex");
        if (!signer.verify(msg, signature)) throw revert("Invalid attestation");
      },
    },
    runner: { call: async () => { throw revert("Stale nonce"); } },
  };
}

test("each attack reports Diana's refusal word for word and returns no signature", async () => {
  const signer = authority(randomBytes(32)),
    keyed = Wallet.createRandom().address,
    escrow = fakeEscrow(signer, keyed);
  const probes = createProbes({
    escrow,
    signer,
    keyedWallet: keyed,
    waiting: () => "0x" + "ab".repeat(32),
    fetchTx: async () => ({ tx: { body: { messages: [{ payload: Buffer.from("freeze").toString("base64") }] } } }),
  });
  const flipped = await probes.run("bitflip");
  assert.equal(flipped.refused, true);
  assert.equal(flipped.reason, "Invalid attestation");
  assert.equal(flipped.control, "Accepted");
  const classical = await probes.run("classical");
  assert.deepEqual([classical.refused, classical.reason], [true, "Register a possession-proven ML-DSA key"]);
  assert.notEqual(escrow.seen.at(-1).from, keyed);
  const replay = await probes.run("replay");
  assert.deepEqual([replay.refused, replay.reason], [true, "Stale nonce"]);
  for (const r of [flipped, classical, replay])
    assert.ok(!JSON.stringify(r).match(/0x[0-9a-f]{200}/i), "no signature in the answer");
  await assert.rejects(probes.run("drain"), /Unknown attack/);
});

test("without a waiting payment the claim attacks say so", async () => {
  const signer = authority(randomBytes(32));
  const probes = createProbes({ escrow: fakeEscrow(signer, "0x1"), signer, keyedWallet: "0x1", waiting: () => undefined });
  await assert.rejects(probes.run("bitflip"), /No demo payment is waiting/);
});
