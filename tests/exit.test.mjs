import test from "node:test";
import assert from "node:assert/strict";
import { getBytes, keccak256, toUtf8Bytes } from "ethers";
import { fundedSalts, paymentId, dianaApi } from "../web/exit.js";
import { escrowV5 } from "../web/escrow5.js";

const ESCROW = "0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc";
const FUSD = "0x97143B771D34ddb9130b807b135Ae675A5a963CA";
const salt = (i) => keccak256(toUtf8Bytes("salt" + i));
const msg = (target, data) => ({ "@type": "/qorechain.crossvm.v1.MsgCrossVMCall", sender: "qor1x", target_contract: target, payload: Buffer.from(getBytes(data)).toString("base64") });
const d = (i) => [salt(i), 1000000n, 1796100000n, 0, salt(50 + i), salt(90 + i)];

test("the exit page finds every payment a wallet funded from its own transactions", () => {
  const tx = {
    tx: {
      body: {
        messages: [
          msg(ESCROW, escrowV5.encodeFunctionData("fund", [FUSD, d(1)])),
          msg(ESCROW, escrowV5.encodeFunctionData("fundMany", [FUSD, [d(2), d(3)]])),
          msg(ESCROW, escrowV5.encodeFunctionData("refund", [salt(7)])),
          // Another contract's call is not a payment.
          msg(FUSD, escrowV5.encodeFunctionData("fund", [FUSD, d(4)])),
        ],
      },
    },
  };
  assert.deepEqual(fundedSalts(tx), [salt(1), salt(2), salt(3)]);
  assert.match(paymentId("0x2F3AF6B4BAccf904Ea23F2600f8f1E10b221F6Ec", salt(1)), /^0x[0-9a-f]{64}$/);
});

test("the exit page never calls Clainova's server", async () => {
  await assert.rejects(dianaApi("/api/payments", {}), /exit page does not use/);
  await assert.rejects(dianaApi("/api/native/quote/1"), /exit page does not use/);
});
