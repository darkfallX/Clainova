// ML-DSA-87 signed releases. A release lists the SHA-256 of every file in one
// commit and signs that list with the offline release key.
//   node scripts/release.mjs verify releases/<name>.json            check against git
//   node scripts/release.mjs verify releases/<name>.json --dir <d>  check an unpacked download
//   node scripts/release.mjs sign <name> [commit]                   needs .data/release-key.seed
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { mldsa87 } from "@qorechain/pqc";

export const KEY_FILE = "releases/release-key.pub";
const SEED_FILE = ".data/release-key.seed";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const unhex = (text) => new Uint8Array(Buffer.from(text.trim().replace(/^0x/, ""), "hex"));

/** The exact bytes the release key signs. */
export function releaseMessage({ name, commit, files }) {
  const lines = files.map(([file, digest]) => digest + "  " + file);
  return new TextEncoder().encode(["Clainova release v1", "name " + name, "commit " + commit, ...lines, ""].join("\n"));
}

export const fingerprint = (publicKey) => sha256(publicKey);

export function signRelease({ name, commit, files }, secretKey, publicKey) {
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const release = { name, commit, files: sorted };
  return {
    ...release,
    signedBy: fingerprint(publicKey),
    signature: hex(mldsa87.sign(secretKey, releaseMessage(release))),
  };
}

/** Problems with a release, or an empty list. `actual` maps path to SHA-256. */
export function checkRelease(release, publicKey, actual) {
  const problems = [];
  if (release.signedBy !== fingerprint(publicKey)) problems.push("signed by another key");
  else if (!mldsa87.verify(publicKey, releaseMessage(release), unhex(release.signature))) problems.push("signature does not match");
  if (actual) {
    for (const [file, digest] of release.files) {
      if (!actual.has(file)) problems.push("missing: " + file);
      else if (actual.get(file) !== digest) problems.push("changed: " + file);
    }
  }
  return problems;
}

/** Every file in a commit with its SHA-256, read straight from git. */
export function filesAtCommit(commit, cwd = ".") {
  const tree = execFileSync("git", ["ls-tree", "-r", "-z", commit], { cwd, maxBuffer: 1 << 26 }).toString("utf8");
  const blobs = tree
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, file] = entry.split("\t");
      const [, type, object] = meta.split(" ");
      return { type, object, file };
    })
    .filter((b) => b.type === "blob");
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd,
    input: blobs.map((b) => b.object).join("\n") + "\n",
    maxBuffer: 1 << 30,
  });
  const files = [];
  let at = 0;
  for (const blob of blobs) {
    const header = out.indexOf(10, at);
    const size = Number(out.subarray(at, header).toString().split(" ")[2]);
    files.push([blob.file, sha256(out.subarray(header + 1, header + 1 + size))]);
    at = header + 1 + size + 1;
  }
  return files;
}

/** SHA-256 of each listed file inside an unpacked download. */
export function filesInDir(dir, list) {
  const actual = new Map();
  for (const [file] of list) {
    const full = path.join(dir, file);
    if (fs.existsSync(full)) actual.set(file, sha256(fs.readFileSync(full)));
  }
  return actual;
}

function main([command, target, ...rest]) {
  if (command === "sign") {
    const seed = unhex(fs.readFileSync(SEED_FILE, "utf8"));
    const { publicKey, secretKey } = mldsa87.keygen(seed);
    const commit = execFileSync("git", ["rev-parse", rest[0] || "HEAD"]).toString().trim();
    if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, hex(publicKey) + "\n");
    if (fs.readFileSync(KEY_FILE, "utf8").trim() !== hex(publicKey)) throw Error("The seed does not match " + KEY_FILE);
    const release = signRelease({ name: target, commit, files: filesAtCommit(commit) }, secretKey, publicKey);
    const out = "releases/" + target + ".json";
    fs.writeFileSync(out, JSON.stringify(release, null, 1) + "\n");
    console.log(JSON.stringify({ wrote: out, commit, files: release.files.length, signedBy: release.signedBy }));
    return;
  }
  if (command === "verify") {
    const release = JSON.parse(fs.readFileSync(target, "utf8"));
    const publicKey = unhex(fs.readFileSync(KEY_FILE, "utf8"));
    const dir = rest[0] === "--dir" ? rest[1] : null;
    const actual = dir ? filesInDir(dir, release.files) : new Map(filesAtCommit(release.commit));
    const problems = checkRelease(release, publicKey, actual);
    console.log(
      JSON.stringify({
        release: release.name,
        commit: release.commit,
        files: release.files.length,
        signedBy: release.signedBy,
        checked: dir ? "folder " + dir : "git commit",
        valid: problems.length === 0,
        problems: problems.slice(0, 20),
      }),
    );
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  throw Error("Use: sign <name> [commit] | verify <release.json> [--dir <folder>]");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main(process.argv.slice(2));
