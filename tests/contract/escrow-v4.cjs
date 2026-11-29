// ClainovaClaimsV4: link secret, the recipient's own ML-DSA-87 signature, k-of-n
// verifiers, batch funding and refund tips. Signatures are real ML-DSA-87 made
// with @qorechain/pqc; the Hardhat double for pqcVerify (0x0a01) accepts exactly
// the triples allowed here, and the double for pqcKeyStatus (0x0a02) returns
// the key registered for each wallet.
const assert = require("node:assert/strict");
const hre = require("hardhat");
const E = require("ethers");
(process.env.ESCROW_ONLY && process.env.ESCROW_ONLY !== "ClainovaClaimsV4" ? describe.skip : describe)("Clainova escrow v4", function () {
  this.timeout(180000);
  let artifacts, authority, rpc, sender, recipient, other, token, contract, check, registry;
  let verifiers, guardian, owner;
  let seq = 0;
  const coder = E.AbiCoder.defaultAbiCoder();
  const addr = (n) => E.getAddress(E.toBeHex(n, 20));
  const commit = (secret) => E.keccak256(secret);
  async function deploy(name, args = []) {
    const a = artifacts[name];
    const c = await new E.ContractFactory(a.abi, a.evm.bytecode.object, sender).deploy(...args);
    await c.waitForDeployment();
    return c;
  }
  const allow = async (key, sig, data) => (await check.allow(key, sig, data)).wait();
  async function signed(by, bytes) {
    const sig = by.sign(bytes);
    assert.ok(by.verify(bytes, sig));
    await allow(by.publicKey, sig, bytes);
    return sig;
  }
  async function now() {
    return (await rpc.getBlock("latest")).timestamp;
  }
  async function fund({ amount = 5000000, seconds = 600, secret = E.hexlify(E.randomBytes(32)), from = sender, on = contract } = {}) {
    const salt = E.toBeHex(++seq, 32);
    const id = E.keccak256(coder.encode(["address", "bytes32"], [from.address, salt]));
    await (await on.connect(from).fund(salt, amount, (await now()) + seconds, commit(secret))).wait();
    return { id, secret, salt };
  }
  // Everything a recipient needs to claim `id`: attestations from the chosen
  // verifier slots and the recipient's own signature.
  async function proof(id, { slots = [0], to = recipient.address, key = owner, deadline, keys = [verifiers[0]], on = contract } = {}) {
    deadline ??= (await now()) + 300;
    const bytes = await on.message(id, to, deadline);
    const attestations = [];
    for (let i = 0; i < keys.length; i++) attestations.push(slots.includes(i) ? await signed(keys[i], bytes) : "0x");
    const mine = await signed(key, await on.recipientMessage(id, to, deadline));
    return { deadline, attestations, mine };
  }
  const claim = (p, id, secret, who = recipient, on = contract) =>
    on.connect(who).claim(id, p.deadline, secret, p.attestations, p.mine);

  before(async () => {
    artifacts = await require("./harness.cjs").compiled(["contracts/ClainovaClaimsV4.sol", "tests/contract/Fixtures.sol"]);
    ({ authority } = await import("../../server/network.mjs"));
    verifiers = [0, 1, 2].map(() => authority(E.randomBytes(32)));
    guardian = authority(E.randomBytes(32));
    owner = authority(E.randomBytes(32));
  });
  beforeEach(async () => {
    await require("./harness.cjs").freshChain();
    rpc = new E.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
    [sender, recipient, other] = await Promise.all([0, 1, 2].map((i) => rpc.getSigner(i)));
    async function inject(name, n) {
      const a = artifacts[name];
      await hre.network.provider.send("hardhat_setCode", [addr(n), "0x" + a.evm.deployedBytecode.object]);
      return new E.Contract(addr(n), a.abi, sender);
    }
    check = await inject("VerificationFixture", 2561);
    registry = await inject("KeyRegistryFixture", 2562);
    token = await deploy("TokenFixture");
    contract = await deploy("ClainovaClaimsV4", [token.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await (await token.mint(sender.address, 1000000000)).wait();
    await (await token.approve(contract.target, 1000000000)).wait();
    await (await registry.set(recipient.address, true, 1, owner.publicKey, true)).wait();
  });

  // ------------------------------------------------------------- set-up

  it("starts with its verifier set, threshold and guardian", async () => {
    assert.equal(await contract.verifierCount(), 1n);
    assert.equal(await contract.verifierKey(0), verifiers[0].publicKey);
    assert.equal(await contract.threshold(), 1n);
    assert.equal(await contract.guardianKey(), guardian.publicKey);
    assert.equal(await contract.guardianNonce(), 0n);
    assert.equal(await contract.frozen(), false);
  });

  it("refuses bad verifier sets: duplicates, the guardian's key, wrong sizes and thresholds", async () => {
    const [a, b, c] = verifiers.map((v) => v.publicKey);
    const zero = "0x" + "00".repeat(2592);
    for (const [keys, k] of [
      [[], 1],
      [[a], 0],
      [[a], 2],
      [[a, a], 1],
      [[a, guardian.publicKey], 1],
      [[a, b, c, "0x" + "55".repeat(2592)], 2],
      [[zero], 1],
      [["0x" + "11".repeat(2591)], 1],
    ])
      await assert.rejects(deploy("ClainovaClaimsV4", [token.target, keys, k, guardian.publicKey]), /Invalid verifiers/);
    await assert.rejects(deploy("ClainovaClaimsV4", [token.target, [a], 1, zero]), /Invalid configuration/);
    await assert.rejects(deploy("ClainovaClaimsV4", [other.address, [a], 1, guardian.publicKey]), /Invalid configuration/);
  });

  // ------------------------------------------------------------- funding

  it("funds with a commitment to the link secret, never the secret itself", async () => {
    const { id, secret } = await fund();
    const p = await contract.payments(id);
    assert.equal(p.state, 1n);
    assert.equal(p.secretCommit, commit(secret));
    assert.equal(await token.balanceOf(contract.target), 5000000n);
    const salt = E.toBeHex(999, 32);
    await assert.rejects(contract.fund(salt, 1, (await now()) + 60, E.ZeroHash), /Invalid payment/);
    await assert.rejects(contract.fund(salt, 0, (await now()) + 60, commit("0x01")), /Invalid payment/);
    await assert.rejects(contract.fund(salt, 1, (await now()) + 31 * 86400, commit("0x01")), /Invalid payment/);
    await (await contract.fund(salt, 1, (await now()) + 60, commit("0x01"))).wait();
    await assert.rejects(contract.fund(salt, 1, (await now()) + 60, commit("0x01")), /Duplicate payment/);
  });

  it("funds a batch with one token transfer, and reports the gas per payment", async () => {
    const at = (await now()) + 600;
    const sizes = [1, 10, 50];
    const perPayment = [];
    for (const n of sizes) {
      const deposits = Array.from({ length: n }, () => ({ salt: E.toBeHex(++seq, 32), amount: 1000000, expiry: at, secretCommit: commit(E.randomBytes(32)) }));
      const before = await token.balanceOf(contract.target);
      const receipt = await (await contract.fundMany(deposits)).wait();
      assert.equal(await token.balanceOf(contract.target), before + BigInt(n) * 1000000n);
      const funded = receipt.logs.map((l) => contract.interface.parseLog(l)).filter((e) => e?.name === "Funded");
      assert.equal(funded.length, n);
      for (const d of deposits) {
        const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, d.salt]));
        assert.equal((await contract.payments(id)).state, 1n);
      }
      perPayment.push(Math.round(Number(receipt.gasUsed) / n));
    }
    console.log("      fundMany gas per payment, batches of " + sizes.join(", ") + ": " + perPayment.join(", "));
    assert.ok(perPayment[2] < perPayment[0], "a batch is cheaper per payment");
    await assert.rejects(contract.fundMany([]), /Invalid batch/);
    const tooMany = Array.from({ length: 51 }, () => ({ salt: E.toBeHex(++seq, 32), amount: 1, expiry: at, secretCommit: commit("0x02") }));
    await assert.rejects(contract.fundMany(tooMany), /Invalid batch/);
    // One bad entry undoes the whole batch.
    const salt = E.toBeHex(++seq, 32);
    await assert.rejects(
      contract.fundMany([
        { salt, amount: 1, expiry: at, secretCommit: commit("0x03") },
        { salt: E.toBeHex(++seq, 32), amount: 1, expiry: at, secretCommit: E.ZeroHash },
      ]),
      /Invalid payment/,
    );
    const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, salt]));
    assert.equal((await contract.payments(id)).state, 0n);
  });

  // ------------------------------------------------------------- claiming

  it("asks the recipient to sign a readable QoreSign message the app builds byte for byte", async () => {
    const { recipientClaimBytes, recipientClaimText } = await import("../../web/native.js");
    const { id } = await fund();
    const deadline = (await now()) + 300;
    // A mixed-case address, as ethers prints it.
    for (const to of [recipient.address, E.getAddress("0x" + "ab".repeat(20))]) {
      const onChain = await contract.recipientMessage(id, to, deadline);
      const net = Number((await rpc.getNetwork()).chainId);
      assert.equal(onChain, E.hexlify(recipientClaimBytes(id, to, deadline, contract.target, net)));
      assert.ok(E.toUtf8String(onChain).startsWith("qorechain-msg-v1|qorechain-diana|Clainova: collect payment 0x"));
    }
    console.log("      the recipient signs: " + recipientClaimText(id, recipient.address, deadline, contract.target, 31337));
  });

  it("pays the recipient when the secret, their own signature and the attestation all check out", async () => {
    const { id, secret } = await fund();
    const p = await proof(id);
    const receipt = await (await claim(p, id, secret)).wait();
    assert.equal(await token.balanceOf(recipient.address), 5000000n);
    const pay = await contract.payments(id);
    assert.deepEqual([pay.state, pay.recipient], [2n, recipient.address]);
    assert.ok(receipt.logs.some((l) => contract.interface.parseLog(l)?.name === "Collected"));
    await assert.rejects(claim(p, id, secret), /Payment closed/);
  });

  it("refuses a wrong or missing link secret, even with every signature valid", async () => {
    const { id, secret } = await fund();
    const p = await proof(id);
    for (const wrong of [E.ZeroHash, E.hexlify(E.randomBytes(32)), E.toBeHex(BigInt(secret) ^ 1n, 32)])
      await assert.rejects(claim(p, id, wrong), /Wrong link secret/);
    await (await claim(p, id, secret)).wait();
  });

  it("refuses a wallet without a registered, active, possession-proven ML-DSA-87 key", async () => {
    const { id, secret } = await fund();
    const p = await proof(id);
    for (const [active, algorithm, proven] of [[false, 1, true], [true, 2, true], [true, 1, false]]) {
      await (await registry.set(recipient.address, active, algorithm, owner.publicKey, proven)).wait();
      await assert.rejects(claim(p, id, secret), /Register a possession-proven ML-DSA key/);
    }
  });

  it("refuses a recipient signature by another key, for another wallet, or of the wrong length", async () => {
    const { id, secret } = await fund();
    const stranger = authority(E.randomBytes(32));
    const byStranger = await proof(id, { key: stranger });
    await assert.rejects(claim(byStranger, id, secret), /Invalid recipient signature/);
    // The registered key signed, but for a different destination.
    const good = await proof(id);
    const forOther = await signed(owner, await contract.recipientMessage(id, other.address, good.deadline));
    await assert.rejects(claim({ ...good, mine: forOther }, id, secret), /Invalid recipient signature/);
    await assert.rejects(claim({ ...good, mine: "0x" + "11".repeat(4626) }, id, secret), /Invalid recipient signature/);
    // A third party holding the secret and a copy of everything still can't
    // collect: the attestation and signature name the recipient, and the
    // registry reports a different key for them.
    await (await registry.set(other.address, true, 1, stranger.publicKey, true)).wait();
    await assert.rejects(claim(good, id, secret, other), /Invalid recipient signature/);
    await (await claim(good, id, secret)).wait();
  });

  it("refuses an attestation for another wallet or payment, by the wrong verifier, or after its deadline", async () => {
    const { id, secret } = await fund();
    const second = await fund();
    const mismatched = await proof(second.id);
    const own = await proof(id);
    await assert.rejects(claim({ ...own, attestations: mismatched.attestations }, id, secret), /Invalid attestation/);
    const wrongVerifier = await proof(id, { keys: [authority(E.randomBytes(32))] });
    await assert.rejects(claim(wrongVerifier, id, secret), /Invalid attestation/);
    await assert.rejects(claim({ ...own, attestations: [] }, id, secret), /Invalid attestation/);
    await assert.rejects(claim({ ...own, attestations: [own.attestations[0], "0x"] }, id, secret), /Invalid attestation/);
    const late = await proof(id, { deadline: (await now()) + 10000 });
    await assert.rejects(claim(late, id, secret), /Signature expired/);
    await hre.network.provider.send("evm_increaseTime", [400]);
    await assert.rejects(claim(own, id, secret), /Signature expired/);
  });

  it("needs k of n verifiers: 2 of 3 passes, 1 of 3 and a signature in the wrong slot fail", async () => {
    const keys = verifiers.map((v) => v.publicKey);
    const two = await deploy("ClainovaClaimsV4", [token.target, keys, 2, guardian.publicKey]);
    await (await token.approve(two.target, 1000000000)).wait();
    const a = await fund({ on: two });
    const one = await proof(a.id, { slots: [1], keys: verifiers, on: two });
    await assert.rejects(claim(one, a.id, a.secret, recipient, two), /Invalid attestation/);
    // Verifier 0's signature placed in slot 1 counts for nothing.
    const zero = await proof(a.id, { slots: [0], keys: verifiers, on: two });
    const swapped = { ...zero, attestations: ["0x", zero.attestations[0], "0x"] };
    await assert.rejects(claim(swapped, a.id, a.secret, recipient, two), /Invalid attestation/);
    const pair = await proof(a.id, { slots: [0, 2], keys: verifiers, on: two });
    await (await claim(pair, a.id, a.secret, recipient, two)).wait();
    assert.equal(await token.balanceOf(recipient.address), 5000000n);
  });

  // ------------------------------------------------------------- refunds

  it("refunds after expiry: the sender gets everything, anyone else keeps a capped tip", async () => {
    const small = await fund({ amount: 4000000, seconds: 60 });
    const large = await fund({ amount: 100000000, seconds: 60 });
    const own = await fund({ amount: 4000000, seconds: 60 });
    await assert.rejects(contract.connect(other).refund(small.id), /Refund unavailable/);
    await hre.network.provider.send("evm_increaseTime", [61]);
    await hre.network.provider.send("evm_mine");
    const start = await token.balanceOf(sender.address);
    const receipt = await (await contract.connect(other).refund(small.id)).wait();
    const event = receipt.logs.map((l) => contract.interface.parseLog(l)).find((e) => e?.name === "Refunded");
    assert.deepEqual([event.args.sender, event.args.caller, event.args.tip], [sender.address, other.address, 20000n]);
    assert.equal(await token.balanceOf(other.address), 20000n);
    await (await contract.connect(other).refund(large.id)).wait();
    assert.equal(await token.balanceOf(other.address), 120000n, "0.5% capped at 0.1 fUSD");
    const ownReceipt = await (await contract.refund(own.id)).wait();
    const ownEvent = ownReceipt.logs.map((l) => contract.interface.parseLog(l)).find((e) => e?.name === "Refunded");
    assert.equal(ownEvent.args.tip, 0n, "the sender never tips itself");
    assert.equal(await token.balanceOf(sender.address), start + 3980000n + 99900000n + 4000000n);
    await assert.rejects(contract.refund(own.id), /Refund unavailable/);
  });

  it("refunds at the expiry second, never one second before", async () => {
    const { id } = await fund({ seconds: 600 });
    const { expiry } = await contract.payments(id);
    await hre.network.provider.send("evm_setNextBlockTimestamp", [Number(expiry) - 1]);
    await assert.rejects(contract.refund(id), /Refund unavailable/);
    await hre.network.provider.send("evm_setNextBlockTimestamp", [Number(expiry)]);
    await (await contract.refund(id)).wait();
    assert.equal((await contract.payments(id)).state, 3n);
  });

  it("never refunds a collected payment", async () => {
    const { id, secret } = await fund({ seconds: 600 });
    await (await claim(await proof(id), id, secret)).wait();
    await hre.network.provider.send("evm_increaseTime", [601]);
    await assert.rejects(contract.connect(other).refund(id), /Refund unavailable/);
  });

  // ------------------------------------------------------------- guardian

  it("rotates to a new verifier set and threshold, and old attestations stop at once", async () => {
    const { id, secret } = await fund();
    const old = await proof(id);
    const keys = [verifiers[1].publicKey, verifiers[2].publicKey];
    const sig = await signed(guardian, await contract.rotateMessage(keys, 2, 0));
    const receipt = await (await contract.connect(other).rotateVerifiers(keys, 2, 0, sig)).wait();
    const event = receipt.logs.map((l) => contract.interface.parseLog(l)).find((e) => e?.name === "VerifiersRotated");
    assert.equal(event.args.threshold, 2n);
    assert.equal(event.args.keysHash, E.keccak256(coder.encode(["bytes[]"], [keys])));
    assert.equal(await contract.verifierCount(), 2n);
    assert.equal(await contract.threshold(), 2n);
    await assert.rejects(claim(old, id, secret), /Invalid attestation/);
    const fresh = await proof(id, { keys: [verifiers[1], verifiers[2]], slots: [0, 1] });
    await (await claim(fresh, id, secret)).wait();
  });

  it("uses each guardian signature once, and only the guardian's", async () => {
    const keys = [verifiers[1].publicKey];
    for (const by of [verifiers[0], owner]) {
      const forged = await signed(by, await contract.rotateMessage(keys, 1, 0));
      await assert.rejects(contract.rotateVerifiers(keys, 1, 0, forged), /Invalid guardian signature/);
    }
    const sig = await signed(guardian, await contract.rotateMessage(keys, 1, 0));
    await (await contract.rotateVerifiers(keys, 1, 0, sig)).wait();
    await assert.rejects(contract.rotateVerifiers(keys, 1, 0, sig), /Stale nonce/);
    // A signature for one set can't install another.
    const other2 = [verifiers[2].publicKey];
    await assert.rejects(contract.rotateVerifiers(other2, 1, 1, await signed(guardian, await contract.rotateMessage(keys, 1, 1))), /Invalid guardian signature/);
    // The guardian can't install a bad set either.
    const bad = [verifiers[1].publicKey, verifiers[1].publicKey];
    await assert.rejects(contract.rotateVerifiers(bad, 1, 1, await signed(guardian, await contract.rotateMessage(bad, 1, 1))), /Invalid verifiers/);
  });

  it("freezes claims until the next rotation, while funding and refunds go on", async () => {
    const { id, secret } = await fund({ seconds: 900 });
    const p = await proof(id);
    await (await contract.freeze(0, await signed(guardian, await contract.freezeMessage(0)))).wait();
    assert.equal(await contract.frozen(), true);
    await assert.rejects(claim(p, id, secret), /Claims frozen/);
    const later = await fund({ seconds: 60 });
    await hre.network.provider.send("evm_increaseTime", [61]);
    await (await contract.refund(later.id)).wait();
    const keys = [verifiers[0].publicKey];
    await (await contract.rotateVerifiers(keys, 1, 1, await signed(guardian, await contract.rotateMessage(keys, 1, 1)))).wait();
    assert.equal(await contract.frozen(), false);
    await (await claim(await proof(id), id, secret)).wait();
  });

  // ------------------------------------------------------------- tokens

  it("blocks a token that re-enters during deposit, batch, payout or refund", async () => {
    const evil = await deploy("ReentrantAnyFixture");
    const esc = await deploy("ClainovaClaimsV4", [evil.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await (await evil.mint(sender.address, 100000000)).wait();
    await (await evil.approve(esc.target, 100000000)).wait();
    const iface = esc.interface;
    const at = (await now()) + 600;
    const salt = E.toBeHex(++seq, 32);
    await (await evil.arm(esc.target, iface.encodeFunctionData("fund", [E.toBeHex(++seq, 32), 1, at, commit("0x01")]), true)).wait();
    await assert.rejects(esc.fund(salt, 1, at, commit("0x02")));
    await assert.rejects(esc.fundMany([{ salt, amount: 1, expiry: at, secretCommit: commit("0x03") }]));
    await (await evil.arm(E.ZeroAddress, "0x", true)).wait();
    const secret = E.hexlify(E.randomBytes(32));
    await (await esc.fund(salt, 1000, at, commit(secret))).wait();
    const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, salt]));
    await (await evil.arm(esc.target, iface.encodeFunctionData("refund", [id]), false)).wait();
    const p = await proof(id, { on: esc });
    await assert.rejects(claim(p, id, secret, recipient, esc));
    assert.equal((await esc.payments(id)).state, 1n);
  });

  it("refuses a freeze or a rotation re-entered by the token during a payout", async () => {
    const keys = [verifiers[1].publicKey];
    for (const call of ["rotateVerifiers", "freeze"]) {
      const probe = await deploy("ReentrantProbeFixture");
      const esc = await deploy("ClainovaClaimsV4", [probe.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
      await (await probe.mint(sender.address, 100)).wait();
      await (await probe.approve(esc.target, 100)).wait();
      const secret = E.hexlify(E.randomBytes(32));
      const salt = E.toBeHex(++seq, 32);
      await (await esc.fund(salt, 10, (await now()) + 600, commit(secret))).wait();
      const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, salt]));
      const p = await proof(id, { on: esc });
      // A valid guardian signature, so only the guard can refuse it.
      const payload =
        call === "rotateVerifiers"
          ? esc.interface.encodeFunctionData(call, [keys, 1, 0, await signed(guardian, await esc.rotateMessage(keys, 1, 0))])
          : esc.interface.encodeFunctionData(call, [0, await signed(guardian, await esc.freezeMessage(0))]);
      await (await probe.arm(esc.target, payload)).wait();
      await (await claim(p, id, secret, recipient, esc)).wait();
      assert.equal(await probe.tried(), true);
      assert.equal(await probe.lastError(), esc.interface.encodeErrorResult("Error", ["Reentrant call"]));
      assert.equal(await esc.guardianNonce(), 0n);
      assert.equal(await esc.frozen(), false);
      assert.equal(await esc.verifierKey(0), verifiers[0].publicKey);
    }
  });

  it("refuses a batch or a claim re-entered by the token", async () => {
    const evil = await deploy("ReentrantAnyFixture");
    const esc = await deploy("ClainovaClaimsV4", [evil.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await (await evil.mint(sender.address, 100000000)).wait();
    await (await evil.approve(esc.target, 100000000)).wait();
    const at = (await now()) + 600;
    const batch = [{ salt: E.toBeHex(++seq, 32), amount: 1, expiry: at, secretCommit: commit("0x05") }];
    // During a deposit the token calls fundMany again.
    await (await evil.arm(esc.target, esc.interface.encodeFunctionData("fundMany", [batch]), true)).wait();
    await assert.rejects(esc.fund(E.toBeHex(++seq, 32), 1, at, commit("0x06")));
    // During a payout the token calls claim again.
    await (await evil.arm(E.ZeroAddress, "0x", true)).wait();
    const secret = E.hexlify(E.randomBytes(32));
    const salt = E.toBeHex(++seq, 32);
    await (await esc.fund(salt, 1000, at, commit(secret))).wait();
    const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, salt]));
    const p = await proof(id, { on: esc });
    await (await evil.arm(esc.target, esc.interface.encodeFunctionData("claim", [id, p.deadline, secret, p.attestations, p.mine]), false)).wait();
    await assert.rejects(claim(p, id, secret, recipient, esc));
    assert.equal((await esc.payments(id)).state, 1n);
  });

  it("accepts tokens that return no data", async () => {
    const silent = await deploy("SilentTokenFixture");
    const esc = await deploy("ClainovaClaimsV4", [silent.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await (await silent.mint(sender.address, 1000)).wait();
    await (await silent.approve(esc.target, 1000)).wait();
    const secret = E.hexlify(E.randomBytes(32));
    const salt = E.toBeHex(++seq, 32);
    await (await esc.fund(salt, 1000, (await now()) + 600, commit(secret))).wait();
    const id = E.keccak256(coder.encode(["address", "bytes32"], [sender.address, salt]));
    await (await claim(await proof(id, { on: esc }), id, secret, recipient, esc)).wait();
    assert.equal(await silent.balanceOf(recipient.address), 1000n);
  });

  it("refuses tokens that return false", async () => {
    const bad = await deploy("FalseTokenFixture");
    const esc = await deploy("ClainovaClaimsV4", [bad.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await assert.rejects(esc.fund(E.toBeHex(1, 32), 1, (await now()) + 60, commit("0x01")), /Deposit failed/);
  });

  // ------------------------------------------------------------- accounting

  it("keeps the escrow balance equal to the open payments through 200 random steps", async function () {
    this.timeout(900000); // slow under coverage instrumentation
    let state = 7;
    const rand = (n) => ((state = (state * 48271) % 2147483647) % n);
    const open = new Map();
    let held = 0n;
    for (let step = 0; step < 200; step++) {
      const action = rand(4);
      if (action === 0 || open.size === 0) {
        const amount = 1 + rand(3000000);
        const f = await fund({ amount, seconds: 120 + rand(600) });
        open.set(f.id, { ...f, amount: BigInt(amount) });
        held += BigInt(amount);
      } else if (action === 1) {
        const [id, f] = [...open][rand(open.size)];
        const p = await proof(id, { deadline: Math.min((await now()) + 60, Number((await contract.payments(id)).expiry)) });
        try {
          await (await claim(p, id, f.secret)).wait();
          open.delete(id);
          held -= f.amount;
        } catch {}
      } else if (action === 2) {
        const [id, f] = [...open][rand(open.size)];
        try {
          await (await contract.connect(other).refund(id)).wait();
          open.delete(id);
          held -= f.amount;
        } catch {}
      } else {
        await hre.network.provider.send("evm_increaseTime", [rand(300)]);
        await hre.network.provider.send("evm_mine");
      }
      assert.equal(await token.balanceOf(contract.target), held, "step " + step);
    }
  });
});
