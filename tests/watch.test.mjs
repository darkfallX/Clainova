import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Interface, zeroPadValue } from "ethers";
import { qorAddress } from "../web/native.js";
import { createWatch, fundedIn, paymentId } from "../server/watch.mjs";

const { abi } = JSON.parse(fs.readFileSync("dist/contract-v4.json", "utf8"));
const iface = new Interface(abi);
const ESCROW = "0x014f92c539d57D36d7F3676a93354EB5670B934B";
const SENDER = "0x2F3AF6B4BAccf904Ea23F2600f8f1E10b221F6Ec";
const salt = (n) => zeroPadValue("0x" + n.toString(16).padStart(2, "0"), 32);
const commit = salt(99);
const token = new Interface(["function approve(address,uint256)"]);
const call = (name, args, target = ESCROW, abiFor = iface) => ({
  "@type": "/qorechain.crossvm.v1.MsgCrossVMCall",
  sender: qorAddress(SENDER),
  target_contract: target,
  payload: Buffer.from(abiFor.encodeFunctionData(name, args).slice(2), "hex").toString("base64"),
});
const tx = (messages, executed = messages.map((_, i) => i), code = 0) => ({
  code,
  tx: { body: { messages } },
  events: executed.map((i) => ({ type: "crossvm_response", attributes: [{ key: "msg_index", value: String(i) }, { key: "status", value: "executed" }] })),
});

test("finds payments funded by fund and fundMany through cross-VM calls", () => {
  const expiry = 2000000000n;
  const t = tx([
    call("approve", [ESCROW, 5n], "0x97143B771D34ddb9130b807b135Ae675A5a963CA", token),
    call("fund", [salt(1), 1000000n, expiry, commit]),
    call("fundMany", [[[salt(2), 1n, expiry, commit], [salt(3), 2n, expiry, commit]]]),
  ]);
  assert.deepEqual(fundedIn(t, ESCROW, iface), [paymentId(SENDER, salt(1)), paymentId(SENDER, salt(2)), paymentId(SENDER, salt(3))]);
});

test("ignores failed transactions, calls Diana did not execute, claims and other contracts", () => {
  const fund = call("fund", [salt(1), 1n, 2000000000n, commit]);
  assert.deepEqual(fundedIn(tx([fund], [], 0), ESCROW, iface), []);
  assert.deepEqual(fundedIn(tx([fund], [0], 5), ESCROW, iface), []);
  assert.deepEqual(fundedIn(tx([{ ...fund, target_contract: SENDER }]), ESCROW, iface), []);
  const claim = call("claim", [salt(1), 1n, commit, [], "0x"]);
  assert.deepEqual(fundedIn(tx([claim]), ESCROW, iface), []);
});

function fakes({ states, balance, logs = [] }) {
  const ids = Object.keys(states);
  const escrow = {
    interface: iface,
    getAddress: async () => ESCROW,
    filters: { Funded: () => "Funded" },
    queryFilter: async (_f, from, to) => logs.filter((l) => l.block >= from && l.block <= to).map((l) => ({ args: [l.id] })),
    payments: async (id) => states[id],
  };
  const fetched = [];
  const watch = createWatch({
    escrow,
    rpc: { getBlockNumber: async () => 30000 },
    fromBlock: 100,
    token: { balanceOf: async () => balance },
    fetchJson: async (url) => {
      fetched.push(url);
      return { tx_responses: [tx([call("fundMany", [ids.slice(0, 2).map((_, i) => [salt(i + 1), 1n, 2000000000n, commit])])])], total: "1" };
    },
    clock: () => 7,
  });
  return { watch, fetched, ids };
}

test("reports exactly covered, extra and short balances from the chain", async () => {
  const a = paymentId(SENDER, salt(1));
  const b = paymentId(SENDER, salt(2));
  const c = "0x" + "cc".repeat(32);
  const states = { [a]: { state: 1n, amount: 4000000n }, [b]: { state: 2n, amount: 1000000n }, [c]: { state: 1n, amount: 500000n } };
  // c was funded on the EVM lane, so only the log search finds it.
  const logs = [{ block: 200, id: c }, { block: 50, id: "0x" + "dd".repeat(32) }];
  const exact = fakes({ states, balance: 4500000n, logs });
  const r = await exact.watch.run();
  assert.deepEqual(
    { ...r },
    { at: 7, block: 30000, escrow: ESCROW, payments: 3, open: 2, collected: 1, refunded: 0, owed: "4500000", balance: "4500000", covered: true, extra: "0" },
  );
  assert.match(exact.fetched[0], /crossvm_request\.target_contract%3D'0x014f92c539d57D36d7F3676a93354EB5670B934B'/);
  assert.equal((await fakes({ states, balance: 4600000n, logs }).watch.run()).extra, "100000");
  const short = await fakes({ states, balance: 4000000n, logs }).watch.run();
  assert.equal(short.covered, false);
  assert.equal(exact.watch.report().checks.length, 1);
});
