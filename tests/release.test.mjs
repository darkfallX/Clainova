import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mldsa87 } from "@qorechain/pqc";
import { checkRelease, filesAtCommit, releaseMessage, signRelease } from "../scripts/release.mjs";

const keys = mldsa87.keygen(new Uint8Array(32).fill(7));
const other = mldsa87.keygen(new Uint8Array(32).fill(8));
const files = [
  ["web/app.js", "a".repeat(64)],
  ["contracts/ClainovaClaimsV4.sol", "b".repeat(64)],
];

test("a signed release verifies, and lists its files in a fixed order", () => {
  const release = signRelease({ name: "t", commit: "c".repeat(40), files }, keys.secretKey, keys.publicKey);
  assert.deepEqual(release.files.map(([f]) => f), ["contracts/ClainovaClaimsV4.sol", "web/app.js"]);
  assert.equal(Buffer.from(release.signature, "hex").length, 4627);
  assert.deepEqual(checkRelease(release, keys.publicKey, new Map(files)), []);
  assert.match(new TextDecoder().decode(releaseMessage(release)), /^Clainova release v1\nname t\ncommit c{40}\nb{64} {2}contracts/);
});

test("a changed file, a missing file, an edited list or another key is refused", () => {
  const release = signRelease({ name: "t", commit: "c".repeat(40), files }, keys.secretKey, keys.publicKey);
  assert.deepEqual(checkRelease(release, keys.publicKey, new Map([["web/app.js", "d".repeat(64)]])), [
    "missing: contracts/ClainovaClaimsV4.sol",
    "changed: web/app.js",
  ]);
  const edited = { ...release, files: [...release.files, ["server/evil.mjs", "e".repeat(64)]] };
  assert.deepEqual(checkRelease(edited, keys.publicKey), ["signature does not match"]);
  const moved = { ...release, commit: "f".repeat(40) };
  assert.deepEqual(checkRelease(moved, keys.publicKey), ["signature does not match"]);
  assert.deepEqual(checkRelease(release, other.publicKey), ["signed by another key"]);
});

test("reads each file of a commit from git with its SHA-256", () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"]).toString().trim();
  const list = new Map(filesAtCommit(head));
  const expected = execFileSync("git", ["show", head + ":package.json"]);
  const digest = (b) => createHash("sha256").update(b).digest("hex");
  assert.ok(list.size > 50);
  assert.ok(list.has("contracts/ClainovaClaimsV4.sol"));
  assert.equal(list.get("package.json"), digest(expected));
});
