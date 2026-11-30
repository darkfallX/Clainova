// ClainovaPocket: owner intents signed with ML-DSA-87, a daily limit, 48-hour
// phone recovery the owner can veto, and ERC-1271. Signatures are real ML-DSA-87
// made with @qorechain/pqc; the Hardhat double for pqcVerify (0x0a01) accepts
// exactly the triples allowed here, and the double for pqcKeyStatus (0x0a02)
// returns the key registered for each account.
const assert = require("node:assert/strict");
const hre = require("hardhat");
const E = require("ethers");
(process.env.ESCROW_ONLY && process.env.ESCROW_ONLY !== "ClainovaPocket" ? describe.skip : describe)("Clainova pocket", function () {
  this.timeout(180000);
  let artifacts, authority, rpc, alice, bob, relayer, token, factory, pocket, check, registry;
  let owner, newOwner, verifier, stranger;
  const DAY = 86400;
  const addr = (n) => E.getAddress(E.toBeHex(n, 20));
  const keyHash = (k) => E.keccak256(k.publicKey);
  async function deploy(name, args = []) {
    const a = artifacts[name];
    const c = await new E.ContractFactory(a.abi, a.evm.bytecode.object, alice).deploy(...args);
    await c.waitForDeployment();
    return c;
  }
  async function signed(by, bytes) {
    const sig = by.sign(bytes);
    assert.ok(by.verify(bytes, sig));
    await (await check.allow(by.publicKey, sig, bytes)).wait();
    return sig;
  }
  const now = async () => (await rpc.getBlock("latest")).timestamp;
  async function wait(seconds) {
    await hre.network.provider.send("evm_increaseTime", [seconds]);
    await hre.network.provider.send("evm_mine");
  }
  const at = (address) => new E.Contract(address, artifacts.ClainovaPocket.abi, alice);
  async function make({ limit = 5000000, by = alice, on = factory, recovery = verifier } = {}) {
    const address = await on.pocketFor(by.address);
    await (await on.connect(by).create(keyHash(recovery), limit)).wait();
    return at(address);
  }
  // A send intent signed by `key`, submitted by `who`.
  async function send(to, amount, { key = owner, who = relayer, on = pocket, deadline } = {}) {
    deadline ??= (await now()) + 300;
    const sig = await signed(key, await on.sendMessage(to, amount, await on.nonce(), deadline));
    return on.connect(who).send(to, amount, deadline, sig);
  }
  async function recoveryProof(to, { key = verifier, on = pocket, deadline } = {}) {
    deadline ??= (await now()) + 300;
    return { deadline, sig: await signed(key, await on.recoverMessage(to, await on.recoveryNonce(), deadline)) };
  }

  before(async () => {
    artifacts = await require("./harness.cjs").compiled(["contracts/ClainovaPocket.sol", "tests/contract/Fixtures.sol"]);
    ({ authority } = await import("../../server/network.mjs"));
    [owner, newOwner, verifier, stranger] = [0, 1, 2, 3].map(() => authority(E.randomBytes(32)));
  });
  beforeEach(async () => {
    await require("./harness.cjs").freshChain();
    rpc = new E.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
    [alice, bob, relayer] = await Promise.all([0, 1, 2].map((i) => rpc.getSigner(i)));
    async function inject(name, n) {
      await hre.network.provider.send("hardhat_setCode", [addr(n), "0x" + artifacts[name].evm.deployedBytecode.object]);
      return new E.Contract(addr(n), artifacts[name].abi, alice);
    }
    check = await inject("VerificationFixture", 2561);
    registry = await inject("KeyRegistryFixture", 2562);
    token = await deploy("TokenFixture");
    factory = await deploy("ClainovaPocketFactory", [token.target]);
    await (await registry.set(alice.address, true, 1, owner.publicKey, true)).wait();
    await (await registry.set(bob.address, true, 1, newOwner.publicKey, true)).wait();
    pocket = await make();
    await (await token.mint(pocket.target, 100000000)).wait();
  });

  // ------------------------------------------------------------- creation

  it("creates one pocket per owner, at the address worked out in advance", async () => {
    assert.equal(await pocket.owner(), alice.address);
    assert.equal(await pocket.recoveryKeyHash(), keyHash(verifier));
    assert.equal(await pocket.dailyLimit(), 5000000n);
    assert.equal(await pocket.token(), token.target);
    assert.equal((await rpc.getCode(pocket.target)).length, 2 + 45 * 2, "EIP-1167 minimal proxy");
    await assert.rejects(factory.create(keyHash(verifier), 1), /Pocket exists/);
    assert.notEqual(await factory.pocketFor(bob.address), pocket.target);
  });

  it("can be initialised only once, only by the factory, and never with empty settings", async () => {
    await assert.rejects(pocket.initialize(bob.address, keyHash(verifier), 1), /Already initialised/);
    const impl = at(await factory.implementation());
    await assert.rejects(impl.initialize(bob.address, keyHash(verifier), 1), /Already initialised/);
    await assert.rejects(factory.connect(bob).create(E.ZeroHash, 1), /Invalid pocket/);
    await assert.rejects(factory.connect(bob).create(keyHash(verifier), 0), /Invalid pocket/);
    await assert.rejects(deploy("ClainovaPocketFactory", [bob.address]), /Invalid token/);
  });

  // ------------------------------------------------------------- spending

  it("sends with the owner's ML-DSA-87 signature, submitted by anyone, each signature once", async () => {
    const deadline = (await now()) + 300;
    const sig = await signed(owner, await pocket.sendMessage(bob.address, 1000000, 0, deadline));
    await (await pocket.connect(relayer).send(bob.address, 1000000, deadline, sig)).wait();
    assert.equal(await token.balanceOf(bob.address), 1000000n);
    assert.equal(await pocket.nonce(), 1n);
    await assert.rejects(pocket.connect(relayer).send(bob.address, 1000000, deadline, sig), /Invalid owner signature/);
  });

  it("refuses another key, another recipient or amount, another pocket, a stale deadline or the wrong length", async () => {
    await assert.rejects(send(bob.address, 1, { key: stranger }), /Invalid owner signature/);
    const deadline = (await now()) + 300;
    const sig = await signed(owner, await pocket.sendMessage(bob.address, 1000, 0, deadline));
    await assert.rejects(pocket.send(relayer.address, 1000, deadline, sig), /Invalid owner signature/);
    await assert.rejects(pocket.send(bob.address, 1001, deadline, sig), /Invalid owner signature/);
    await (await registry.set(relayer.address, true, 1, owner.publicKey, true)).wait();
    const other = await make({ by: relayer });
    await (await token.mint(other.target, 1000)).wait();
    await assert.rejects(other.send(bob.address, 1000, deadline, sig), /Invalid owner signature/);
    const old = (await now()) - 1;
    const late = await signed(owner, await pocket.sendMessage(bob.address, 1000, 0, old));
    await assert.rejects(pocket.send(bob.address, 1000, old, late), /Signature expired/);
    await assert.rejects(pocket.send(bob.address, 1000, deadline, sig.slice(0, -2)), /Invalid owner signature/);
    await assert.rejects(send(E.ZeroAddress, 1), /Over the daily limit/);
    await assert.rejects(send(bob.address, 0), /Over the daily limit/);
  });

  it("refuses an owner without an active, possession-proven ML-DSA-87 key", async () => {
    for (const [active, algorithm, proven] of [[false, 1, true], [true, 2, true], [true, 1, false]]) {
      await (await registry.set(alice.address, active, algorithm, owner.publicKey, proven)).wait();
      await assert.rejects(send(bob.address, 1), /Register a possession-proven ML-DSA key/);
    }
  });

  it("keeps each day's spending under the limit, and starts again the next day", async () => {
    await (await send(bob.address, 3000000)).wait();
    await assert.rejects(send(bob.address, 2000001), /Over the daily limit/);
    await (await send(bob.address, 2000000)).wait();
    assert.equal(await pocket.spentToday(), 5000000n);
    await wait(DAY);
    await (await send(bob.address, 5000000)).wait();
    assert.equal(await token.balanceOf(bob.address), 10000000n);
  });

  it("lets the owner's key alone lower the limit, but raising it also needs the recovery key", async () => {
    const limit = async (n, attest) => {
      const deadline = (await now()) + 300;
      const bytes = await pocket.limitMessage(n, await pocket.nonce(), deadline);
      const sig = await signed(owner, bytes);
      return attest
        ? pocket.setLimit(n, deadline, sig, attest.publicKey, await signed(attest, bytes))
        : pocket.setLimit(n, deadline, sig, "0x", "0x");
    };
    await (await limit(1000000)).wait();
    assert.equal(await pocket.dailyLimit(), 1000000n);
    await assert.rejects(send(bob.address, 1000001), /Over the daily limit/);
    // A stolen device key alone can't lift the limit, nor with a key of its own.
    await assert.rejects(limit(9000000), /Invalid recovery attestation/);
    await assert.rejects(limit(9000000, stranger), /Invalid recovery attestation/);
    // An attestation of other bytes is refused too.
    const deadline = (await now()) + 300;
    const sig = await signed(owner, await pocket.limitMessage(9000000, await pocket.nonce(), deadline));
    const other = await signed(verifier, await pocket.limitMessage(8000000, await pocket.nonce(), deadline));
    await assert.rejects(pocket.setLimit(9000000, deadline, sig, verifier.publicKey, other), /Invalid recovery attestation/);
    await (await limit(9000000, verifier)).wait();
    await (await send(bob.address, 9000000)).wait();
    assert.equal(await pocket.dailyLimit(), 9000000n);
    await assert.rejects(limit(0), /Invalid limit/);
  });

  // ------------------------------------------------------------- recovery

  it("moves to a new owner 48 hours after a recovery attestation, and the old key stops working", async () => {
    const p = await recoveryProof(bob.address);
    await (await pocket.connect(relayer).startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig)).wait();
    assert.equal(await pocket.pendingOwner(), bob.address);
    // The owner keeps spending while the recovery waits.
    await (await send(bob.address, 1000)).wait();
    await assert.rejects(pocket.finishRecovery(), /Recovery not ready/);
    await wait(48 * 3600);
    await (await pocket.connect(relayer).finishRecovery()).wait();
    assert.equal(await pocket.owner(), bob.address);
    assert.equal(await pocket.pendingOwner(), E.ZeroAddress);
    await assert.rejects(send(bob.address, 1000), /Invalid owner signature/);
    await (await send(relayer.address, 1000, { key: newOwner })).wait();
    assert.equal(await token.balanceOf(relayer.address), 1000n);
  });

  it("lets the current owner veto a recovery, as after a SIM swap", async () => {
    const p = await recoveryProof(bob.address);
    await (await pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig)).wait();
    const deadline = (await now()) + 300;
    // A veto signed by anyone else, or for another queued owner, is refused.
    const wrong = await signed(stranger, await pocket.cancelMessage(bob.address, await pocket.nonce(), deadline));
    await assert.rejects(pocket.cancelRecovery(deadline, wrong), /Invalid owner signature/);
    const other = await signed(owner, await pocket.cancelMessage(relayer.address, await pocket.nonce(), deadline));
    await assert.rejects(pocket.cancelRecovery(deadline, other), /Invalid owner signature/);
    const veto = await signed(owner, await pocket.cancelMessage(bob.address, await pocket.nonce(), deadline));
    await (await pocket.connect(relayer).cancelRecovery(deadline, veto)).wait();
    assert.equal(await pocket.pendingOwner(), E.ZeroAddress);
    await wait(48 * 3600);
    await assert.rejects(pocket.finishRecovery(), /Recovery not ready/);
    await assert.rejects(pocket.cancelRecovery(deadline, veto), /No recovery queued/);
    assert.equal(await pocket.owner(), alice.address);
  });

  it("refuses a recovery attested by another key, for another owner, replayed or late", async () => {
    let p = await recoveryProof(bob.address, { key: stranger });
    await assert.rejects(pocket.startRecovery(bob.address, p.deadline, stranger.publicKey, p.sig), /Invalid recovery attestation/);
    await assert.rejects(pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig), /Invalid recovery attestation/);
    p = await recoveryProof(bob.address);
    await assert.rejects(pocket.startRecovery(relayer.address, p.deadline, verifier.publicKey, p.sig), /Invalid recovery attestation/);
    await (await pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig)).wait();
    await assert.rejects(pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig), /Invalid recovery attestation/);
    await assert.rejects(pocket.startRecovery(alice.address, p.deadline, verifier.publicKey, p.sig), /Invalid owner/);
    await assert.rejects(pocket.startRecovery(E.ZeroAddress, p.deadline, verifier.publicKey, p.sig), /Invalid owner/);
    const old = await recoveryProof(bob.address, { deadline: (await now()) - 1 });
    await assert.rejects(pocket.startRecovery(bob.address, old.deadline, verifier.publicKey, old.sig), /Signature expired/);
  });

  it("finishes a recovery only into an account with a possession-proven key", async () => {
    await (await registry.set(bob.address, true, 1, newOwner.publicKey, false)).wait();
    const p = await recoveryProof(bob.address);
    await (await pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig)).wait();
    await wait(48 * 3600);
    await assert.rejects(pocket.finishRecovery(), /Register a possession-proven ML-DSA key/);
    await (await registry.set(bob.address, true, 1, newOwner.publicKey, true)).wait();
    await (await pocket.finishRecovery()).wait();
    assert.equal(await pocket.owner(), bob.address);
  });

  it("replaces the recovery key with the owner's and the current recovery key's signatures, and the old one stops at once", async () => {
    const deadline = (await now()) + 300;
    const bytes = await pocket.recoveryKeyMessage(keyHash(stranger), 0, deadline);
    const sig = await signed(owner, bytes);
    // The owner's key alone, or with an attestation by the new key, is not enough.
    await assert.rejects(pocket.setRecoveryKey(keyHash(stranger), deadline, sig, "0x", "0x"), /Invalid recovery attestation/);
    await assert.rejects(
      pocket.setRecoveryKey(keyHash(stranger), deadline, sig, stranger.publicKey, await signed(stranger, bytes)),
      /Invalid recovery attestation/,
    );
    await (await pocket.setRecoveryKey(keyHash(stranger), deadline, sig, verifier.publicKey, await signed(verifier, bytes))).wait();
    assert.equal(await pocket.recoveryKeyHash(), keyHash(stranger));
    const p = await recoveryProof(bob.address);
    await assert.rejects(pocket.startRecovery(bob.address, p.deadline, verifier.publicKey, p.sig), /Invalid recovery attestation/);
    const q = await recoveryProof(bob.address, { key: stranger });
    await (await pocket.startRecovery(bob.address, q.deadline, stranger.publicKey, q.sig)).wait();
    const zero = await signed(owner, await pocket.recoveryKeyMessage(E.ZeroHash, 1, deadline));
    await assert.rejects(pocket.setRecoveryKey(E.ZeroHash, deadline, zero, "0x", "0x"), /Invalid key/);
  });

  // ------------------------------------------------------------- ERC-1271

  it("answers ERC-1271 for the owner's ML-DSA-87 signature over the pocket's domain only", async () => {
    const hash = E.keccak256(E.toUtf8Bytes("an order"));
    const coder = E.AbiCoder.defaultAbiCoder();
    const domain = coder.encode(["bytes32", "uint256", "address", "bytes32"], [await pocket.ERC1271(), 31337, pocket.target, hash]);
    const good = await signed(owner, domain);
    assert.equal(await pocket.isValidSignature(hash, good), "0x1626ba7e");
    assert.equal(await pocket.isValidSignature(E.keccak256("0x01"), good), "0xffffffff");
    assert.equal(await pocket.isValidSignature(hash, await signed(owner, hash)), "0xffffffff");
    assert.equal(await pocket.isValidSignature(hash, await signed(stranger, domain)), "0xffffffff");
    assert.equal(await pocket.isValidSignature(hash, good.slice(0, -2)), "0xffffffff");
    await (await registry.set(alice.address, true, 1, owner.publicKey, false)).wait();
    assert.equal(await pocket.isValidSignature(hash, good), "0xffffffff");
  });

  // ------------------------------------------------------------- tokens

  it("refuses an owner action re-entered by the token during a send", async () => {
    const probe = await deploy("ReentrantProbeFixture");
    const f = await deploy("ClainovaPocketFactory", [probe.target]);
    await (await registry.set(relayer.address, true, 1, owner.publicKey, true)).wait();
    const p = await make({ by: relayer, on: f });
    await (await probe.mint(p.target, 1000)).wait();
    const deadline = (await now()) + 300;
    // A valid owner signature for the next nonce, so only the guard can refuse it.
    const limitSig = await signed(owner, await p.limitMessage(1, 1, deadline));
    await (await probe.arm(p.target, p.interface.encodeFunctionData("setLimit", [1, deadline, limitSig, "0x", "0x"]))).wait();
    await (await send(bob.address, 1000, { on: p })).wait();
    assert.equal(await probe.tried(), true);
    assert.equal(await probe.lastError(), p.interface.encodeErrorResult("Error", ["Reentrant call"]));
    assert.equal(await p.dailyLimit(), 5000000n);
  });

  it("refuses every other entry point re-entered by the token during a send", async () => {
    await (await registry.set(relayer.address, true, 1, owner.publicKey, true)).wait();
    const deadline = (await now()) + 300;
    const calls = [
      ["send", [bob.address, 1, deadline, "0x"]],
      ["setRecoveryKey", [keyHash(stranger), deadline, "0x", "0x", "0x"]],
      ["startRecovery", [bob.address, deadline, "0x", "0x"]],
      ["cancelRecovery", [deadline, "0x"]],
      ["finishRecovery", []],
    ];
    for (const [name, args] of calls) {
      const probe = await deploy("ReentrantProbeFixture");
      const f = await deploy("ClainovaPocketFactory", [probe.target]);
      const p = await make({ by: relayer, on: f });
      await (await probe.mint(p.target, 1000)).wait();
      await (await probe.arm(p.target, p.interface.encodeFunctionData(name, args))).wait();
      await (await send(bob.address, 1000, { on: p })).wait();
      assert.equal(await probe.lastError(), p.interface.encodeErrorResult("Error", ["Reentrant call"]), name);
    }
  });

  it("accepts tokens that return no data and refuses tokens that return false", async () => {
    const silent = await deploy("SilentTokenFixture");
    const f = await deploy("ClainovaPocketFactory", [silent.target]);
    await (await registry.set(relayer.address, true, 1, owner.publicKey, true)).wait();
    const p = await make({ by: relayer, on: f });
    await (await silent.mint(p.target, 1000)).wait();
    await (await send(bob.address, 1000, { on: p })).wait();
    assert.equal(await silent.balanceOf(bob.address), 1000n);
    const bad = await deploy("FalseTokenFixture");
    const g = await deploy("ClainovaPocketFactory", [bad.target]);
    const q = await make({ by: relayer, on: g });
    await assert.rejects(send(bob.address, 1000, { on: q }), /Transfer failed/);
  });
});
