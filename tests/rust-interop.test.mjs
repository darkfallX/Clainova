// Cross-checks the Rust pieces in rust/ against the JavaScript the app uses.
//  (a) the Rust verifier derives the same ML-DSA-87 public key as @qorechain/pqc
//      from the same seed. Needs a built binary, so it skips when there is none
//      (CI has no Rust toolchain).
//  (b) the committed web/mldsa87-verify.wasm accepts real @qorechain/pqc
//      signatures and refuses tampered ones. Needs no Rust at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mldsa87 } from "@qorechain/pqc";
import { AbiCoder, getAddress, getBytes, hexlify, id } from "ethers";
import { loadWasmVerifier, wasmVerify } from "../web/wasm-verify.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const exe = process.platform === "win32" ? "clainova-verifier.exe" : "clainova-verifier";
const binary = ["release", "debug"]
  .map((profile) => path.join(root, "rust", "target", profile, exe))
  .find((file) => existsSync(file));

test(
  "Rust verifier derives the same ML-DSA-87 public key as @qorechain/pqc",
  { skip: binary ? false : "no built Rust verifier (run `cargo build --release` in rust/ to include this check)" },
  () => {
    for (let i = 0; i < 3; i++) {
      const seed = randomBytes(32);
      // Only this child process sees the throwaway seed; nothing else is inherited.
      const out = execFileSync(binary, ["--public-key"], {
        env: { VERIFIER_SEED: seed.toString("hex"), SYSTEMROOT: process.env.SYSTEMROOT ?? "" },
        encoding: "utf8",
      }).trim();
      assert.equal(out, hexlify(mldsa87.keygen(seed).publicKey));
    }
  },
);

test("web/mldsa87-verify.wasm checks @qorechain/pqc signatures", async () => {
  const wasm = readFileSync(path.join(root, "web", "mldsa87-verify.wasm"));
  await loadWasmVerifier(wasm);

  const { publicKey, secretKey } = mldsa87.keygen(randomBytes(32));
  const other = mldsa87.keygen(randomBytes(32)).publicKey;
  // A real V4 attestation message, built the way server/common.mjs builds it.
  const message = AbiCoder.defaultAbiCoder().encode(
    ["bytes32", "uint256", "address", "bytes32", "address", "uint64"],
    [
      id("Clainova/collect/v4"),
      9800,
      getAddress("0x5fbdb2315678afecb367f032d93f642f64180aa3"),
      hexlify(randomBytes(32)),
      getAddress("0x70997970c51812dc3a010c7d01b50e0d17dc79c8"),
      Math.floor(Date.now() / 1000) + 300,
    ],
  );
  const msg = getBytes(message);
  const signature = mldsa87.sign(secretKey, msg);
  const hedged = mldsa87.sign(secretKey, msg, { hedged: true });

  assert.equal(await wasmVerify(publicKey, msg, signature), true, "valid signature");
  assert.equal(await wasmVerify(publicKey, msg, hedged), true, "valid hedged signature");

  const flipped = signature.slice();
  flipped[1234] ^= 0x01;
  assert.equal(await wasmVerify(publicKey, msg, flipped), false, "one bit flipped");
  assert.equal(await wasmVerify(other, msg, signature), false, "another key");
  const wrong = msg.slice();
  wrong[wrong.length - 1] ^= 0x01;
  assert.equal(await wasmVerify(publicKey, wrong, signature), false, "wrong message");

  // Malformed input is "not valid", never an exception.
  assert.equal(await wasmVerify(publicKey.slice(1), msg, signature), false, "short key");
  assert.equal(await wasmVerify(publicKey, msg, signature.slice(1)), false, "short signature");
  assert.equal(await wasmVerify("0x00", msg, signature), false, "not bytes");

  // An empty message works too, and the instance survives many calls.
  const empty = new Uint8Array(0);
  assert.equal(await wasmVerify(publicKey, empty, mldsa87.sign(secretKey, empty)), true, "empty message");
  for (let i = 0; i < 20; i++) assert.equal(await wasmVerify(publicKey, msg, signature), true);
});
