// ClainovaClaimsV5: every V4 rule (link secret, the recipient's own ML-DSA-87
// signature, k-of-n verifiers, guardian, refund tips) plus several assets with
// native QOR, linear vesting, a phone commitment bound into every attestation and
// a payout address the recipient names in their own signature.
// Signatures are real ML-DSA-87 made with @qorechain/pqc; the Hardhat doubles for
// pqcVerify (0x0a01) and pqcKeyStatus (0x0a02) are the same as for V4.
// A bank send of QOR (native QOR arriving without a call; the escrow has no receive
// or fallback) is simulated with ForceSendFixture, which selfdestructs into the
// escrow: the balance moves and no code runs at the escrow, as with a bank send.
const assert = require("node:assert/strict");
const hre = require("hardhat");
const E = require("ethers");
const NAME = "ClainovaClaimsV5";
(process.env.ESCROW_ONLY && process.env.ESCROW_ONLY !== NAME ? describe.skip : describe)("Clainova escrow v5", function () {
  this.timeout(300000);
  let artifacts, authority, rpc, sender, recipient, other, tokenA, tokenB, contract, check, registry, chainId;
  let verifiers, guardian, owner;
  let seq = 0;
  let tracked = [];
  const NATIVE = E.ZeroAddress;
  const DAY = 86400;
  const coder = E.AbiCoder.defaultAbiCoder();
  const addr = (n) => E.getAddress(E.toBeHex(n, 20));
  const rnd = () => E.hexlify(E.randomBytes(32));
  const commit = (secret) => E.keccak256(secret);
  const fresh = () => E.Wallet.createRandom().address;
  const idOf = (from, salt) => E.keccak256(coder.encode(["address", "bytes32"], [from, salt]));
  const send = (method, params = []) => hre.network.provider.send(method, params);
  const at = (t) => send("evm_setNextBlockTimestamp", [t]);
  const mineAt = async (t) => (await at(t), send("evm_mine"));
  // An independent model of the bytes V5 signs, written from the spec.
  const model = {
    message: (on, id, wallet, deadline, phone) =>
      coder.encode(
        ["bytes32", "uint256", "address", "bytes32", "address", "uint64", "bytes32"],
        [E.id("Clainova/collect/v5"), chainId, on.target, id, wallet, deadline, phone],
      ),
    recipient: (on, id, wallet, payTo, deadline) =>
      E.hexlify(
        E.toUtf8Bytes(
          "qorechain-msg-v1|qorechain-diana|Clainova: collect payment " + id.toLowerCase() + " as " + wallet.toLowerCase() +
            " into " + payTo.toLowerCase() + " before " + deadline + " (contract " + on.target.toLowerCase() + ", chain " + chainId + ")",
        ),
      ),
  };

  async function deploy(name, args = []) {
    const a = artifacts[name];
    const c = await new E.ContractFactory(a.abi, a.evm.bytecode.object, sender).deploy(...args);
    await c.waitForDeployment();
    return c;
  }
  const v5 = (assets, keys = [verifiers[0].publicKey], k = 1, g = guardian.publicKey) => deploy(NAME, [assets, keys, k, g]);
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
  const tokenAt = (a) => new E.Contract(a, artifacts.TokenFixture.abi, sender);
  const bal = (asset, who) => (asset === NATIVE ? rpc.getBalance(who) : tokenAt(asset).balanceOf(who));
  const event = (receipt, name, on = contract) =>
    receipt.logs
      .map((l) => {
        try {
          return on.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((e) => e?.name === name);
  async function deposit({ amount = 5000000n, seconds = 600, vest = 0, secret = rnd(), phone = rnd(), salt = E.toBeHex(++seq, 32) } = {}) {
    const d = { salt, amount, expiry: (await now()) + seconds, vestSeconds: vest, secretCommit: commit(secret), phoneCommit: phone };
    return { d, secret, phone };
  }
  async function opened(on, id, extra) {
    tracked.push({ on: on.target, id });
    const p = await on.payments(id);
    return { id, asset: p.asset, amount: p.amount, expiry: Number(p.expiry), vestStart: Number(p.vestStart), vest: Number(p.vestSeconds), ...extra };
  }
  async function fund({ asset = tokenA.target, from = sender, on = contract, value, ...rest } = {}) {
    const { d, secret, phone } = await deposit(rest);
    value ??= asset === NATIVE ? d.amount : 0n;
    const receipt = await (await on.connect(from).fund(asset, d, { value })).wait();
    return opened(on, idOf(from.address, d.salt), { secret, phone, salt: d.salt, receipt });
  }
  async function fundSent({ from = other, on = contract, ...rest } = {}) {
    const { d, secret, phone } = await deposit(rest);
    const receipt = await (await on.connect(from).fundSent(d)).wait();
    return opened(on, idOf(from.address, d.salt), { secret, phone, salt: d.salt, receipt });
  }
  // QOR arriving the way a bank send does: no call, no code run at the escrow.
  async function bankSend(to, value) {
    const f = await deploy("ForceSendFixture", [{ value }]);
    await (await f.push(to)).wait();
  }
  // Everything a recipient needs to claim `id` into `payTo`: attestations from the
  // chosen verifier slots and the recipient's own signature.
  async function proof(id, { slots = [0], wallet = recipient.address, payTo = wallet, key = owner, deadline, keys = [verifiers[0]], on = contract, phone } = {}) {
    deadline ??= (await now()) + 300;
    const bytes = phone === undefined ? await on.message(id, wallet, deadline) : model.message(on, id, wallet, deadline, phone);
    const attestations = [];
    for (let i = 0; i < keys.length; i++) attestations.push(slots.includes(i) ? await signed(keys[i], bytes) : "0x");
    const mine = await signed(key, await on.recipientMessage(id, wallet, payTo, deadline));
    return { deadline, attestations, mine, payTo };
  }
  const claim = (p, id, secret, who = recipient, on = contract, payTo = p.payTo) =>
    on.connect(who).claim(id, p.deadline, secret, p.attestations, p.mine, payTo);
  const assetList = () => [tokenA.target, NATIVE, tokenB.target];
  const units = (asset, n) => (asset === NATIVE ? BigInt(n) * 10n ** 12n : BigInt(n));
  // held[asset] is exactly what open and collected payments still owe, every
  // payment paid at most its amount, and the escrow holds at least what it owes.
  async function audit(on = contract, assets = assetList()) {
    const owed = new Map(assets.map((a) => [a, 0n]));
    for (const t of tracked.filter((t) => t.on === on.target)) {
      const p = await on.payments(t.id);
      assert.ok(p.paid <= p.amount, "paid more than the amount");
      if (p.state === 1n || p.state === 2n) owed.set(p.asset, (owed.get(p.asset) ?? 0n) + p.amount - p.paid);
      if (p.state === 1n) assert.equal(p.paid, 0n, "paid before collection");
    }
    for (const a of assets) {
      const held = await on.held(a);
      assert.equal(held, owed.get(a), "held differs from what is owed in " + a);
      assert.ok((await bal(a, on.target)) >= held, "balance below held in " + a);
    }
  }

  before(async () => {
    artifacts = await require("./harness.cjs").compiled([
      "contracts/ClainovaClaimsV5.sol",
      "contracts/ClainovaClaimsV4.sol",
      "tests/contract/Fixtures.sol",
    ]);
    ({ authority } = await import("../../server/network.mjs"));
    verifiers = [0, 1, 2].map(() => authority(E.randomBytes(32)));
    guardian = authority(E.randomBytes(32));
    owner = authority(E.randomBytes(32));
  });
  beforeEach(async () => {
    await require("./harness.cjs").freshChain();
    tracked = [];
    rpc = new E.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
    chainId = Number((await rpc.getNetwork()).chainId);
    [sender, recipient, other] = await Promise.all([0, 1, 2].map((i) => rpc.getSigner(i)));
    async function inject(name, n) {
      const a = artifacts[name];
      await send("hardhat_setCode", [addr(n), "0x" + a.evm.deployedBytecode.object]);
      return new E.Contract(addr(n), a.abi, sender);
    }
    check = await inject("VerificationFixture", 2561);
    registry = await inject("KeyRegistryFixture", 2562);
    tokenA = await deploy("TokenFixture");
    tokenB = await deploy("TokenFixture");
    contract = await v5([tokenA.target, tokenB.target]);
    for (const t of [tokenA, tokenB]) {
      await (await t.mint(sender.address, 10n ** 15n)).wait();
      await (await t.approve(contract.target, E.MaxUint256)).wait();
    }
    await (await registry.set(recipient.address, true, 1, owner.publicKey, true)).wait();
  });

  // ------------------------------------------------------------- set-up

  it("starts with its assets, verifier set, threshold, guardian and nothing held", async () => {
    assert.deepEqual([...(await contract.assets())], [tokenA.target, tokenB.target]);
    assert.equal(await contract.isAsset(tokenA.target), true);
    assert.equal(await contract.isAsset(tokenB.target), true);
    assert.equal(await contract.isAsset(NATIVE), false, "native QOR is asset 0, not a listed token");
    for (const a of assetList()) assert.equal(await contract.held(a), 0n);
    assert.equal(await contract.verifierCount(), 1n);
    assert.equal(await contract.verifierKey(0), verifiers[0].publicKey);
    assert.equal(await contract.threshold(), 1n);
    assert.equal(await contract.guardianKey(), guardian.publicKey);
    assert.equal(await contract.guardianNonce(), 0n);
    assert.equal(await contract.frozen(), false);
    assert.equal(await contract.MAX_VEST(), 365n * 86400n);
    assert.equal(await contract.REFUND_TIP_BPS(), 50n);
  });

  it("refuses bad asset lists: none, more than four, a duplicate, an address without code", async () => {
    const more = [];
    for (let i = 0; i < 3; i++) more.push((await deploy("TokenFixture")).target);
    const a = tokenA.target;
    for (const assets of [[], [a, tokenB.target, ...more], [a, a], [a, tokenB.target, a], [a, other.address], [NATIVE], [a, NATIVE]])
      await assert.rejects(v5(assets), /Invalid configuration/);
    const four = await v5([a, tokenB.target, more[0], more[1]]);
    assert.equal((await four.assets()).length, 4);
  });

  it("refuses bad verifier sets and guardian keys", async () => {
    const [a, b, c] = verifiers.map((v) => v.publicKey);
    const zero = "0x" + "00".repeat(2592);
    const assets = [tokenA.target];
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
      await assert.rejects(v5(assets, keys, k), /Invalid verifiers/);
    await assert.rejects(v5(assets, [a], 1, zero), /Invalid configuration/);
    await assert.rejects(v5(assets, [a], 1, "0x" + "11".repeat(2591)), /Invalid configuration/);
  });

  // ------------------------------------------------------------- funding

  it("funds each asset: tokens by transferFrom, native QOR with exactly its msg.value", async () => {
    for (const asset of assetList()) {
      const amount = units(asset, 5000000);
      const before = await bal(asset, contract.target);
      const f = await fund({ asset, amount, vest: 3600 });
      const p = await contract.payments(f.id);
      const block = await rpc.getBlock(f.receipt.blockNumber);
      assert.deepEqual(
        [p.sender, p.state, p.amount, p.paid, p.recipient, p.vestStart, p.vestSeconds, p.payTo, p.asset, p.secretCommit, p.phoneCommit],
        [sender.address, 1n, amount, 0n, NATIVE, BigInt(block.timestamp), 3600n, NATIVE, asset, commit(f.secret), f.phone],
      );
      assert.equal(await bal(asset, contract.target), before + amount);
      assert.equal(await contract.held(asset), amount);
      const ev = event(f.receipt, "Funded");
      assert.deepEqual([ev.args.id, ev.args.sender, ev.args.asset, ev.args.amount, ev.args.vestSeconds], [f.id, sender.address, asset, amount, 3600n]);
      await audit();
    }
  });

  it("refuses the wrong QOR: too little, too much or none for native, any at all with a token", async () => {
    const amount = units(NATIVE, 1000);
    for (const value of [amount - 1n, amount + 1n, 0n]) {
      const { d } = await deposit({ amount });
      await assert.rejects(contract.fund(NATIVE, d, { value }), /Wrong QOR amount/);
    }
    for (const token of [tokenA.target, tokenB.target]) {
      const { d } = await deposit();
      await assert.rejects(contract.fund(token, d, { value: 1n }), /Wrong QOR amount/);
      await assert.rejects(contract.fundMany(token, [d], { value: 1n }), /Wrong QOR amount/);
    }
    const batch = [(await deposit({ amount })).d, (await deposit({ amount })).d];
    await assert.rejects(contract.fundMany(NATIVE, batch, { value: 2n * amount - 1n }), /Wrong QOR amount/);
    await assert.rejects(contract.fundMany(NATIVE, batch, { value: 2n * amount + 1n }), /Wrong QOR amount/);
    await assert.rejects(contract.fundMany(NATIVE, batch, { value: amount }), /Wrong QOR amount/);
    for (const a of assetList()) assert.equal(await contract.held(a), 0n);
    assert.equal(await rpc.getBalance(contract.target), 0n);
    // The escrow takes no QOR except through fund, fundMany and a bank send.
    await assert.rejects(sender.sendTransaction({ to: contract.target, value: 1n }));
  });

  it("refuses an asset it was not deployed with", async () => {
    const stranger = await deploy("TokenFixture");
    await (await stranger.mint(sender.address, 1000)).wait();
    await (await stranger.approve(contract.target, 1000)).wait();
    for (const asset of [stranger.target, other.address, addr(2561)]) {
      const { d } = await deposit({ amount: 1000n });
      await assert.rejects(contract.fund(asset, d), /Asset not accepted/);
      await assert.rejects(contract.fundMany(asset, [d]), /Asset not accepted/);
    }
    assert.equal(await stranger.balanceOf(contract.target), 0n);
  });

  it("refuses invalid payments: zero amount, zero commitments, a bad expiry, a vest over a year, a duplicate", async () => {
    const t = await now();
    const base = async () => (await deposit({ amount: 1000n })).d;
    for (const change of [
      { amount: 0n },
      { secretCommit: E.ZeroHash },
      { phoneCommit: E.ZeroHash },
      { expiry: t },
      { expiry: t - 100 },
      { expiry: t + 31 * DAY },
      { vestSeconds: 365 * DAY + 1 },
      { vestSeconds: 2 ** 32 - 1 },
    ]) {
      for (const asset of [tokenA.target, NATIVE]) {
        const d = { ...(await base()), ...change };
        await assert.rejects(contract.fund(asset, d, { value: asset === NATIVE ? d.amount : 0n }), /Invalid payment/);
      }
      const d = { ...(await base()), ...change };
      await bankSend(contract.target, d.amount);
      await assert.rejects(contract.fundSent(d), /Invalid payment/);
    }
    // A vest of exactly a year is allowed.
    const year = await fund({ vest: 365 * DAY });
    assert.equal((await contract.payments(year.id)).vestSeconds, BigInt(365 * DAY));
    // The id is the sender and salt, whatever the asset: a salt works once.
    await assert.rejects(contract.fund(tokenA.target, { ...(await base()), salt: year.salt }), /Duplicate payment/);
    await assert.rejects(contract.fund(NATIVE, { ...(await base()), salt: year.salt }, { value: 1000n }), /Duplicate payment/);
    await audit();
  });

  it("funds a batch in one asset with one transfer, native QOR included", async () => {
    const tA = await bal(tokenA.target, sender.address);
    const rows = [];
    for (let i = 0; i < 10; i++) rows.push((await deposit({ amount: BigInt(1000 + i), vest: i * 100 })).d);
    const r = await (await contract.fundMany(tokenA.target, rows)).wait();
    assert.equal((r.logs.map((l) => contract.interface.parseLog(l)).filter((e) => e?.name === "Funded")).length, 10);
    const total = rows.reduce((s, d) => s + d.amount, 0n);
    assert.equal(await bal(tokenA.target, sender.address), tA - total);
    for (const d of rows) await opened(contract, idOf(sender.address, d.salt));
    const native = [];
    for (let i = 0; i < 5; i++) native.push((await deposit({ amount: units(NATIVE, 1000 + i) })).d);
    const sum = native.reduce((s, d) => s + d.amount, 0n);
    await (await contract.fundMany(NATIVE, native, { value: sum })).wait();
    for (const d of native) {
      const f = await opened(contract, idOf(sender.address, d.salt));
      assert.equal(f.asset, NATIVE);
    }
    assert.equal(await contract.held(tokenA.target), total);
    assert.equal(await contract.held(NATIVE), sum);
    assert.equal(await rpc.getBalance(contract.target), sum);
    await audit();
    await assert.rejects(contract.fundMany(tokenA.target, []), /Invalid batch/);
    const tooMany = [];
    for (let i = 0; i < 51; i++) tooMany.push((await deposit({ amount: 1n })).d);
    await assert.rejects(contract.fundMany(tokenA.target, tooMany), /Invalid batch/);
    // One bad entry undoes the whole batch.
    const good = (await deposit({ amount: 1n })).d;
    await assert.rejects(contract.fundMany(tokenB.target, [good, { ...(await deposit({ amount: 1n })).d, phoneCommit: E.ZeroHash }]), /Invalid payment/);
    assert.equal((await contract.payments(idOf(sender.address, good.salt))).state, 0n);
    assert.equal(await contract.held(tokenB.target), 0n);
  });

  it("books QOR sent without a call, and only QOR not yet booked", async () => {
    const q = (n) => E.parseEther(String(n));
    const funded = await fund({ asset: NATIVE, amount: q(3) });
    // 3 QOR held, none unbooked: fundSent can't count the held QOR again.
    await assert.rejects(fundSent({ amount: 1n }), /Send the QOR first/);
    await bankSend(contract.target, q(2));
    assert.equal(await rpc.getBalance(contract.target), q(5));
    assert.equal(await contract.held(NATIVE), q(3), "a bank send alone books nothing");
    await assert.rejects(fundSent({ amount: q(2) + 1n }), /Send the QOR first/);
    const a = await fundSent({ amount: q(1.5), vest: 1000 });
    const p = await contract.payments(a.id);
    assert.deepEqual([p.sender, p.asset, p.amount, p.state], [other.address, NATIVE, q(1.5), 1n]);
    assert.equal(await contract.held(NATIVE), q(4.5));
    await assert.rejects(fundSent({ amount: q(0.5) + 1n }), /Send the QOR first/);
    await fundSent({ amount: q(0.5) });
    assert.equal(await contract.held(NATIVE), q(5));
    await assert.rejects(fundSent({ amount: 1n }), /Send the QOR first/);
    await audit();
    // fundSent is not payable, and the QOR it books is paid out like any other.
    const data = contract.interface.encodeFunctionData("fundSent", [(await deposit({ amount: 1n })).d]);
    await assert.rejects(sender.sendTransaction({ to: contract.target, data, value: 1n }));
    const payee = fresh();
    await (await claim(await proof(funded.id, { payTo: payee }), funded.id, funded.secret)).wait();
    assert.equal(await rpc.getBalance(payee), q(3));
    await audit();
  });

  // ------------------------------------------------------------- messages

  it("signs bytes that match an independent model and the app's own builders", async () => {
    const { message } = await import("../../server/common.mjs");
    const { claimText, phoneCommit } = await import("../../web/escrow5.js");
    const phone = phoneCommit("+2348031234567", rnd());
    const f = await fund({ phone });
    const deadline = (await now()) + 300;
    for (const [wallet, payTo] of [
      [recipient.address, recipient.address],
      [recipient.address, E.getAddress("0x" + "ab".repeat(20))],
      [E.getAddress("0x" + "cd".repeat(20)), other.address],
    ]) {
      const att = await contract.message(f.id, wallet, deadline);
      assert.equal(att, model.message(contract, f.id, wallet, deadline, phone));
      assert.equal(att, message(chainId, contract.target, f.id, wallet, deadline, 5, phone));
      assert.equal(att.slice(-64), phone.slice(2), "the phone commitment is the last word");
      const mine = await contract.recipientMessage(f.id, wallet, payTo, deadline);
      assert.equal(mine, model.recipient(contract, f.id, wallet, payTo, deadline));
      assert.equal(E.toUtf8String(mine), "qorechain-msg-v1|qorechain-diana|" + claimText(f.id, wallet, payTo, deadline, contract.target, chainId));
    }
    console.log("      the recipient signs: " + E.toUtf8String(await contract.recipientMessage(f.id, recipient.address, other.address, deadline)));
  });

  it("separates its messages from V4's: a V4 attestation, recipient signature or guardian signature does nothing here", async () => {
    const v4 = await deploy("ClainovaClaimsV4", [tokenA.target, [verifiers[0].publicKey], 1, guardian.publicKey]);
    await (await tokenA.approve(v4.target, E.MaxUint256)).wait();
    const f = await fund({ amount: 1000n });
    await (await v4.fund(f.salt, 1000, f.expiry, commit(f.secret))).wait();
    const deadline = (await now()) + 300;
    const w = recipient.address;
    assert.notEqual(await v4.DOMAIN(), await contract.DOMAIN());
    assert.notEqual(await v4.ROTATE(), await contract.ROTATE());
    assert.notEqual(await v4.FREEZE(), await contract.FREEZE());
    assert.equal(await contract.DOMAIN(), E.id("Clainova/collect/v5"));
    assert.equal(await contract.ROTATE(), E.id("Clainova/rotate-verifiers/v5"));
    assert.equal(await contract.FREEZE(), E.id("Clainova/freeze-claims/v5"));
    // Same sender and salt, so the same payment id in both escrows.
    const m4 = await v4.message(f.id, w, deadline);
    const m5 = await contract.message(f.id, w, deadline);
    assert.notEqual(m4.slice(0, 66), m5.slice(0, 66), "the attestation bytes start differently");
    assert.notEqual((await v4.rotateMessage([verifiers[1].publicKey], 1, 0)).slice(0, 66), (await contract.rotateMessage([verifiers[1].publicKey], 1, 0)).slice(0, 66));
    assert.notEqual((await v4.freezeMessage(0)).slice(0, 66), (await contract.freezeMessage(0)).slice(0, 66));
    const r4 = E.toUtf8String(await v4.recipientMessage(f.id, w, deadline));
    const r5 = E.toUtf8String(await contract.recipientMessage(f.id, w, w, deadline));
    assert.notEqual(r4, r5);
    assert.ok(r5.includes(" as " + w.toLowerCase() + " into ") && !r4.includes(" as "));
    const att4 = await signed(verifiers[0], m4);
    const mine4 = await signed(owner, await v4.recipientMessage(f.id, w, deadline));
    const good = await proof(f.id, { deadline });
    await assert.rejects(claim({ ...good, mine: mine4 }, f.id, f.secret), /Invalid recipient signature/);
    await assert.rejects(claim({ ...good, attestations: [att4] }, f.id, f.secret), /Invalid attestation/);
    // And the other way: V5's signatures do nothing on V4.
    await assert.rejects(v4.connect(recipient).claim(f.id, deadline, f.secret, good.attestations, mine4), /Invalid attestation/);
    await assert.rejects(v4.connect(recipient).claim(f.id, deadline, f.secret, [att4], good.mine), /Invalid recipient signature/);
    const keys = [verifiers[1].publicKey];
    await assert.rejects(contract.rotateVerifiers(keys, 1, 0, await signed(guardian, await v4.rotateMessage(keys, 1, 0))), /Invalid guardian signature/);
    await assert.rejects(contract.freeze(0, await signed(guardian, await v4.freezeMessage(0))), /Invalid guardian signature/);
    await (await claim(good, f.id, f.secret)).wait();
    await (await v4.connect(recipient).claim(f.id, deadline, f.secret, [att4], mine4)).wait();
  });

  // ------------------------------------------------------------- claiming

  it("pays a lump sum in each asset to the wallet itself or to another address it names", async () => {
    for (const asset of assetList()) {
      for (const self of [true, false]) {
        const amount = units(asset, 5000000);
        const f = await fund({ asset, amount });
        const payTo = self ? recipient.address : fresh();
        const p = await proof(f.id, { payTo });
        const before = await bal(asset, payTo);
        const receipt = await (await claim(p, f.id, f.secret)).wait();
        const gas = asset === NATIVE && self ? receipt.fee : 0n;
        assert.equal(await bal(asset, payTo), before + amount - gas);
        const pay = await contract.payments(f.id);
        assert.deepEqual([pay.state, pay.recipient, pay.payTo, pay.paid], [2n, recipient.address, payTo, amount]);
        const ev = event(receipt, "Collected");
        assert.deepEqual([ev.args.id, ev.args.recipient, ev.args.payTo, ev.args.paid], [f.id, recipient.address, payTo, amount]);
        assert.equal(await contract.held(asset), 0n);
        await audit();
        await assert.rejects(claim(p, f.id, f.secret), /Payment closed/);
        await assert.rejects(contract.withdraw(f.id), /Nothing vested yet/);
      }
    }
  });

  it("streams each asset: claim pays what has vested, withdraw the rest as it vests, to payTo whoever calls", async () => {
    const vest = 10000;
    for (const asset of assetList()) {
      // Not a multiple of the vest, so rounding shows: always down.
      const amount = asset === NATIVE ? E.parseEther("1") + 7n : 1000000007n;
      const f = await fund({ asset, amount, seconds: 3600, vest });
      const expect = (t) => (amount * BigInt(Math.min(t, vest))) / BigInt(vest);
      const payee = fresh();
      const p = await proof(f.id, { payTo: payee, deadline: f.expiry });
      await mineAt(f.vestStart + 1000);
      assert.equal(await contract.vested(f.id), expect(1000));
      await at(f.vestStart + 2500);
      const r = await (await claim(p, f.id, f.secret)).wait();
      assert.equal(await bal(asset, payee), expect(2500));
      assert.equal(event(r, "Collected").args.paid, expect(2500));
      await audit();
      const otherBefore = await bal(asset, other.address);
      let fees = 0n;
      for (const t of [5000, 9999, 10000]) {
        const before = await bal(asset, payee);
        await at(f.vestStart + t);
        const rr = await (await contract.connect(other).withdraw(f.id)).wait();
        fees += rr.fee;
        assert.equal(await bal(asset, payee), expect(t), "paid to payTo at " + t);
        const ev = event(rr, "Withdrawn");
        assert.deepEqual([ev.args.id, ev.args.payTo, ev.args.paid], [f.id, payee, expect(t) - before]);
        assert.equal((await contract.payments(f.id)).paid, expect(t));
        await audit();
      }
      assert.ok(expect(9999) < amount, "one second before the end is not everything");
      assert.equal(await bal(asset, payee), amount);
      assert.equal(await bal(asset, other.address), otherBefore - (asset === NATIVE ? fees : 0n), "the caller gets nothing");
      assert.equal(await contract.vested(f.id), amount);
      await at(f.vestStart + vest + 1);
      await assert.rejects(contract.connect(other).withdraw(f.id), /Nothing vested yet/);
      await mineAt(f.vestStart + 400 * DAY);
      assert.equal(await contract.vested(f.id), amount, "never more than the amount");
    }
  });

  it("pays nothing before anything vests, and withdraw refuses until more has vested", async () => {
    const f = await fund({ amount: 1000n, vest: 100000 });
    await assert.rejects(contract.withdraw(f.id), /Not collected/);
    await assert.rejects(contract.withdraw(rnd()), /Not collected/);
    const payee = fresh();
    const p = await proof(f.id, { payTo: payee });
    await at(f.vestStart + 50);
    const r = await (await claim(p, f.id, f.secret)).wait();
    assert.equal(event(r, "Collected").args.paid, 0n);
    assert.equal((await contract.payments(f.id)).state, 2n);
    await at(f.vestStart + 60);
    await assert.rejects(contract.withdraw(f.id), /Nothing vested yet/);
    await at(f.vestStart + 100);
    await (await contract.withdraw(f.id)).wait();
    assert.equal(await tokenA.balanceOf(payee), 1n);
    await at(f.vestStart + 150);
    await assert.rejects(contract.withdraw(f.id), /Nothing vested yet/);
    await at(f.vestStart + 99999);
    await (await contract.withdraw(f.id)).wait();
    assert.equal(await tokenA.balanceOf(payee), 999n);
    await at(f.vestStart + 100000);
    await (await contract.withdraw(f.id)).wait();
    assert.equal(await tokenA.balanceOf(payee), 1000n);
    await audit();
    // A refunded payment can't be withdrawn either.
    const g = await fund({ seconds: 60, vest: 10 });
    await at(g.expiry);
    await (await contract.refund(g.id)).wait();
    await assert.rejects(contract.withdraw(g.id), /Not collected/);
  });

  it("lets the recipient's own wallet redirect a stream whose payout address can't receive, and nobody else", async () => {
    // Collected before anything vested, into a contract that refuses QOR: the claim
    // pays nothing, so the bad address only shows up at the first withdrawal.
    const catcher = await deploy("NativeReentrantFixture");
    await (await catcher.arm(contract.target, contract.interface.encodeFunctionData("withdraw", [E.ZeroHash]), true)).wait();
    const amount = 1000n;
    const f = await fund({ asset: NATIVE, amount, seconds: 3600, vest: 1000000 });
    const unclaimed = await fund({ asset: NATIVE, amount: 5n, seconds: 3600 });
    const p = await proof(f.id, { payTo: catcher.target, deadline: f.expiry });
    const claimed = await (await claim(p, f.id, f.secret)).wait();
    assert.equal(event(claimed, "Collected").args.paid, 0n, "nothing had vested, so the address was never tried");
    await at(f.vestStart + 500000);
    await assert.rejects(contract.withdraw(f.id), /Payout failed/);
    // Only the wallet that collected may move it, and never to zero or the escrow.
    await assert.rejects(contract.connect(other).redirect(f.id, fresh()), /Only the recipient/);
    await assert.rejects(contract.connect(sender).redirect(f.id, fresh()), /Only the recipient/);
    await assert.rejects(contract.connect(recipient).redirect(f.id, E.ZeroAddress), /Invalid payout address/);
    await assert.rejects(contract.connect(recipient).redirect(f.id, contract.target), /Invalid payout address/);
    await assert.rejects(contract.connect(recipient).redirect(unclaimed.id, fresh()), /Only the recipient/);
    const payee = fresh();
    const r = await (await contract.connect(recipient).redirect(f.id, payee)).wait();
    assert.equal(event(r, "Redirected").args.payTo, payee);
    await at(f.vestStart + 1000000);
    await (await contract.connect(other).withdraw(f.id)).wait();
    assert.equal(await rpc.getBalance(payee), amount, "the whole stream reached the new address");
    assert.equal((await contract.payments(f.id)).paid, amount);
    await audit();
  });

  it("refuses claims on closed or missing payments, at or past the deadline, and with a wrong secret", async () => {
    const f = await fund({ seconds: 600 });
    await assert.rejects(claim(await proof(rnd()), rnd(), f.secret), /Payment closed/);
    const late = await proof(f.id, { deadline: f.expiry + 1 });
    await assert.rejects(claim(late, f.id, f.secret), /Signature expired/);
    for (const wrong of [E.ZeroHash, rnd(), E.toBeHex(BigInt(f.secret) ^ 1n, 32)]) {
      const p = await proof(f.id);
      await assert.rejects(claim(p, f.id, wrong), /Wrong link secret/);
    }
    const p = await proof(f.id);
    await at(p.deadline);
    await assert.rejects(claim(p, f.id, f.secret), /Signature expired/);
    await send("evm_mine");
    // A payment refunded at expiry is closed.
    const g = await fund({ seconds: 60 });
    const q = await proof(g.id, { deadline: g.expiry });
    await at(g.expiry);
    await (await contract.connect(other).refund(g.id)).wait();
    await assert.rejects(claim(q, g.id, g.secret), /Payment closed|Signature expired/);
    const h = await fund({ seconds: 600 });
    await (await claim(await proof(h.id), h.id, h.secret)).wait();
    await assert.rejects(claim(await proof(h.id), h.id, h.secret), /Payment closed/);
    await audit();
  });

  it("refuses a payout to address zero or to the escrow itself, even when the recipient signed it", async () => {
    for (const asset of [tokenA.target, NATIVE]) {
      const f = await fund({ asset, amount: units(asset, 1000) });
      for (const payTo of [NATIVE, contract.target]) {
        const p = await proof(f.id, { payTo });
        await assert.rejects(claim(p, f.id, f.secret), /Invalid payout address/);
      }
      await (await claim(await proof(f.id, { payTo: other.address }), f.id, f.secret)).wait();
    }
    await audit();
  });

  it("refuses a wallet without a registered, active, possession-proven ML-DSA-87 key", async () => {
    const f = await fund();
    const p = await proof(f.id);
    for (const [active, algorithm, proven] of [[false, 1, true], [true, 2, true], [true, 1, false]]) {
      await (await registry.set(recipient.address, active, algorithm, owner.publicKey, proven)).wait();
      await assert.rejects(claim(p, f.id, f.secret), /Register a possession-proven ML-DSA key/);
    }
  });

  it("refuses a recipient signature that is missing, by another key, for another wallet, or for another payTo", async () => {
    const f = await fund({ asset: NATIVE, amount: units(NATIVE, 1000) });
    const payee = fresh();
    const thief = fresh();
    const good = await proof(f.id, { payTo: payee });
    await assert.rejects(claim({ ...good, mine: "0x" }, f.id, f.secret), /Invalid recipient signature/);
    await assert.rejects(claim({ ...good, mine: "0x" + "11".repeat(4627) }, f.id, f.secret), /Invalid recipient signature/);
    await assert.rejects(claim({ ...good, mine: "0x" + "11".repeat(4626) }, f.id, f.secret), /Invalid recipient signature/);
    const stranger = authority(E.randomBytes(32));
    await assert.rejects(claim(await proof(f.id, { key: stranger, payTo: payee }), f.id, f.secret), /Invalid recipient signature/);
    // The recipient's own key signed, but for a different wallet.
    const forOther = await signed(owner, await contract.recipientMessage(f.id, other.address, payee, good.deadline));
    await assert.rejects(claim({ ...good, mine: forOther }, f.id, f.secret), /Invalid recipient signature/);
    // The recipient signed payout into `payee`: the same signature can't send it anywhere else.
    for (const to of [thief, recipient.address, other.address]) await assert.rejects(claim(good, f.id, f.secret, recipient, contract, to), /Invalid recipient signature/);
    // A third party holding the secret and every signature still can't collect.
    await (await registry.set(other.address, true, 1, stranger.publicKey, true)).wait();
    await assert.rejects(claim(good, f.id, f.secret, other), /Invalid recipient signature/);
    await (await claim(good, f.id, f.secret)).wait();
    assert.equal(await rpc.getBalance(payee), units(NATIVE, 1000));
    assert.equal(await rpc.getBalance(thief), 0n);
  });

  it("binds each attestation to the payment's phone commitment, the wallet and the payment", async () => {
    const f = await fund();
    const deadline = (await now()) + 300;
    // Signed over the right bytes, built independently: accepted below.
    const right = await proof(f.id, { deadline, phone: f.phone });
    // The same payment, wallet and deadline, but another phone commitment.
    const otherPhone = await proof(f.id, { deadline, phone: rnd() });
    await assert.rejects(claim({ ...right, attestations: otherPhone.attestations }, f.id, f.secret), /Invalid attestation/);
    // Another wallet.
    const otherWallet = await signed(verifiers[0], await contract.message(f.id, other.address, deadline));
    await assert.rejects(claim({ ...right, attestations: [otherWallet] }, f.id, f.secret), /Invalid attestation/);
    // Another payment with the same phone commitment.
    const g = await fund({ phone: f.phone });
    const otherPayment = await signed(verifiers[0], await contract.message(g.id, recipient.address, deadline));
    await assert.rejects(claim({ ...right, attestations: [otherPayment] }, f.id, f.secret), /Invalid attestation/);
    // The wrong verifier, none, or too many slots.
    await assert.rejects(claim(await proof(f.id, { deadline, keys: [authority(E.randomBytes(32))] }), f.id, f.secret), /Invalid attestation/);
    await assert.rejects(claim({ ...right, attestations: [] }, f.id, f.secret), /Invalid attestation/);
    await assert.rejects(claim({ ...right, attestations: ["0x"] }, f.id, f.secret), /Invalid attestation/);
    await assert.rejects(claim({ ...right, attestations: [right.attestations[0], "0x"] }, f.id, f.secret), /Invalid attestation/);
    await (await claim(right, f.id, f.secret)).wait();
    assert.equal(await tokenA.balanceOf(recipient.address), 5000000n);
  });

  it("needs k of n verifiers: 2 of 3 passes, 1 of 3 and a signature in the wrong slot fail", async () => {
    const two = await v5([tokenA.target], verifiers.map((v) => v.publicKey), 2);
    await (await tokenA.approve(two.target, E.MaxUint256)).wait();
    const a = await fund({ on: two });
    const one = await proof(a.id, { slots: [1], keys: verifiers, on: two });
    await assert.rejects(claim(one, a.id, a.secret, recipient, two), /Invalid attestation/);
    const zero = await proof(a.id, { slots: [0], keys: verifiers, on: two });
    await assert.rejects(claim({ ...zero, attestations: ["0x", zero.attestations[0], "0x"] }, a.id, a.secret, recipient, two), /Invalid attestation/);
    const pair = await proof(a.id, { slots: [0, 2], keys: verifiers, on: two });
    await assert.rejects(claim({ ...pair, attestations: [pair.attestations[0], pair.attestations[0], "0x"] }, a.id, a.secret, recipient, two), /Invalid attestation/);
    await (await claim(pair, a.id, a.secret, recipient, two)).wait();
    assert.equal(await tokenA.balanceOf(recipient.address), 5000000n);
    await audit(two, [tokenA.target]);
  });

  // ------------------------------------------------------------- refunds

  it("refunds each asset after expiry: the sender gets everything, anyone else keeps 0.5% with no cap", async () => {
    for (const asset of assetList()) {
      const amount = units(asset, 4000000);
      const big = asset === NATIVE ? E.parseEther("1000") : 10n ** 12n;
      const byOther = await fund({ asset, amount, seconds: 60 });
      const large = await fund({ asset, amount: big, seconds: 60, vest: 30 });
      const own = await fund({ asset, amount, seconds: 60 });
      await assert.rejects(contract.connect(other).refund(byOther.id), /Refund unavailable/);
      await at(byOther.expiry - 1);
      await assert.rejects(contract.connect(other).refund(byOther.id), /Refund unavailable/);
      await at(own.expiry);
      const senderStart = await bal(asset, sender.address);
      const otherStart = await bal(asset, other.address);
      let otherFees = 0n;
      const r = await (await contract.connect(other).refund(byOther.id)).wait();
      otherFees += r.fee;
      const ev = event(r, "Refunded");
      assert.deepEqual([ev.args.id, ev.args.sender, ev.args.caller, ev.args.tip], [byOther.id, sender.address, other.address, (amount * 50n) / 10000n]);
      const r2 = await (await contract.connect(other).refund(large.id)).wait();
      otherFees += r2.fee;
      assert.equal(event(r2, "Refunded").args.tip, (big * 50n) / 10000n, "no cap in V5");
      const gas = asset === NATIVE ? otherFees : 0n;
      assert.equal(await bal(asset, other.address), otherStart + (amount * 50n) / 10000n + (big * 50n) / 10000n - gas);
      assert.equal(await bal(asset, sender.address), senderStart + amount - (amount * 50n) / 10000n + big - (big * 50n) / 10000n);
      const before = await bal(asset, sender.address);
      const ownReceipt = await (await contract.refund(own.id)).wait();
      assert.equal(event(ownReceipt, "Refunded").args.tip, 0n, "the sender never tips itself");
      assert.equal(await bal(asset, sender.address), before + amount - (asset === NATIVE ? ownReceipt.fee : 0n));
      assert.equal((await contract.payments(own.id)).state, 3n);
      for (const f of [byOther, large, own]) await assert.rejects(contract.connect(other).refund(f.id), /Refund unavailable/);
      assert.equal(await contract.held(asset), 0n);
      assert.equal(await bal(asset, contract.target), 0n);
      await audit();
    }
    await assert.rejects(contract.refund(rnd()), /Refund unavailable/);
  });

  it("never refunds a collected payment, lump sum or stream, and the stream goes on paying", async () => {
    const lump = await fund({ asset: NATIVE, amount: units(NATIVE, 1000), seconds: 600 });
    await (await claim(await proof(lump.id, { payTo: fresh() }), lump.id, lump.secret)).wait();
    const stream = await fund({ amount: 1000n, seconds: 600, vest: 2000 });
    const payee = fresh();
    const p = await proof(stream.id, { payTo: payee, deadline: stream.expiry });
    await at(stream.vestStart + 100);
    await (await claim(p, stream.id, stream.secret)).wait();
    await at(stream.expiry + 1);
    for (const f of [lump, stream]) {
      await assert.rejects(contract.connect(other).refund(f.id), /Refund unavailable/);
      await assert.rejects(contract.refund(f.id), /Refund unavailable/);
    }
    await at(stream.vestStart + 2000);
    await (await contract.connect(other).withdraw(stream.id)).wait();
    assert.equal(await tokenA.balanceOf(payee), 1000n);
    await audit();
  });

  // ------------------------------------------------------------- guardian

  it("rotates to a new verifier set and threshold, and old attestations stop at once", async () => {
    const f = await fund();
    const old = await proof(f.id);
    const keys = [verifiers[1].publicKey, verifiers[2].publicKey];
    const sig = await signed(guardian, await contract.rotateMessage(keys, 2, 0));
    const receipt = await (await contract.connect(other).rotateVerifiers(keys, 2, 0, sig)).wait();
    const ev = event(receipt, "VerifiersRotated");
    assert.equal(ev.args.threshold, 2n);
    assert.equal(ev.args.keysHash, E.keccak256(coder.encode(["bytes[]"], [keys])));
    assert.equal(await contract.verifierCount(), 2n);
    assert.equal(await contract.threshold(), 2n);
    assert.equal(await contract.guardianNonce(), 1n);
    await assert.rejects(claim(old, f.id, f.secret), /Invalid attestation/);
    await (await claim(await proof(f.id, { keys: [verifiers[1], verifiers[2]], slots: [0, 1] }), f.id, f.secret)).wait();
  });

  it("uses each guardian signature once, and only the guardian's", async () => {
    const keys = [verifiers[1].publicKey];
    for (const by of [verifiers[0], owner]) {
      const forged = await signed(by, await contract.rotateMessage(keys, 1, 0));
      await assert.rejects(contract.rotateVerifiers(keys, 1, 0, forged), /Invalid guardian signature/);
    }
    await assert.rejects(contract.rotateVerifiers(keys, 1, 0, "0x" + "11".repeat(4627)), /Invalid guardian signature/);
    const sig = await signed(guardian, await contract.rotateMessage(keys, 1, 0));
    await (await contract.rotateVerifiers(keys, 1, 0, sig)).wait();
    await assert.rejects(contract.rotateVerifiers(keys, 1, 0, sig), /Stale nonce/);
    // A future nonce is refused too.
    await assert.rejects(contract.freeze(5, await signed(guardian, await contract.freezeMessage(5))), /Stale nonce/);
    // A signature for one set can't install another.
    const two = [verifiers[2].publicKey];
    await assert.rejects(contract.rotateVerifiers(two, 1, 1, await signed(guardian, await contract.rotateMessage(keys, 1, 1))), /Invalid guardian signature/);
    // A rotation signature isn't a freeze signature.
    await assert.rejects(contract.freeze(1, await signed(guardian, await contract.rotateMessage(keys, 1, 1))), /Invalid guardian signature/);
    // The guardian can't install a bad set either.
    const bad = [verifiers[1].publicKey, verifiers[1].publicKey];
    await assert.rejects(contract.rotateVerifiers(bad, 1, 1, await signed(guardian, await contract.rotateMessage(bad, 1, 1))), /Invalid verifiers/);
    const withGuardian = [guardian.publicKey];
    await assert.rejects(contract.rotateVerifiers(withGuardian, 1, 1, await signed(guardian, await contract.rotateMessage(withGuardian, 1, 1))), /Invalid verifiers/);
    assert.equal(await contract.guardianNonce(), 1n);
  });

  it("freezes claims until the next rotation, while funding, withdrawals and refunds go on", async () => {
    const stream = await fund({ asset: NATIVE, amount: units(NATIVE, 1000), seconds: 900, vest: 1000 });
    const payee = fresh();
    await (await claim(await proof(stream.id, { payTo: payee }), stream.id, stream.secret)).wait();
    const f = await fund({ seconds: 5000 });
    const p = await proof(f.id);
    await (await contract.freeze(0, await signed(guardian, await contract.freezeMessage(0)))).wait();
    assert.equal(await contract.frozen(), true);
    await assert.rejects(claim(p, f.id, f.secret), /Claims frozen/);
    const later = await fund({ asset: NATIVE, amount: units(NATIVE, 5), seconds: 60 });
    await at(later.expiry);
    await (await contract.connect(other).refund(later.id)).wait();
    await at(stream.vestStart + 1000);
    await (await contract.withdraw(stream.id)).wait();
    assert.equal(await rpc.getBalance(payee), units(NATIVE, 1000), "a freeze never holds back collected money");
    const keys = [verifiers[0].publicKey];
    await (await contract.rotateVerifiers(keys, 1, 1, await signed(guardian, await contract.rotateMessage(keys, 1, 1)))).wait();
    assert.equal(await contract.frozen(), false);
    await (await claim(await proof(f.id), f.id, f.secret)).wait();
    await audit();
  });

  // ------------------------------------------------------------- re-entry

  it("refuses a payTo contract that re-enters withdraw, claim or refund while it receives QOR", async () => {
    const catcher = await deploy("NativeReentrantFixture");
    const reentrant = E.hexlify(contract.interface.encodeErrorResult("Error", ["Reentrant call"]));
    const amount = units(NATIVE, 1000000);
    const f = await fund({ asset: NATIVE, amount, seconds: 3600, vest: 1000 });
    const expired = await fund({ asset: NATIVE, amount: units(NATIVE, 7), seconds: 30 });
    const p = await proof(f.id, { payTo: catcher.target, deadline: f.expiry });
    const iface = contract.interface;
    const tries = [
      iface.encodeFunctionData("withdraw", [f.id]),
      iface.encodeFunctionData("claim", [f.id, p.deadline, f.secret, p.attestations, p.mine, catcher.target]),
      iface.encodeFunctionData("refund", [expired.id]),
      iface.encodeFunctionData("fundMany", [NATIVE, [(await deposit({ amount: 0n })).d]]),
    ];
    const vested = (t) => (amount * BigInt(Math.min(t, 1000))) / 1000n;
    // Strict: the re-entry is refused, the catcher refuses the QOR, so the payout fails.
    await (await catcher.arm(contract.target, tries[0], true)).wait();
    await at(f.vestStart + 100);
    await assert.rejects(claim(p, f.id, f.secret), /Payout failed/);
    assert.equal((await contract.payments(f.id)).state, 1n);
    // Probe: the catcher records the escrow's answer and keeps the QOR.
    await (await catcher.arm(contract.target, tries[0], false)).wait();
    await at(f.vestStart + 200);
    await (await claim(p, f.id, f.secret)).wait();
    assert.equal(await catcher.tried(), true);
    assert.equal(await catcher.lastError(), reentrant);
    assert.equal(await rpc.getBalance(catcher.target), vested(200), "paid once");
    let t = 200;
    for (const payload of tries) {
      await (await catcher.arm(contract.target, payload, false)).wait();
      t += 100;
      await at(f.vestStart + t);
      await (await contract.connect(other).withdraw(f.id)).wait();
      assert.equal(await catcher.tried(), true);
      assert.equal(await catcher.lastError(), reentrant);
      assert.equal(await rpc.getBalance(catcher.target), vested(t));
      assert.equal((await contract.payments(f.id)).paid, vested(t));
    }
    assert.equal((await contract.payments(expired.id)).state, 1n, "the re-entered refund did nothing");
    // Strict again: the whole withdraw fails and nothing moves.
    await (await catcher.arm(contract.target, tries[0], true)).wait();
    await at(f.vestStart + 900);
    await assert.rejects(contract.withdraw(f.id), /Payout failed/);
    assert.equal((await contract.payments(f.id)).paid, vested(t));
    await audit();
  });

  it("refuses a sender contract that re-enters while its refund arrives", async () => {
    const catcher = await deploy("NativeReentrantFixture");
    const reentrant = E.hexlify(contract.interface.encodeErrorResult("Error", ["Reentrant call"]));
    const amount = units(NATIVE, 1000000);
    const { d } = await deposit({ amount, seconds: 60 });
    await (await catcher.exec(contract.target, contract.interface.encodeFunctionData("fund", [NATIVE, d]), { value: amount })).wait();
    const id = idOf(catcher.target, d.salt);
    await opened(contract, id);
    const second = await deposit({ amount, seconds: 60 });
    await (await catcher.exec(contract.target, contract.interface.encodeFunctionData("fund", [NATIVE, second.d]), { value: amount })).wait();
    const id2 = idOf(catcher.target, second.d.salt);
    await opened(contract, id2);
    await at(Number(second.d.expiry) + 1);
    await (await catcher.arm(contract.target, contract.interface.encodeFunctionData("refund", [id2]), false)).wait();
    await (await contract.connect(other).refund(id)).wait();
    assert.equal(await catcher.lastError(), reentrant);
    assert.equal(await rpc.getBalance(catcher.target), amount - (amount * 50n) / 10000n);
    assert.equal((await contract.payments(id2)).state, 1n);
    await (await catcher.arm(contract.target, contract.interface.encodeFunctionData("refund", [id2]), true)).wait();
    await assert.rejects(contract.connect(other).refund(id2), /Refund failed/);
    assert.equal((await contract.payments(id2)).state, 1n);
    await audit();
  });

  it("refuses a token that re-enters during a payout, and one that returns false; accepts one that returns nothing", async () => {
    const probe = await deploy("ReentrantProbeFixture");
    const esc = await v5([probe.target]);
    await (await probe.mint(sender.address, 1000)).wait();
    await (await probe.approve(esc.target, 1000)).wait();
    const f = await fund({ asset: probe.target, amount: 100n, on: esc, vest: 100, seconds: 600 });
    await (await probe.arm(esc.target, esc.interface.encodeFunctionData("withdraw", [f.id]))).wait();
    const p = await proof(f.id, { on: esc, payTo: other.address, deadline: f.expiry });
    await at(f.vestStart + 50);
    await (await claim(p, f.id, f.secret, recipient, esc)).wait();
    assert.equal(await probe.tried(), true);
    assert.equal(await probe.lastError(), esc.interface.encodeErrorResult("Error", ["Reentrant call"]));
    assert.equal((await esc.payments(f.id)).paid, 50n);
    const bad = await deploy("FalseTokenFixture");
    const escBad = await v5([bad.target]);
    await assert.rejects(escBad.fund(bad.target, (await deposit({ amount: 1n })).d), /Deposit failed/);
    const silent = await deploy("SilentTokenFixture");
    const escSilent = await v5([silent.target]);
    await (await silent.mint(sender.address, 1000)).wait();
    await (await silent.approve(escSilent.target, 1000)).wait();
    const s = await fund({ asset: silent.target, amount: 1000n, on: escSilent });
    await (await claim(await proof(s.id, { on: escSilent }), s.id, s.secret, recipient, escSilent)).wait();
    assert.equal(await silent.balanceOf(recipient.address), 1000n);
  });

  // ------------------------------------------------------------- accounting

  // Shorter under the mutation check, which runs this suite once per mutant.
  const STEPS = process.env.MUTATION ? 60 : 150;
  it("keeps held equal to what is owed in every asset through " + STEPS + " random steps", async function () {
    this.timeout(900000);
    let state = 11;
    const rand = (n) => ((state = (state * 48271) % 2147483647) % n);
    const list = [tokenA.target, tokenB.target, NATIVE];
    const owed = new Map(list.map((a) => [a, 0n]));
    let unbooked = 0n;
    const open = new Map();
    const streams = new Map();
    const vestedAt = (f, t) => (f.vest === 0 ? f.amount : (f.amount * BigInt(Math.min(t - f.vestStart, f.vest))) / BigInt(f.vest));
    const blockTime = async (r) => (await rpc.getBlock(r.blockNumber)).timestamp;
    let counts = { fund: 0, fundSent: 0, claim: 0, withdraw: 0, refund: 0 };
    for (let step = 0; step < STEPS; step++) {
      const action = rand(9);
      if (action <= 1 || open.size === 0) {
        const asset = list[rand(3)];
        const amount = asset === NATIVE ? BigInt(1 + rand(1000000000)) * 1000n : BigInt(1 + rand(3000000));
        const f = await fund({ asset, amount, seconds: 120 + rand(600), vest: rand(2) ? 0 : 1 + rand(3000) });
        open.set(f.id, f);
        owed.set(asset, owed.get(asset) + amount);
        counts.fund++;
      } else if (action === 2) {
        const v = BigInt(1 + rand(1000000)) * 1000000n;
        await bankSend(contract.target, v);
        unbooked += v;
      } else if (action === 3 && unbooked > 0n) {
        const amount = 1n + (BigInt(rand(1000000)) * unbooked) / 1000000n;
        const f = await fundSent({ amount: amount > unbooked ? unbooked : amount, seconds: 120 + rand(600), vest: rand(2) ? 0 : 1 + rand(3000) });
        open.set(f.id, f);
        owed.set(NATIVE, owed.get(NATIVE) + f.amount);
        unbooked -= f.amount;
        counts.fundSent++;
      } else if (action === 4 || action === 5) {
        const [id, f] = [...open][rand(open.size)];
        const payTo = fresh();
        let r;
        try {
          const p = await proof(id, { payTo, deadline: Math.min((await now()) + 60, f.expiry) });
          r = await (await claim(p, id, f.secret)).wait();
        } catch {}
        if (r) {
          const paid = vestedAt(f, await blockTime(r));
          assert.equal(await bal(f.asset, payTo), paid, "claim paid what had vested");
          open.delete(id);
          streams.set(id, { f, paid, payTo });
          owed.set(f.asset, owed.get(f.asset) - paid);
          counts.claim++;
        }
      } else if (action === 6 && streams.size > 0) {
        const [id, s] = [...streams][rand(streams.size)];
        let r;
        try {
          r = await (await contract.connect(other).withdraw(id)).wait();
        } catch {}
        if (r) {
          const total = vestedAt(s.f, await blockTime(r));
          assert.ok(total > s.paid);
          assert.equal(await bal(s.f.asset, s.payTo), total, "withdraw paid up to what had vested");
          owed.set(s.f.asset, owed.get(s.f.asset) - (total - s.paid));
          s.paid = total;
          counts.withdraw++;
        }
      } else if (action === 7) {
        const [id, f] = [...open][rand(open.size)];
        let r;
        try {
          r = await (await contract.connect(other).refund(id)).wait();
        } catch {}
        if (r) {
          assert.ok((await blockTime(r)) >= f.expiry);
          open.delete(id);
          owed.set(f.asset, owed.get(f.asset) - f.amount);
          counts.refund++;
        }
      } else {
        await send("evm_increaseTime", [rand(400)]);
        await send("evm_mine");
      }
      for (const a of list) {
        assert.equal(await contract.held(a), owed.get(a), "held, step " + step);
        assert.equal(await bal(a, contract.target), owed.get(a) + (a === NATIVE ? unbooked : 0n), "balance, step " + step);
      }
    }
    await audit(contract, list);
    console.log("      random steps: " + Object.entries(counts).map(([k, v]) => k + " " + v).join(", "));
    for (const k of ["fund", "claim", "refund"]) assert.ok(counts[k] > 0, "the walk exercised " + k);
  });
});
