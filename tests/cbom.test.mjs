// docs/cbom.json must describe the contracts as they are. Every place QoreScan
// found cryptography in a contract must still hold it, so changing a contract
// without rerunning `node scripts/cbom.mjs` fails here. Runs offline.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const cbom = JSON.parse(fs.readFileSync("docs/cbom.json", "utf8"));
const lines = (file) => fs.readFileSync("contracts/" + file, "utf8").split(/\r?\n/);

test("the inventory is a CycloneDX 1.6 CBOM made by QoreScan", () => {
  assert.equal(cbom.bomFormat, "CycloneDX");
  assert.equal(cbom.specVersion, "1.6");
  assert.equal(cbom.metadata.component.name, "Clainova");
  assert.ok(cbom.metadata.tools.components.some((t) => t.name === "qorescan"));
});

test("it lists the post-quantum algorithms Clainova relies on", () => {
  const names = cbom.components.map((c) => c.name);
  for (const name of ["ML-DSA-87", "ML-KEM-1024", "Keccak-256"]) assert.ok(names.includes(name), name);
});

test("every contract finding still matches the source", () => {
  let checked = 0;
  for (const c of cbom.components)
    for (const o of c.evidence?.occurrences || []) {
      if (!o.location?.endsWith(".sol")) continue;
      // QoreScan also finds a precompile by its address, e.g. address(0x0a01).
      const forms = [o.symbol, { pqcVerify: "0x0a01", pqcKeyStatus: "0x0a02" }[o.symbol]].filter(Boolean);
      const line = (lines(o.location)[o.line - 1] || "").toLowerCase();
      assert.ok(forms.some((f) => line.includes(f.toLowerCase())), `${o.location}:${o.line} no longer has ${o.symbol}; rerun node scripts/cbom.mjs`);
      checked++;
    }
  assert.ok(checked > 0);
});

test("the live contract's signature checks are all post-quantum", () => {
  const mldsa = cbom.components.find((c) => c.name === "ML-DSA-87");
  for (const file of ["ClainovaClaimsV3.sol", "ClainovaClaimsV4.sol"]) {
    const found = mldsa.evidence.occurrences.filter((o) => o.location === file).map((o) => o.symbol);
    assert.ok(found.includes("pqcVerify") && found.includes("pqcKeyStatus"), file);
  }
  for (const file of fs.readdirSync("contracts").filter((f) => f.endsWith(".sol")))
    assert.ok(!/ecrecover/.test(fs.readFileSync("contracts/" + file, "utf8")), file + " uses ecrecover");
});
