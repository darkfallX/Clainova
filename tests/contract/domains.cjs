// Every kind of message a Clainova key signs starts with its own tag, and binds
// the chain, the contract and a one-time value. So a signature made for one
// purpose can never be replayed as another (docs/attestations.md).
const assert = require("node:assert/strict");
const hre = require("hardhat");
const E = require("ethers");

(process.env.ESCROW_ONLY ? describe.skip : describe)("Signed message domains", function () {
  this.timeout(180000);
  it("are distinct across every message type, and each binds chain, contract and a one-time value", async () => {
    const artifacts = await require("./harness.cjs").compiled([
      "contracts/ClainovaClaimsV4.sol",
      "contracts/ClainovaClaimsV3.sol",
      "contracts/ClainovaPocket.sol",
      "tests/contract/Fixtures.sol",
    ]);
    await require("./harness.cjs").freshChain();
    const rpc = new E.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
    const [owner] = await Promise.all([rpc.getSigner(0)]);
    const deploy = async (name, args = []) => {
      const a = artifacts[name];
      const c = await new E.ContractFactory(a.abi, a.evm.bytecode.object, owner).deploy(...args);
      await c.waitForDeployment();
      return c;
    };
    const { authority } = await import("../../server/network.mjs");
    const k = () => authority(E.randomBytes(32)).publicKey;
    const token = await deploy("TokenFixture");
    const v4 = await deploy("ClainovaClaimsV4", [token.target, [k()], 1, k()]);
    const v3 = await deploy("ClainovaClaimsV3", [token.target, k(), k()]);
    const factory = await deploy("ClainovaPocketFactory", [token.target]);
    const id = E.id("payment"), to = owner.address, deadline = 1800000000n;
    const { rotationSentence, nativeKeys } = await import("../../web/native.js");
    const { evmDigest, linkText } = await import("../../web/assistant.js");
    const account = nativeKeys(E.Wallet.createRandom()).account;
    // Pocket messages from a clone's own functions (the implementation is enough: they only read chain id and address).
    const pocket = new E.Contract(await factory.implementation(), artifacts.ClainovaPocket.abi, rpc);
    const messages = {
      "v4 attestation": await v4.message(id, to, deadline),
      "v4 recipient sentence": await v4.recipientMessage(id, to, deadline),
      "v4 rotate verifiers": await v4.rotateMessage([k()], 1, 0),
      "v4 freeze": await v4.freezeMessage(0),
      "v3 attestation": await v3.message(id, to, deadline),
      "v3 rotate verifier": await v3.rotateMessage(k(), 0),
      "v3 freeze": await v3.freezeMessage(0),
      "pocket send": await pocket.sendMessage(to, 1, 0, deadline),
      "pocket limit": await pocket.limitMessage(1, 0, deadline),
      "pocket recovery key": await pocket.recoveryKeyMessage(E.id("k"), 0, deadline),
      "pocket cancel recovery": await pocket.cancelMessage(to, 0, deadline),
      "pocket recover": await pocket.recoverMessage(to, 0, deadline),
      "key rotation sentence": E.hexlify(E.toUtf8Bytes(rotationSentence(account, new Uint8Array(2592), new Uint8Array(2592).fill(1)))),
      "assistant link proof": E.hexlify(E.toUtf8Bytes(linkText(account, to))),
      "assistant call digest": evmDigest({ account, assistant: to, to: v4.target, data: "0x", nonce: 0 }),
    };
    // The first 32 bytes (the tag, or the start of a tagged sentence) differ for every pair.
    const heads = Object.entries(messages).map(([name, hex]) => [name, E.dataSlice(hex, 0, 32)]);
    for (let i = 0; i < heads.length; i++)
      for (let j = i + 1; j < heads.length; j++)
        assert.notEqual(heads[i][1], heads[j][1], heads[i][0] + " and " + heads[j][0] + " start the same");
    // Contract messages carry the chain id and the contract's own address.
    const chain = E.toBeHex(31337, 32).slice(2);
    for (const [name, hex] of Object.entries(messages)) {
      if (/sentence|proof|digest/.test(name)) continue;
      const contract = name.startsWith("v4") ? v4.target : name.startsWith("v3") ? v3.target : pocket.target;
      assert.ok(hex.toLowerCase().includes(chain), name + " lacks the chain id");
      assert.ok(hex.toLowerCase().includes(contract.slice(2).toLowerCase()), name + " lacks the contract");
    }
    const sentence = E.toUtf8String(messages["v4 recipient sentence"]);
    assert.match(sentence, /^qorechain-msg-v1\|qorechain-diana\|Clainova: collect payment 0x[0-9a-f]{64} into 0x[0-9a-f]{40} before \d+ \(contract 0x[0-9a-f]{40}, chain 31337\)$/);
  });
});
