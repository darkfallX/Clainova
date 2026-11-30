// Differential test: the same random steps go to ClainovaClaimsV4 on Hardhat
// and to an independent JavaScript model of its rules (tests/model/escrow-v4.mjs).
// After every step the outcome, the refusal reason, every payment record, the
// guardian state and every token balance must be identical. Signatures on the
// contract side are real ML-DSA-87; each step picks valid or broken ones.
const assert = require("node:assert/strict");
const hre = require("hardhat");
const E = require("ethers");

// Skipped inside the mutation check, which reruns the V4 tests once per broken contract.
((process.env.ESCROW_ONLY && process.env.ESCROW_ONLY !== "ClainovaClaimsV4") || process.env.MUTATION ? describe.skip : describe)("Clainova escrow v4 against an independent model", function () {
  this.timeout(1800000);
  // CI runs two short seeds; DIFF_SEEDS=11,23,37 DIFF_STEPS=150 is the long run
  // (450 steps agreed on 30 November 2026).
  const SEEDS = (process.env.DIFF_SEEDS || "11,23").split(",").map(Number);
  const STEPS = Number(process.env.DIFF_STEPS || 60);
  let artifacts, authority, createModel;
  const coder = E.AbiCoder.defaultAbiCoder();
  const addr = (n) => E.getAddress(E.toBeHex(n, 20));

  before(async () => {
    artifacts = await require("./harness.cjs").compiled(["contracts/ClainovaClaimsV4.sol", "tests/contract/Fixtures.sol"]);
    ({ authority } = await import("../../server/network.mjs"));
    ({ createModel } = await import("../model/escrow-v4.mjs"));
  });

  for (const seed of SEEDS)
    it(`agrees with the model on ${STEPS} random steps (seed ${seed})`, async () => {
      await require("./harness.cjs").freshChain();
      const rpc = new E.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
      const signers = await Promise.all([0, 1, 2, 3, 4].map((i) => rpc.getSigner(i)));
      const [sender, , , , stranger] = signers;
      const keyName = ["v0", "v1", "v2"];
      const keys = { v0: authority(E.randomBytes(32)), v1: authority(E.randomBytes(32)), v2: authority(E.randomBytes(32)), guardian: authority(E.randomBytes(32)) };
      const owners = new Map(); // wallet -> its registered ML-DSA key
      async function deploy(name, args = []) {
        const a = artifacts[name];
        const c = await new E.ContractFactory(a.abi, a.evm.bytecode.object, sender).deploy(...args);
        await c.waitForDeployment();
        return c;
      }
      async function inject(name, n) {
        await hre.network.provider.send("hardhat_setCode", [addr(n), "0x" + artifacts[name].evm.deployedBytecode.object]);
        return new E.Contract(addr(n), artifacts[name].abi, sender);
      }
      const check = await inject("VerificationFixture", 2561);
      const registry = await inject("KeyRegistryFixture", 2562);
      const token = await deploy("TokenFixture");
      const escrow = await deploy("ClainovaClaimsV4", [token.target, [keys.v0.publicKey], 1, keys.guardian.publicKey]);
      // Wallets 1..3 have proven keys; 4 (stranger) has none.
      for (const s of signers.slice(1, 4)) {
        const k = authority(E.randomBytes(32));
        owners.set(s.address, k);
        await (await registry.set(s.address, true, 1, k.publicKey, true)).wait();
      }
      const funders = [signers[0], signers[1]];
      const model = createModel({ escrow: escrow.target, keys: ["v0"], threshold: 1 });
      for (const f of funders) {
        await (await token.mint(f.address, 50000000)).wait();
        await (await token.connect(f).approve(escrow.target, E.MaxUint256)).wait();
        model.mint(f.address, 50000000n);
      }

      let rng = seed;
      const rand = (n) => ((rng = (rng * 48271) % 2147483647) % n);
      const pick = (list) => list[rand(list.length)];
      let clock = (await rpc.getBlock("latest")).timestamp + 10;
      const secrets = new Map();
      let salt = 0;
      async function signed(by, bytes) {
        const sig = by.sign(bytes);
        await (await check.allow(by.publicKey, sig, bytes)).wait();
        return sig;
      }
      const garbage = () => E.hexlify(E.randomBytes(4627));
      function reason(e) {
        return String(e?.revert?.args?.[0] || e?.reason || e?.shortMessage || e?.message || "").replace(/^execution reverted:?\s*"?|"$/g, "");
      }
      async function onChain(send) {
        await hre.network.provider.send("evm_setNextBlockTimestamp", [clock]);
        try {
          await (await send()).wait();
          return { ok: true };
        } catch (e) {
          // A refused call still mined nothing; move the clock as if it had.
          return { ok: false, reason: reason(e) };
        }
      }
      const tally = { fund: 0, fundMany: 0, claim: 0, refund: 0, freeze: 0, rotate: 0, refused: 0 };
      for (let step = 0; step < STEPS; step++) {
        clock += 1 + rand(400);
        const ids = [...secrets.keys()];
        const action = ids.length === 0 ? 0 : rand(9);
        let chain, mine, label;
        if (action <= 1) {
          label = "fund";
          const f = pick(funders);
          const s = E.toBeHex(++salt, 32);
          const id = E.keccak256(coder.encode(["address", "bytes32"], [f.address, s]));
          const secret = E.hexlify(E.randomBytes(32));
          // Mostly valid deposits, sometimes a broken one.
          const amount = BigInt(pick([0, 1, 1 + rand(3000000), 1 + rand(3000000), 100000000]));
          const expiry = BigInt(clock + pick([-5, 1, 60, 600, 3000, 30 * 86400, 30 * 86400 + 1]));
          const commit = rand(10) === 0 ? E.ZeroHash : E.keccak256(secret);
          secrets.set(id, secret);
          chain = await onChain(() => escrow.connect(f).fund(s, amount, expiry, commit));
          mine = model.fund(f.address, { id, amount, expiry, secretCommit: commit }, BigInt(clock));
        } else if (action === 2) {
          label = "fundMany";
          const f = pick(funders);
          const n = 1 + rand(4);
          const deposits = [];
          const rows = [];
          for (let i = 0; i < n; i++) {
            const s = E.toBeHex(++salt, 32);
            const id = E.keccak256(coder.encode(["address", "bytes32"], [f.address, s]));
            const secret = E.hexlify(E.randomBytes(32));
            secrets.set(id, secret);
            const amount = BigInt(1 + rand(2000000));
            const expiry = BigInt(clock + 120 + rand(2000));
            deposits.push({ salt: s, amount, expiry, secretCommit: E.keccak256(secret) });
            rows.push({ id, amount, expiry, secretCommit: E.keccak256(secret) });
          }
          if (rand(8) === 0) deposits.push(deposits[0]), rows.push(rows[0]); // a duplicate inside the batch
          chain = await onChain(() => escrow.connect(f).fundMany(deposits));
          mine = model.fundMany(f.address, rows, BigInt(clock));
        } else if (action <= 5) {
          label = "claim";
          const id = pick(ids);
          const caller = pick(signers.slice(1));
          const p = model.payment(id);
          const expiry = p ? Number(p.expiry) : clock + 600;
          const deadline = BigInt(pick([clock + 30, clock + 30, expiry, clock - 1, expiry + 5]));
          const secretOk = rand(6) !== 0;
          const secret = secretOk ? secrets.get(id) : E.hexlify(E.randomBytes(32));
          const ownerKey = owners.get(caller.address);
          const ownKind = rand(7); // 0: another wallet's key, 1: wrong length, else valid
          const recipientBytes = await escrow.recipientMessage(id, caller.address, deadline);
          const otherKey = owners.get(signers[1 + ((signers.slice(1).indexOf(caller) + 1) % 3)].address) || keys.v1;
          const mineSig =
            !ownerKey || ownKind === 0
              ? await signed(otherKey, recipientBytes)
              : ownKind === 1
                ? "0x1234"
                : await signed(ownerKey, recipientBytes);
          const bytes = await escrow.message(id, caller.address, deadline);
          const slots = Number(await escrow.verifierCount());
          const names = [];
          for (let i = 0; i < slots; i++) names.push(E.hexlify(await escrow.verifierKey(i)));
          const attestations = [];
          const valid = [];
          for (let i = 0; i < slots; i++) {
            const kind = rand(6); // 0: empty, 1: garbage, 2: wrong verifier, else valid
            const name = keyName.find((nm) => keys[nm].publicKey === names[i]);
            if (kind === 0) attestations.push("0x"), valid.push(false);
            else if (kind === 1) attestations.push(garbage()), valid.push(false);
            else if (kind === 2) attestations.push(await signed(keys[keyName[(keyName.indexOf(name) + 1) % 3]], bytes)), valid.push(false);
            else attestations.push(await signed(keys[name], bytes)), valid.push(true);
          }
          if (rand(10) === 0) attestations.push("0x"), valid.push(false); // wrong slot count
          chain = await onChain(() => escrow.connect(caller).claim(id, deadline, secret, attestations, mineSig));
          mine = model.claim(
            {
              caller: caller.address,
              id,
              deadline,
              secretMatches: secretOk && !!secrets.get(id),
              keyOk: !!ownerKey,
              ownSignatureValid: !!ownerKey && ownKind > 1,
              attestations: valid,
            },
            BigInt(clock),
          );
        } else if (action <= 7) {
          label = "refund";
          const id = pick(ids);
          const caller = pick([signers[0], signers[1], stranger]);
          if (rand(2) === 0 && model.payment(id)) clock = Math.max(clock, Number(model.payment(id).expiry) - rand(3));
          chain = await onChain(() => escrow.connect(caller).refund(id));
          mine = model.refund(caller.address, id, BigInt(clock));
        } else {
          const nonce = BigInt(pick([Number(model.guardianNonce), Number(model.guardianNonce), Number(model.guardianNonce) + 1]));
          const genuine = rand(5) !== 0;
          if (rand(3) === 0) {
            label = "freeze";
            const m = await escrow.freezeMessage(nonce);
            const sig = genuine ? await signed(keys.guardian, m) : await signed(keys.v0, m);
            chain = await onChain(() => escrow.connect(stranger).freeze(nonce, sig));
            mine = model.freeze({ nonce, signatureValid: genuine });
          } else {
            label = "rotate";
            const size = 1 + rand(3);
            const chosen = [...keyName].sort(() => rand(3) - 1).slice(0, size);
            if (rand(8) === 0) chosen.push(chosen[0]); // duplicate key
            const k = 1 + rand(chosen.length + (rand(6) === 0 ? 1 : 0));
            const list = chosen.map((nm) => keys[nm].publicKey);
            const m = await escrow.rotateMessage(list, k, nonce);
            const sig = genuine ? await signed(keys.guardian, m) : await signed(keys.v1, m);
            chain = await onChain(() => escrow.connect(stranger).rotateVerifiers(list, k, nonce, sig));
            mine = model.rotate({ nonce, signatureValid: genuine }, chosen, k);
          }
        }
        tally[label]++;
        if (!chain.ok) tally.refused++;
        const where = `seed ${seed} step ${step} (${label})`;
        assert.equal(chain.ok, mine.ok, where + ": chain " + JSON.stringify(chain) + " model " + JSON.stringify(mine));
        if (!chain.ok) assert.equal(chain.reason, mine.reason, where + ": refusal reason");
        // Every payment record, the guardian state and every balance.
        for (const id of secrets.keys()) {
          const c = await escrow.payments(id);
          const m = model.payment(id);
          if (!m) {
            assert.equal(Number(c[2]), 0, where + ": a payment the model never opened exists on chain");
            continue;
          }
          assert.deepEqual(
            [c[0], BigInt(c[1]), Number(c[2]), BigInt(c[3]), c[4] === E.ZeroAddress ? null : c[4], c[5]],
            [m.sender, m.expiry, m.state, m.amount, m.recipient, m.secretCommit],
            where + ": payment " + id.slice(0, 10),
          );
        }
        assert.equal(await escrow.frozen(), model.frozen, where + ": frozen");
        assert.equal(await escrow.guardianNonce(), model.guardianNonce, where + ": guardian nonce");
        assert.equal(Number(await escrow.threshold()), model.threshold, where + ": threshold");
        assert.equal(Number(await escrow.verifierCount()), model.verifierCount, where + ": verifier count");
        for (const s of [escrow, ...signers])
          assert.equal(await token.balanceOf(s.target || s.address), model.balance(s.target || s.address), where + ": balance");
      }
      console.log("      seed " + seed + ": " + JSON.stringify(tally));
      // The run must have exercised every kind of step, refusals included.
      for (const kind of ["fund", "claim", "refund"]) assert.ok(tally[kind] > 0, kind + " never ran");
      assert.ok(tally.refused > 0 && tally.refused < STEPS);
    });
});
