import test from "node:test";
import assert from "node:assert/strict";
import { summariseLog, ATTACK_LOG_PAGE } from "../server/bait.mjs";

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
