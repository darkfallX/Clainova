// ClainovaClaimsV5 on the server: salted phone commitments, two verifier keys,
// several assets, streams, and the relay rules for V5 calls and native QOR.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Wallet, ZeroAddress, getBytes, id as hashText, AbiCoder, keccak256 } from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import { openStore } from "../server/store.mjs";
import { service } from "../server/service.mjs";
import { authority } from "../server/network.mjs";
import { message } from "../server/common.mjs";
import { allowedTransaction } from "../server/native.mjs";
import { crossVmMsg, bankSendMsg, qorAddress } from "../web/native.js";
import {
  ASSETS,
  FUSD,
  toChain,
  fromChain,
  phoneCommit,
  claimText,
  fundData,
  fundSentData,
  fundManyData,
  claimData,
  withdrawData,
  redirectData,
  vestedNow,
} from "../web/escrow5.js";

const FBTC = "0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A";
const FETH = "0x02292293c13880a26242690eb70a0e42B8E91c28";

test("amounts scale to each asset's decimals and back, refusing dust", () => {
  assert.equal(toChain(FUSD, 1500000), 1500000n);
  assert.equal(toChain(FBTC, 1500000), 150000000n);
  assert.equal(toChain(FETH, 1), 1000000000000n);
  assert.equal(toChain(ZeroAddress, 2000000), 2000000000000000000n);
  assert.equal(fromChain(FETH, 1000000000000n * 7n), 7);
  assert.ok(Number.isNaN(fromChain(FETH, 1000000000001n)), "a deposit that isn't a whole millionth is refused");
  assert.deepEqual(Object.values(ASSETS).map((a) => a.symbol), ["fUSD", "fBTC", "fETH", "QOR"]);
});

test("streams vest linearly from funding and never exceed the amount", () => {
  const row = { amount: 7000000, vestSeconds: 700, vestStart: 1000 };
  assert.equal(vestedNow(row, 1000), 0);
  assert.equal(vestedNow(row, 1350), 3500000);
  assert.equal(vestedNow(row, 1700), 7000000);
  assert.equal(vestedNow(row, 99999), 7000000);
  assert.equal(vestedNow({ amount: 5, vestSeconds: 0 }, 0), 5);
  // Large amounts over long streams stay exact.
  assert.equal(vestedNow({ amount: 10000e6, vestSeconds: 7776000, vestStart: 0 }, 3888000), 5000e6);
});

test("the V5 verifier message adds the phone commitment under its own domain", () => {
  const contract = Wallet.createRandom().address,
    wallet = Wallet.createRandom().address,
    claim = "0x" + "ab".repeat(32),
    commit = "0x" + "07".repeat(32);
  const v4 = message(9800, contract, claim, wallet, 1767225600, 4);
  const v5 = message(9800, contract, claim, wallet, 1767225600, 5, commit);
  assert.equal(getBytes(v5).length, 7 * 32);
  assert.equal(v5.slice(2, 66), hashText("Clainova/collect/v5").slice(2));
  assert.equal(v5.slice(66, 386), v4.slice(66));
  assert.equal(v5.slice(386), commit.slice(2));
  // A different number gives a different commitment, and the salt hides it.
  const salt = "0x" + "11".repeat(32);
  assert.notEqual(phoneCommit("+2348012345678", salt), phoneCommit("+2348012345679", salt));
  assert.notEqual(phoneCommit("+2348012345678", salt), phoneCommit("+2348012345678", "0x" + "12".repeat(32)));
});

test("the claim sentence names the wallet and the payout address", () => {
  const text = claimText("0x" + "AB".repeat(32), "0x" + "CD".repeat(20), "0x" + "EF".repeat(20), 5, "0x" + "12".repeat(20));
  assert.equal(
    text,
    "Clainova: collect payment 0x" + "ab".repeat(32) + " as 0x" + "cd".repeat(20) + " into 0x" + "ef".repeat(20) + " before 5 (contract 0x" + "12".repeat(20) + ", chain 9800)",
  );
});

function fixture({ cosigner = true } = {}) {
  let time = 1780000000;
  const store = openStore(":memory:", randomBytes(32));
  const chain = new Map();
  const signer = authority(randomBytes(32));
  if (cosigner) signer.cosigner = authority(randomBytes(32));
  const live = { version: 5, read: async (id) => chain.get(id) || { state: "draft" }, send: async () => {}, accepted: "sent" };
  const app = service({ store, authority: signer, live, config: { origin: "https://example.org", contract: Wallet.createRandom().address }, clock: () => time });
  const linkFor = (id) => id.slice(2) + "." + store.sign("invite:" + id);
  return { app, store, chain, signer, linkFor, tick: (n) => (time += n) };
}
const body = (extra = {}) => ({
  phone: "+2348012345678",
  note: "Speaker",
  amount: "2",
  seconds: 86400,
  requestKey: randomUUID(),
  sender: Wallet.createRandom().address,
  ...extra,
});
// What Diana would hold after the organiser funded `row` exactly.
const onChain = (row, extra = {}) => ({
  state: "funded",
  amount: row.amount,
  expiry: row.expiry,
  sender: row.sender,
  destination: ZeroAddress,
  asset: row.asset,
  vestSeconds: row.vestSeconds,
  phoneCommit: row.phoneCommit,
  paid: 0,
  ...extra,
});

test("V5 payments carry a salted phone commitment the organiser can open", async () => {
  const f = fixture();
  const row = await f.app.create("organiser", body({ asset: FBTC, vestSeconds: 604800 }));
  assert.equal(row.asset, FBTC);
  assert.equal(row.vestSeconds, 604800);
  assert.equal(row.phoneCommit, phoneCommit("+2348012345678", row.phoneSalt));
  await assert.rejects(f.app.create("organiser", body({ asset: Wallet.createRandom().address })), /listed asset/);
  await assert.rejects(f.app.create("organiser", body({ vestSeconds: 1234 })), /payout schedule/);
  // The recipient's view never shows the salt.
  f.chain.set(row.id, onChain(row));
  const page = await f.app.open(f.linkFor(row.id));
  assert.equal(page.phoneSalt, undefined);
  assert.equal(page.phoneCommit, undefined);
});

test("the verifier refuses a payment funded with a different phone commitment", async () => {
  const f = fixture();
  const row = await f.app.create("organiser", body());
  f.chain.set(row.id, onChain(row, { phoneCommit: phoneCommit("+2348099999999", row.phoneSalt) }));
  await assert.rejects(f.app.open(f.linkFor(row.id)), /Deposit differs/);
  f.chain.set(row.id, onChain(row, { asset: FETH }));
  await assert.rejects(f.app.open(f.linkFor(row.id)), /Deposit differs/);
});

test("both verifier keys sign the V5 message, in the escrow's order", async () => {
  const f = fixture();
  const row = await f.app.create("organiser", body());
  f.chain.set(row.id, onChain(row));
  const link = f.linkFor(row.id);
  await f.app.code(link);
  const { pin } = f.store.get(row.id);
  // Read the code back the way the test double does: try each.
  let token;
  for (let i = 0; i < 1000000 && !token; i++) {
    const code = String(i).padStart(6, "0");
    if (f.store.sign(row.id + ":" + code) === pin) token = (await f.app.verify(link, code)).token;
  }
  const destination = Wallet.createRandom().address;
  const out = await f.app.attest(link, token, destination);
  assert.equal(out.version, 5);
  assert.equal(out.signatures.length, 2);
  const expected = message(9800, f.app.contract, row.id, destination, out.deadline, 5, row.phoneCommit);
  assert.equal(out.payload, expected);
  assert.ok(f.signer.verify(out.payload, out.signatures[0]));
  assert.ok(f.signer.cosigner.verify(out.payload, out.signatures[1]));
  assert.ok(!f.signer.verify(out.payload, out.signatures[1]), "the two keys are different");
});

test("the relay passes V5 calls and native QOR funding, and nothing looser", () => {
  const escrow = Wallet.createRandom().address;
  const account = qorAddress(Wallet.createRandom().address);
  const contracts = { escrow, token: FUSD, assets: [FBTC, FETH], escrowAccount: qorAddress(escrow) };
  const row = {
    salt: "0x" + "01".repeat(32),
    amount: 2000000,
    expiry: 1780000000,
    vestSeconds: 0,
    secretCommit: "0x" + "02".repeat(32),
    phoneCommit: "0x" + "03".repeat(32),
  };
  const approve = (token, spender = escrow) =>
    crossVmMsg(account, token, "0x095ea7b3" + AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [spender, 5n]).slice(2));
  const call = (data) => crossVmMsg(account, escrow, data);
  assert.ok(allowedTransaction([approve(FBTC), call(fundData({ ...row, asset: FBTC }))], contracts), "fBTC approve and fund");
  assert.ok(allowedTransaction([call(fundManyData([{ ...row, asset: FUSD }]))], contracts));
  assert.ok(allowedTransaction([call(withdrawData(row.salt))], contracts));
  assert.ok(allowedTransaction([call(redirectData(row.salt, Wallet.createRandom().address))], contracts));
  assert.ok(
    allowedTransaction([call(claimData(row.salt, 1, row.secretCommit, ["0x", "0x"], "0x", Wallet.createRandom().address))], contracts),
  );
  assert.ok(!allowedTransaction([approve(Wallet.createRandom().address), call(fundData(row))], contracts), "an unlisted token");
  assert.ok(!allowedTransaction([approve(FBTC, Wallet.createRandom().address), call(fundData(row))], contracts), "approving someone else");
  // Native QOR: a uqor send to the escrow and fundSent for that same amount.
  const native = { ...row, asset: ZeroAddress };
  const send = (amount = 2000000, from = account, to = contracts.escrowAccount) => bankSendMsg(from, to, amount);
  assert.ok(allowedTransaction([send(), call(fundSentData(native))], contracts));
  assert.ok(!allowedTransaction([send(1999999), call(fundSentData(native))], contracts), "amount mismatch");
  assert.ok(!allowedTransaction([send(2000000, qorAddress(Wallet.createRandom().address)), call(fundSentData(native))], contracts), "another sender");
  assert.ok(!allowedTransaction([send(2000000, account, qorAddress(Wallet.createRandom().address)), call(fundSentData(native))], contracts), "send elsewhere");
  assert.ok(!allowedTransaction([send(), call(fundData(native))], contracts), "send with a different call");
  assert.ok(!allowedTransaction([send()], contracts), "a bare send");
  assert.ok(!allowedTransaction([send(), call(fundSentData(native))], { ...contracts, escrowAccount: undefined }), "off on V4");
});

test("collect as fUSD: the relay passes claim, swap and convert-back for one account, and nothing looser", async () => {
  const { convertErc20Msg, swapExactInMsg, convertFusd, stableMessages, evmAddress } = await import("../web/native.js");
  const escrow = Wallet.createRandom().address;
  const me = Wallet.createRandom().address;
  const account = qorAddress(me);
  const contracts = { escrow, token: FUSD, assets: [FBTC, FETH], escrowAccount: qorAddress(escrow) };
  const claim = crossVmMsg(account, escrow, claimData("0x" + "01".repeat(32), 1, "0x" + "02".repeat(32), ["0x", "0x"], "0x", me));
  const coin = "erc20:" + FUSD;
  // A QOR payment: swap in pool 2 and convert the fUSD coin back.
  const qor = [claim, swapExactInMsg(account, 2n, "uqor", 900000n, coin, 3000n), convertFusd(account, me, FUSD, 3000n)];
  assert.ok(allowedTransaction(qor, contracts));
  // An fETH payment: convert, swap in pool 3, convert back.
  const feth = [claim, convertErc20Msg(account, FETH, 10n ** 15n), swapExactInMsg(account, 3n, "erc20:" + FETH, 10n ** 15n, coin, 14000000n), convertFusd(account, me, FUSD, 14000000n)];
  assert.ok(allowedTransaction(feth, contracts));
  assert.ok(!allowedTransaction([claim, swapExactInMsg(account, 2n, "uqor", 900000n, coin, 3000n), convertFusd(account, me, FUSD, 3001n)], contracts), "more back than the swap guarantees");
  assert.ok(!allowedTransaction([claim, swapExactInMsg(account, 2n, "uqor", 900000n, coin, 3000n), convertFusd(account, Wallet.createRandom().address, FUSD, 3000n)], contracts), "into someone else's address");
  assert.ok(!allowedTransaction([claim, swapExactInMsg(account, 6n, "uqor", 900000n, coin, 3000n), convertFusd(account, me, FUSD, 3000n)], contracts), "another pool");
  assert.ok(!allowedTransaction([claim, swapExactInMsg(account, 2n, "uqor", 900000n, coin, 0n), convertFusd(account, me, FUSD, 0n)], contracts), "no price floor");
  assert.ok(!allowedTransaction([claim, convertErc20Msg(account, FETH, 10n ** 15n + 1n), feth[2], feth[3]], contracts), "converting more fETH than it swaps");
  const other = qorAddress(Wallet.createRandom().address);
  assert.ok(!allowedTransaction([claim, swapExactInMsg(other, 2n, "uqor", 900000n, coin, 3000n), convertFusd(other, evmAddress(other), FUSD, 3000n)], contracts), "another account's swap");
  const fund = crossVmMsg(account, escrow, fundData({ salt: "0x" + "01".repeat(32), amount: 1, expiry: 1, vestSeconds: 0, secretCommit: "0x" + "02".repeat(32), phoneCommit: "0x" + "03".repeat(32) }));
  assert.ok(!allowedTransaction([fund, qor[1], qor[2]], contracts), "only after a claim");
  assert.ok(!allowedTransaction(qor, { ...contracts, escrowAccount: undefined }), "off on V4");
  // The builder asks the quote and floors at 97% of it.
  const msgs = await stableMessages(account, me, async (url) => (assert.match(url, /^\/api\/native\/stable\/qor-900000$/), { amount_out: "1000" }), "qor", 900000n, FUSD);
  assert.ok(allowedTransaction([claim, ...msgs], contracts));
  assert.deepEqual(await stableMessages(account, me, async () => ({}), "qor", 900000n, FUSD), [], "no quote, no swap");
});

test("Pocket: create-and-claim and sends from your own Pocket pass the relay, others' don't", async () => {
  const { POCKET_FACTORY, pocketFor, createData, sendData } = await import("../web/pocket.js");
  const escrow = Wallet.createRandom().address;
  const me = Wallet.createRandom().address;
  const account = qorAddress(me);
  const contracts = { escrow, token: FUSD, assets: [FBTC, FETH], escrowAccount: qorAddress(escrow) };
  const claim = crossVmMsg(account, escrow, claimData("0x" + "01".repeat(32), 1, "0x" + "02".repeat(32), ["0x", "0x"], "0x", pocketFor(me)));
  const create = crossVmMsg(account, POCKET_FACTORY, createData("0x" + "09".repeat(32), 5000000n));
  assert.ok(allowedTransaction([create, claim], contracts));
  assert.ok(!allowedTransaction([claim, create], contracts), "create first");
  assert.ok(!allowedTransaction([create, claim], { escrow, token: FUSD }), "off on V4");
  const send = (pocket) => crossVmMsg(account, pocket, sendData(Wallet.createRandom().address, 1000000n, 9n, "0x" + "00".repeat(4627)));
  assert.ok(allowedTransaction([send(pocketFor(me))], contracts));
  assert.ok(!allowedTransaction([send(pocketFor(Wallet.createRandom().address))], contracts), "someone else's Pocket");
  assert.equal(pocketFor(me), pocketFor(me.toLowerCase()));
});
