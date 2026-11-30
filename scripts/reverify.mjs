// Re-checks everything Clainova claims against Diana, read-only: no keys, no
// transactions, nothing to trust but the chain and this repository.
//
//   node scripts/reverify.mjs            prints every check
//   node scripts/reverify.mjs --save     also writes submission/reverify.json
//
// 1. Every transaction recorded in submission/*.json succeeded on Diana, and
//    each native one says whether it carries an ML-DSA-87 (hybrid) signature.
// 2. Every recorded contract still has the recorded code, and the contracts
//    built from this repository's source equal what is deployed (immutable
//    slots aside, which hold addresses set at deployment).
// 3. V5, the live escrow, holds exactly what it owes in every asset and uses
//    the two verifier keys on record.
// 4. pqcVerify (0x0a01) answers a set of valid and broken ML-DSA-87 signatures
//    the way FIPS 204 says it must, and pqcKeyStatus (0x0a02) reports the bait
//    wallets' keys.
// 5. The public bait wallets still hold their test fUSD, and the hourly attack
//    log on GitHub has no accepted attack.
import fs from "node:fs";
import { AbiCoder, Contract, Interface, JsonRpcProvider, getAddress, keccak256 } from "ethers";
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { PUBLIC_ENDPOINTS, RestClient, getTx } from "@qorechain/sdk";
import { compile } from "./compile.mjs";
import { summariseLog, ATTACK_LOG } from "../server/bait.mjs";
import { FEST } from "../server/common.mjs";

const REST = PUBLIC_ENDPOINTS.testnet.rest;
const rest = new RestClient(REST, { timeoutMs: 20000 });
const rpc = new JsonRpcProvider("https://evm-testnet.qore.host", 9800, { staticNetwork: true });
const save = process.argv.includes("--save");
const results = [];
let section = "";

function check(ok, text, detail) {
  results.push({ section, ok: !!ok, text, ...(detail ? { detail } : {}) });
  console.log((ok ? "ok    " : "FAIL  ") + text + (detail && !ok ? "  (" + detail + ")" : ""));
}
function heading(name) {
  section = name;
  console.log("\n" + name);
}
// Diana's public endpoints are sometimes slow: retry a read before failing it.
async function retry(read, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

// ------------------------------------------------------------ 1. transactions
const HASH = /^(0x[0-9a-fA-F]{64}|[0-9A-F]{64})$/;
// Fields that hold a 32-byte value that is not a transaction.
const NOT_TX = /(^|\.)(id|paymentId|payment|blockHash)$|Keccak256|verifierKeys(\.\d+)?$/;
function transactions(file) {
  const found = [];
  (function walk(v, path, label) {
    if (typeof v === "string" && HASH.test(v) && !NOT_TX.test(path.join("."))) found.push({ hash: v, path: path.join("."), label });
    else if (v && typeof v === "object") {
      const here = v.name || v.label || label;
      for (const k of Object.keys(v)) walk(v[k], path.concat(k), here);
    }
  })(JSON.parse(fs.readFileSync(file, "utf8")), [], "");
  return found;
}
const hybrid = (tx) =>
  [...(tx?.body?.extension_options || []), ...(tx?.body?.non_critical_extension_options || [])].some((x) => /PQC/i.test(x["@type"]));

const files = fs.readdirSync("submission").filter((f) => /^(diana|live-check|pilot|qorex).*\.json$/.test(f)).sort();
const seen = new Set();
const tally = { evm: 0, native: 0, hybridSigned: 0, messageTypes: {} };
for (const f of files) {
  heading("Transactions in submission/" + f);
  for (const t of transactions("submission/" + f)) {
    const key = t.hash.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const where = t.path + (t.label ? " · " + t.label.slice(0, 60) : "");
    try {
      if (t.hash.startsWith("0x")) {
        const receipt = await retry(() => rpc.getTransactionReceipt(t.hash));
        if (receipt) {
          tally.evm++;
          check(receipt.status === 1, "EVM " + t.hash.slice(0, 12) + "… succeeded in block " + receipt.blockNumber + " — " + where);
          continue;
        }
      }
      const { tx, tx_response: out } = await retry(() => getTx(rest, t.hash.replace(/^0x/, "").toUpperCase()));
      tally.native++;
      const pq = hybrid(tx);
      if (pq) tally.hybridSigned++;
      const types = (tx?.body?.messages || []).map((m) => m["@type"].split(".").pop());
      for (const ty of types) tally.messageTypes[ty] = (tally.messageTypes[ty] || 0) + 1;
      check(
        Number(out?.code) === 0,
        "native " + t.hash.slice(0, 10) + "… succeeded in block " + out?.height + " (" + types.join(", ") + (pq ? ", ML-DSA-87 hybrid-signed" : "") + ") — " + where,
        out?.raw_log,
      );
    } catch (err) {
      check(false, "found on Diana: " + t.hash.slice(0, 12) + "… — " + where, err.message.slice(0, 120));
    }
  }
}

// ------------------------------------------------------------ 2. code
heading("Deployed code");
const records = [
  ["diana-deployment.json", "v1"],
  ["diana-deployment-v2.json", "v2", "contracts/ClainovaClaims.sol", "ClainovaClaims"],
  ["diana-deployment-v3.json", "v3", "contracts/ClainovaClaimsV3.sol", "ClainovaClaimsV3"],
  ["diana-deployment-v4.json", "V4", "contracts/ClainovaClaimsV4.sol", "ClainovaClaimsV4"],
  ["diana-deployment-v5.json", "V5", "contracts/ClainovaClaimsV5.sol", "ClainovaClaimsV5"],
];
const blank = (hex, refs) => {
  const h = hex.replace(/^0x/, "").toLowerCase().split("");
  for (const list of Object.values(refs || {})) for (const { start, length } of list) for (let i = start * 2; i < (start + length) * 2; i++) h[i] = "0";
  return h.join("");
};
async function sameAsSource(address, file, name, label) {
  const deployed = await retry(() => rpc.getCode(address));
  // Git stores the source with LF line endings; a contract deployed from a
  // Windows checkout was compiled from CRLF. Only the metadata hash differs.
  for (const [eol, how] of [["lf", "as git stores it"], ["crlf", "with Windows line endings"]]) {
    const built = compile([file], { eol })[name];
    const refs = built.evm.deployedBytecode.immutableReferences;
    if (blank(deployed, refs) === blank(built.evm.deployedBytecode.object, refs)) {
      const slots = Object.values(refs || {}).flat().length;
      return check(true, label + " at " + address + " equals a fresh build of " + file + ", " + how + (slots ? " (" + slots + " immutable slots set at deployment aside)" : ""));
    }
  }
  check(false, label + " at " + address + " equals a fresh build of " + file);
}
for (const [f, label, source, name] of records) {
  const r = JSON.parse(fs.readFileSync("submission/" + f, "utf8"));
  const code = await retry(() => rpc.getCode(r.address));
  check(keccak256(code) === r.runtimeCodeKeccak256, label + " at " + r.address + " still has the recorded code " + r.runtimeCodeKeccak256.slice(0, 12) + "…");
  // v2's source file has not changed since; V3 to V5 each have their own file.
  if (source) await sameAsSource(r.address, source, name, label);
}
const pocket = JSON.parse(fs.readFileSync("submission/diana-pocket.json", "utf8"));
check(keccak256(await retry(() => rpc.getCode(pocket.factory))) === pocket.deployment.runtimeCodeKeccak256, "Vault factory at " + pocket.factory + " still has the recorded code");
await sameAsSource(pocket.factory, "contracts/ClainovaPocket.sol", "ClainovaPocketFactory", "Vault factory (ClainovaPocketFactory)");
await sameAsSource(pocket.implementation, "contracts/ClainovaPocket.sol", "ClainovaPocket", "Vault implementation (ClainovaPocket)");
const factory = new Contract(pocket.factory, ["function implementation() view returns(address)", "function token() view returns(address)"], rpc);
check(getAddress(await retry(() => factory.implementation())) === getAddress(pocket.implementation), "the Vault factory clones the recorded implementation");

// ------------------------------------------------------------ 3. the live escrow
heading("V5, the live escrow");
const v5 = JSON.parse(fs.readFileSync("submission/diana-deployment-v5.json", "utf8"));
const escrow = new Contract(
  v5.address,
  [
    "function assets() view returns(address[])",
    "function held(address) view returns(uint256)",
    "function threshold() view returns(uint8)",
    "function verifierCount() view returns(uint256)",
    "function verifierKey(uint256) view returns(bytes)",
    "function frozen() view returns(bool)",
  ],
  rpc,
);
const erc20 = new Interface(["function balanceOf(address) view returns(uint256)"]);
check(Number(await retry(() => escrow.threshold())) === v5.threshold, "needs " + v5.threshold + " verifier signatures on every claim");
const count = Number(await retry(() => escrow.verifierCount()));
check(count === v5.verifierKeysKeccak256.length, count + " verifier keys");
for (let i = 0; i < count; i++)
  check(keccak256(await retry(() => escrow.verifierKey(i))) === v5.verifierKeysKeccak256[i], "verifier key " + i + " is the one on record");
check((await retry(() => escrow.frozen())) === false, "claims are not frozen");
const assets = [...(await retry(() => escrow.assets())), "0x0000000000000000000000000000000000000000"];
for (const a of assets) {
  const owed = await retry(() => escrow.held(a));
  const balance =
    a === "0x0000000000000000000000000000000000000000"
      ? await retry(() => rpc.getBalance(v5.address))
      : BigInt(await retry(() => rpc.call({ to: a, data: erc20.encodeFunctionData("balanceOf", [v5.address]) })));
  check(balance >= owed, "holds at least what it owes in " + (a === assets.at(-1) ? "native QOR" : a.slice(0, 10) + "…") + ": owes " + owed + ", holds " + balance);
}

// ------------------------------------------------------------ 4. precompiles
heading("pqcVerify (0x0a01) against FIPS 204 cases");
const verify = new Contract("0x0000000000000000000000000000000000000a01", ["function pqcVerify(bytes,bytes,bytes) view returns(bool)"], rpc);
// A fixed seed, so anyone re-running this sees the same keys and messages.
const seed = (n) => Uint8Array.from({ length: 32 }, (_, i) => (i * 31 + n) & 255);
const A = ml_dsa87.keygen(seed(1)),
  B = ml_dsa87.keygen(seed(2));
const msg = new TextEncoder().encode("Clainova re-check: pqcVerify must accept only this exact message");
const sig = ml_dsa87.sign(msg, A.secretKey, { extraEntropy: false });
const flip = (bytes, i) => {
  const c = Uint8Array.from(bytes);
  c[i] ^= 1;
  return c;
};
const empty = new Uint8Array(0);
const long = Uint8Array.from({ length: 10000 }, (_, i) => i & 255);
const cases = [
  ["a valid signature", A.publicKey, sig, msg, true],
  ["a valid signature made with fresh randomness (hedged signing)", A.publicKey, ml_dsa87.sign(msg, A.secretKey), msg, true],
  ["a valid signature over an empty message", A.publicKey, ml_dsa87.sign(empty, A.secretKey, { extraEntropy: false }), empty, true],
  ["a valid signature over a 10,000-byte message", A.publicKey, ml_dsa87.sign(long, A.secretKey, { extraEntropy: false }), long, true],
  ["the first byte of the signature flipped", A.publicKey, flip(sig, 0), msg, false],
  ["the last byte of the signature flipped", A.publicKey, flip(sig, sig.length - 1), msg, false],
  ["one bit of the message flipped", A.publicKey, sig, flip(msg, 7), false],
  ["another key's public key", B.publicKey, sig, msg, false],
  ["a signature with a non-empty FIPS 204 context", A.publicKey, ml_dsa87.sign(msg, A.secretKey, { context: new Uint8Array([1, 2, 3]), extraEntropy: false }), msg, false],
  ["a signature one byte short", A.publicKey, sig.slice(0, -1), msg, false],
  ["a signature one byte long", A.publicKey, Uint8Array.from([...sig, 0]), msg, false],
  ["an all-zero signature", A.publicKey, new Uint8Array(sig.length), msg, false],
  ["a public key one byte short", A.publicKey.slice(0, -1), sig, msg, false],
  ["an all-zero public key", new Uint8Array(A.publicKey.length), sig, msg, false],
];
for (const [what, key, s, m, expected] of cases) {
  let answer;
  try {
    answer = await retry(() => verify.pqcVerify(key, s, m), 3);
  } catch {
    answer = "reverted";
  }
  // A malformed input may revert instead of returning false: both refuse it.
  const refused = answer === false || answer === "reverted";
  check(expected ? answer === true : refused, what + ": " + (expected ? "accepted" : "refused") + " (Diana answered " + answer + ")");
}
// Check our local reference agrees, so a pass means Diana matches FIPS 204, not just us.
check(cases.every(([, key, s, m, expected]) => {
  try {
    return ml_dsa87.verify(s, m, key) === expected;
  } catch {
    return expected === false;
  }
}), "the noble FIPS 204 reference gives the same answers for all " + cases.length + " cases");

heading("pqcKeyStatus (0x0a02) and the public bait wallets");
const status = new Contract("0x0000000000000000000000000000000000000a02", ["function pqcKeyStatus(address) view returns(bool,uint8,bytes,bool)"], rpc);
const bait = JSON.parse(fs.readFileSync("server/bait-wallets.json", "utf8")).wallets;
for (const w of bait) {
  const [active, algorithm, key, proven] = await retry(() => status.pqcKeyStatus(w.address));
  check(active && Number(algorithm) === 1 && proven && (key.length - 2) / 2 === 2592, short(w.address) + " has an active, possession-proven ML-DSA-87 key (2,592 bytes)");
  const fusd = BigInt(await retry(() => rpc.call({ to: FEST, data: erc20.encodeFunctionData("balanceOf", [w.address]) })));
  check(fusd >= 1000000n, short(w.address) + " still holds its 1 test fUSD although its secp256k1 key is public (holds " + Number(fusd) / 1e6 + ")");
}
const [stranger] = await retry(() => status.pqcKeyStatus("0x000000000000000000000000000000000000dEaD"));
check(stranger === false, "an address that never registered a key reports none");

heading("The hourly attack log on GitHub");
try {
  const log = summariseLog(await retry(() => fetch(ATTACK_LOG, { signal: AbortSignal.timeout(15000) }).then((r) => r.text())));
  check(log && log.rounds > 0, (log?.rounds ?? 0) + " rounds and " + (log?.attempts ?? 0) + " attacks recorded since " + (log ? new Date(log.since * 1000).toISOString().slice(0, 16) + "Z" : "—"));
  check(log && log.accepted === 0, "none of them was accepted by Diana");
  check(log && log.balanceChanged === 0, "no round ended with a bait wallet's balance changed");
} catch (err) {
  check(false, "the attack log could be read", err.message);
}

function short(a) {
  return a.slice(0, 8) + "…" + a.slice(-6);
}

rpc.destroy();
const passed = results.filter((r) => r.ok).length,
  failed = results.length - passed;
console.log("\n" + passed + " checks passed, " + failed + " failed.");
console.log(
  tally.evm + " EVM and " + tally.native + " native transactions re-read; " + tally.hybridSigned + " of the native ones carry an ML-DSA-87 hybrid signature.",
);
if (save) {
  const sections = {};
  for (const r of results) {
    sections[r.section] ||= { passed: 0, failed: 0 };
    sections[r.section][r.ok ? "passed" : "failed"]++;
  }
  fs.writeFileSync(
    "submission/reverify.json",
    JSON.stringify(
      {
        at: new Date().toISOString(),
        command: "node scripts/reverify.mjs",
        endpoints: { rest: REST, evm: "https://evm-testnet.qore.host" },
        passed,
        failed,
        transactions: { ...tally, total: tally.evm + tally.native },
        sections,
        failures: results.filter((r) => !r.ok),
      },
      null,
      2,
    ) + "\n",
  );
  console.log("Saved submission/reverify.json");
}
process.exitCode = failed ? 1 : 0;
