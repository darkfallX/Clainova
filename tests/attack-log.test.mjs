import test from "node:test";
import assert from "node:assert/strict";
import { summariseLog, ATTACK_LOG_PAGE } from "../server/bait.mjs";
import { createSameKey } from "../server/samekey.mjs";
import { Transaction } from "ethers";

const line = (at, refused, extra = {}) =>
  JSON.stringify({
    at,
    wallet: "0x53991425b9E75CAf3Aa86251ABBCA00755968d04",
    unchanged: true,
    results: refused.map((r, i) => ({ attack: "attack " + i, refused: r, reason: "Diana said so" })),
    runner: "github-actions/1",
    ...extra,
  });

test("the public log counts every round and attack since it began", () => {
  const text = [line(100, [true, true]), line(200, [true, null]), "", line(300, [true, true], { runner: "local" })].join("\n");
  const s = summariseLog(text);
  assert.equal(s.since, 100);
  assert.equal(s.last, 300);
  assert.equal(s.rounds, 3);
  assert.equal(s.attempts, 6);
  assert.equal(s.refused, 5);
  assert.equal(s.accepted, 0);
  assert.equal(s.unanswered, 1);
  assert.equal(s.balanceChanged, 0);
  assert.equal(s.page, ATTACK_LOG_PAGE);
  // Newest first, and who ran it in plain words.
  assert.deepEqual(
    s.recent.map((r) => [r.at, r.refused, r.runner]),
    [
      [300, 2, "local run"],
      [200, 1, "GitHub Actions"],
      [100, 2, "GitHub Actions"],
    ],
  );
});

test("an accepted attack or a moved balance is counted, never hidden", () => {
  const s = summariseLog([line(1, [true, false]), line(2, [true], { unchanged: false })].join("\n"));
  assert.equal(s.accepted, 1);
  assert.equal(s.balanceChanged, 1);
});

test("a broken line is skipped and an empty log gives nothing", () => {
  assert.equal(summariseLog(""), null);
  assert.equal(summariseLog("not json\n{}\n"), null);
  assert.equal(summariseLog("garbage\n" + line(5, [true])).rounds, 1);
});

test("the same key on Ethereum Sepolia: counted beside Diana's answers in the same round", () => {
  const eth = (accepted, extra = {}) => ({ ethereum: { chain: "Ethereum Sepolia", accepted, hash: "0x" + "ab".repeat(32), block: 9000001, ...extra } });
  const s = summariseLog(
    [
      line(100, [true, true], { ethereum: { skipped: "No test ETH for gas yet" } }),
      line(200, [true, true, true], eth(true)),
      line(300, [true, true, true, true, true, true], eth(true, { block: 9000002 })),
    ].join("\n"),
  );
  assert.equal(s.sameKey.rounds, 2, "an unfunded round is not counted");
  assert.equal(s.sameKey.accepted, 2);
  assert.deepEqual(
    [s.sameKey.last.block, s.sameKey.last.accepted, s.sameKey.last.dianaRefused, s.sameKey.last.dianaAttacks],
    [9000002, true, 6, 6],
  );
  assert.equal(summariseLog(line(1, [true])).sameKey, null, "no Ethereum rounds, no section");
});

test("the Sepolia attempt waits for gas, then sends 0 ETH from the account to itself", async () => {
  const sent = [];
  let balance = 0n;
  const provider = {
    getBalance: async () => balance,
    getFeeData: async () => ({ maxFeePerGas: 2000000000n, maxPriorityFeePerGas: 1000000000n }),
    getNetwork: async () => ({ chainId: 11155111n }),
    estimateGas: async () => 21000n,
    getTransactionCount: async () => 0,
    broadcastTransaction: async (raw) => {
      sent.push(raw);
      return { hash: "0x" + "cd".repeat(32), wait: async () => ({ status: 1, blockNumber: 77 }) };
    },
  };
  const key = "0x" + "42".repeat(32);
  const same = createSameKey({ privateKey: key, provider, clock: () => 5 });
  const unfunded = await same.round();
  assert.match(unfunded.skipped, /No test ETH/);
  assert.equal(sent.length, 0);
  balance = 10n ** 16n;
  const r = await same.round();
  assert.equal(sent.length, 1);
  // What Ethereum was asked to accept: a transfer signed with the key alone,
  // of nothing, from the account to itself, on Sepolia.
  const tx = Transaction.from(sent[0]);
  assert.equal(tx.from, same.address);
  assert.equal(tx.to, same.address);
  assert.equal(tx.value, 0n);
  assert.equal(tx.chainId, 11155111n);
  assert.equal(r.accepted, true);
  assert.equal(r.block, 77);
});
