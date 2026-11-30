import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, getBytes, keccak256, toUtf8Bytes } from "ethers";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { createCosigner, LIMITS } from "../cosigner/server.mjs";
import { message } from "../server/common.mjs";

const ESCROW = "0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc";
const seed = "0x" + "11".repeat(32);
const NOW = 1796070000;
const id = keccak256(toUtf8Bytes("payment"));
const commit = keccak256(toUtf8Bytes("commitment"));
const wallet = Wallet.createRandom().address;

function make({ payment = {}, key = {}, clock = () => NOW } = {}) {
  const calls = { payment: 0 };
  const c = createCosigner({
    seed,
    escrow: ESCROW,
    clock,
    reads: {
      payment: async () => {
        calls.payment++;
        return { state: 1n, expiry: BigInt(NOW + 86400), phoneCommit: commit, amount: 1000000n, asset: "0x97143B771D34ddb9130b807b135Ae675A5a963CA", ...payment };
      },
      keyStatus: async () => ({ active: true, algorithm: 1, proven: true, ...key }),
    },
  });
  return { c, calls };
}
const ask = (over = {}) => ({ chainId: 9800, contract: ESCROW, id, destination: wallet, deadline: NOW + 300, phoneCommit: commit, ...over });

test("it signs the V5 attestation bytes it builds itself, and logs it publicly", async () => {
  const { c } = make();
  const out = await c.attest(ask({ payload: "0xdeadbeef" }));
  const expected = message(9800, ESCROW, id, wallet, NOW + 300, 5, commit);
  assert.equal(out.message, expected, "the caller's payload is ignored");
  assert.ok(ml_dsa87.verify(getBytes(out.signature), getBytes(expected), getBytes(c.publicKey)));
  assert.deepEqual(
    c.log().map((l) => [l.id, l.wallet, l.deadline]),
    [[id, wallet, NOW + 300]],
  );
});

test("it refuses what the chain does not support", async () => {
  await assert.rejects(make({ payment: { state: 2n } }).c.attest(ask()), /not open/);
  await assert.rejects(make({ payment: { state: 3n } }).c.attest(ask()), /not open/);
  await assert.rejects(make({ payment: { expiry: BigInt(NOW + 100) } }).c.attest(ask()), /expired or the deadline is past it/);
  await assert.rejects(make({ payment: { phoneCommit: keccak256(toUtf8Bytes("another number")) } }).c.attest(ask()), /phone commitment differs/);
  await assert.rejects(make({ key: { proven: false } }).c.attest(ask()), /possession-proven/);
  await assert.rejects(make({ key: { active: false } }).c.attest(ask()), /possession-proven/);
});

test("it refuses another escrow, another chain and a far deadline before reading Diana", async () => {
  const { c, calls } = make();
  await assert.rejects(c.attest(ask({ contract: Wallet.createRandom().address })), /Wrong escrow/);
  await assert.rejects(c.attest(ask({ chainId: 1 })), /Wrong escrow/);
  await assert.rejects(c.attest(ask({ deadline: NOW + LIMITS.deadlineAhead + 1 })), /15 minutes/);
  await assert.rejects(c.attest(ask({ deadline: NOW })), /15 minutes/);
  await assert.rejects(c.attest(ask({ phoneCommit: undefined })), /phone commitment are required/);
  assert.equal(calls.payment, 0);
  assert.equal(c.log().length, 0, "nothing refused is signed or logged");
});

test("it caps attestations per payment and per hour", async () => {
  let t = NOW;
  const { c } = make({ clock: () => t });
  for (let i = 0; i < LIMITS.perPaymentPerHour; i++) await c.attest(ask({ deadline: t + 300 }));
  await assert.rejects(c.attest(ask({ deadline: t + 300 })), /this payment this hour/);
  t += 3601;
  await c.attest(ask({ deadline: t + 300 }));
  assert.equal(c.log().length, LIMITS.perPaymentPerHour + 1);
});

test("its key is the second V5 verifier key on record for the same seed", () => {
  const { c } = make();
  const pair = ml_dsa87.keygen(getBytes(seed));
  assert.equal(c.publicKey, "0x" + Buffer.from(pair.publicKey).toString("hex"));
});
