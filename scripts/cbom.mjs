// Writes docs/cbom.json: a CycloneDX 1.6 inventory of Clainova's cryptography,
// made by QoreChain's own QoreScan. It scans the contracts, reads the
// post-quantum key status of our accounts live on Diana, and checks the public
// site's TLS. Rerun after changing a contract: tests/cbom.test.mjs fails until
// the inventory matches the source again.
//   node scripts/cbom.mjs
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const bin = createRequire(import.meta.url).resolve("@qorechain/qorescan/bin/qorescan.js");
const accounts = [
  "qor19ua0dd96enusf63r7fsqlrc7zzezrahvg6h2hy", // deployer and sponsor
  "qor1m5nxqeu36kud3d6gg8g3spxjrstzyhqw2xuw22", // organiser for the outside test
  "qor12wv3gfdeuaw27w4gvfg6h09qqa2edrgyqksv4t", // a try-to-steal wallet
];
execFileSync(
  process.execPath,
  [bin, "scan", "--name", "Clainova", "--solidity", "contracts", "--network", "testnet",
    ...accounts.flatMap((a) => ["--address", a]), "--tls", "clainova.onrender.com:443", "--out", "docs/cbom.json"],
  { stdio: "inherit" },
);
console.log("Wrote docs/cbom.json");
