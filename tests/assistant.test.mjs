// Assistant keys: every message Clainova builds by hand must be byte for byte
// what QoreChain's own SDK builds.
import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, getBytes, hexlify, keccak256 } from "ethers";
import * as sdk from "@qorechain/sdk";
import {
  assistantRule,
  spendingRulesMsg,
  registerAssistantMsg,
  revokeAssistantMsg,
  linkText,
  evmAuthorizationText,
  evmDigest,
  executeEvmMsg,
  fundData,
  selectors,
  selectorsV5,
  CHAIN_ID,
} from "../web/assistant.js";

const FEST = "0x97143B771D34ddb9130b807b135Ae675A5a963CA";
const ESCROW = "0x014f92c539d57D36d7F3676a93354EB5670B934B";
const ACCOUNT = "qor1v5wwa2r4sfnqt6499877l7wdq3fg3mnvcpafhh";
const RELAYER = "qor19ua0dd96enusf63r7fsqlrc7zzezrahvg6h2hy";
const registry = sdk.qorechainRegistry();
const bytesOf = (m) => hexlify(registry.encode(m));
const assistant = Wallet.createRandom();

test("the link proof is the SDK's EIP-191 proof over the same text", async () => {
  assert.equal(linkText(ACCOUNT, assistant.address), sdk.authenticatorLinkMessage(CHAIN_ID, ACCOUNT, "secp256k1", getBytes(assistant.address)));
  const proof = sdk.signAuthenticatorLinkEip191({ chainId: CHAIN_ID, account: ACCOUNT, privateKey: assistant.privateKey });
  assert.equal(await assistant.signMessage(linkText(ACCOUNT, assistant.address)), hexlify(proof.possessionProof));
  assert.equal(hexlify(proof.pubkey), assistant.address.toLowerCase());
});

test("the spending rule and the key link encode exactly as the SDK's linkAuthenticatorMsgs", async () => {
  const proof = await assistant.signMessage(linkText(ACCOUNT, assistant.address));
  const rule = assistantRule(5000000n, FEST, ESCROW);
  assert.deepEqual(rule.allowedEvmCalls, [ESCROW + "/" + selectors.fund, ESCROW + "/" + selectors.fundMany]);
  assert.ok(sdk.ruleBoundsEveryDenom(rule), "the chain requires the rule to bound every denom");
  const expiry = 1800000000n;
  const [rules, register] = sdk.linkAuthenticatorMsgs({
    owner: ACCOUNT,
    chainId: CHAIN_ID,
    scheme: "secp256k1",
    pubkey: getBytes(assistant.address),
    permissions: ["evm"],
    expiryUnix: expiry,
    label: "Gate desk",
    possessionProof: getBytes(proof),
    spendingRule: rule,
  });
  assert.equal(hexlify(spendingRulesMsg(ACCOUNT, rule).value), bytesOf(rules));
  assert.equal(
    hexlify(registerAssistantMsg({ account: ACCOUNT, assistant: assistant.address, expiry, label: "Gate desk", proof }).value),
    bytesOf(register),
  );
  assert.equal(spendingRulesMsg(ACCOUNT, rule).typeUrl, rules.typeUrl);
  assert.equal(registerAssistantMsg({ account: ACCOUNT, assistant: assistant.address, expiry, label: "x", proof }).typeUrl, register.typeUrl);
});

test("revoking encodes exactly as the SDK's revokeAuthenticatorMsg", () => {
  const theirs = sdk.revokeAuthenticatorMsg({ owner: ACCOUNT, scheme: "secp256k1", pubkey: getBytes(assistant.address) });
  const mine = revokeAssistantMsg(ACCOUNT, assistant.address);
  assert.equal(mine.typeUrl, theirs.typeUrl);
  assert.equal(hexlify(mine.value), bytesOf(theirs));
});

test("the call digest and MsgExecuteEVM match the SDK, for any nonce including 0", () => {
  const row = { salt: "0x" + "11".repeat(32), amount: 600000n, expiry: 1800003600n, secretCommit: "0x" + "22".repeat(32) };
  const data = fundData(row);
  for (const nonce of [0n, 1n, 41n]) {
    const args = { chainId: CHAIN_ID, account: ACCOUNT, pubkey: getBytes(assistant.address), to: ESCROW, value: "0", data: getBytes(data), nonce, gasLimit: 400000n };
    assert.equal(evmDigest({ account: ACCOUNT, assistant: assistant.address, to: ESCROW, data, nonce }), hexlify(sdk.evmAuthSignBytesV2(args)));
    const signature = "0x" + "ab".repeat(65);
    const theirs = sdk.executeEvmMsg({ relayer: RELAYER, account: ACCOUNT, scheme: "secp256k1", pubkey: getBytes(assistant.address), signature: getBytes(signature), to: ESCROW, value: "0", data: getBytes(data), gasLimit: 400000n, nonce });
    const mine = executeEvmMsg({ relayer: RELAYER, account: ACCOUNT, assistant: assistant.address, signature, to: ESCROW, data, nonce });
    assert.equal(mine.typeUrl, theirs.typeUrl);
    assert.equal(hexlify(mine.value), bytesOf(theirs));
  }
});

test("the assistant signs the text in QoreChain's linked-key guide, byte for byte", () => {
  const call = {
    account: "qor1wz64sk0puarhhx62mu3r3tdp93w0cxmxw9srnp",
    assistant: "0x" + "ab".repeat(20),
    to: "0x00000000000000000000000000000000000000c1",
    value: "1500000000000000000",
    data: "0x",
    nonce: 0n,
    gasLimit: 100000n,
  };
  assert.equal(
    evmAuthorizationText(call),
    [
      "QoreChain authorization v1",
      "action: evm call",
      "chain: qorechain-diana",
      "account: qor1wz64sk0puarhhx62mu3r3tdp93w0cxmxw9srnp",
      "to: 0x00000000000000000000000000000000000000c1",
      "value: 1.5 QOR (1500000000000000000 wei)",
      "data: none",
      "gas limit: 100000",
      "nonce: 0",
      "digest: 0x07ad48e0435ed93d50de5598df10adcdf5490a3ec25d577599587edfd1f019f7",
    ].join("\n"),
  );
  const fund = { account: ACCOUNT, assistant: assistant.address, to: ESCROW, data: selectors.fund + "00".repeat(128), nonce: 2n };
  assert.match(evmAuthorizationText(fund), new RegExp("\\nvalue: 0 QOR \\(0 wei\\)\\ndata: 132 bytes, starts " + selectors.fund + "\\ngas limit: 400000\\nnonce: 2\\n"));
});

// The relay and the server's checks.
import { allowedTransaction } from "../server/native.mjs";
import { crossVmMsg } from "../web/native.js";
import { createAssistants } from "../server/assistants.mjs";
import { approveData, ASSISTANT_GAS } from "../web/assistant.js";
import { createHmac } from "node:crypto";
import { BinaryReader } from "cosmjs-types/binary.js";

test("the relay takes an assistant link with one escrow approval, or a revoke, and nothing else", async () => {
  const proof = await assistant.signMessage(linkText(ACCOUNT, assistant.address));
  const rules = spendingRulesMsg(ACCOUNT, assistantRule(5000000n, FEST, ESCROW));
  const register = registerAssistantMsg({ account: ACCOUNT, assistant: assistant.address, expiry: 1800000000n, label: "Desk", proof });
  const approve = (spender, sender = ACCOUNT) => crossVmMsg(sender, FEST, approveData(spender, 35000000n));
  const c = { escrow: ESCROW, token: FEST };
  assert.equal(allowedTransaction([rules, register, approve(ESCROW)], c), true);
  assert.equal(allowedTransaction([rules, register], c), true);
  assert.equal(allowedTransaction([revokeAssistantMsg(ACCOUNT, assistant.address)], c), true);
  assert.equal(allowedTransaction([rules, register, approve(assistant.address)], c), false, "approve to anyone but the escrow");
  assert.equal(allowedTransaction([rules, register, approve(ESCROW, RELAYER)], c), false, "approve from another account");
  assert.equal(allowedTransaction([register, rules], c), false);
  assert.equal(allowedTransaction([rules, register, approve(ESCROW), approve(ESCROW)], c), false);
  assert.equal(allowedTransaction([rules], c), false);
});

function fakeServer({ revoked = false, expiryUnix = 1900000000, failed = null } = {}) {
  const key = Buffer.from("k".repeat(32));
  const sign = (text) => createHmac("sha256", key).update(text).digest("hex");
  const rows = new Map();
  const relayed = [];
  const delivered = [];
  const store = { sign, get: (id) => rows.get(id), limit: () => true };
  const app = {
    token: FEST,
    contract: ESCROW,
    secretFor: (id) => "0x" + sign("link-secret:" + id),
    async create(owner, body) {
      const row = { id: "0x" + "ab".repeat(32), owner, sender: body.sender, salt: "0x" + "cd".repeat(32), amount: 2000000, expiry: 1800003600, state: "draft" };
      rows.set(row.id, row);
      return { ...row, secretCommit: "0x00" };
    },
    async deliverFunded(id) {
      delivered.push(id);
      return { id, state: "funded" };
    },
  };
  const read = async (what, value) => {
    if (what === "authenticators")
      return { authenticators: [{ scheme: "secp256k1", pubkey_hex: assistant.address.slice(2).toLowerCase(), permissions: ["evm"], expiry_unix: String(expiryUnix), revoked }] };
    if (what === "rules") return { rules: [{ enabled: true, denom_limits: [{ denom: "erc20/" + FEST, daily_limit: "5000000" }] }] };
    if (what === "nonce") return { nonce: "7" };
    throw Error("unexpected read " + what + " " + value);
  };
  const live = { sponsorAccount: RELAYER, relay: async (message, gas) => (relayed.push({ message, gas }), { hash: "H1", failed }) };
  const assistants = createAssistants({ store, app, live, read, evmAddress: () => "0x" + "ee".repeat(20), clock: () => 1800000000 });
  return { assistants, relayed, delivered, rows };
}

test("an assistant needs the organiser's pass and a key Diana still lists as linked", async () => {
  const { assistants } = fakeServer();
  const { pass } = await assistants.pass({ account: ACCOUNT, assistant: assistant.address });
  const who = { pass, account: ACCOUNT, assistant: assistant.address };
  const s = await assistants.status(who);
  assert.deepEqual([s.cap, s.nonce, s.expiry], [5000000, "7", 1900000000]);
  await assert.rejects(assistants.status({ ...who, pass: pass.replace(/.$/, (c) => (c === "0" ? "1" : "0")) }), /not valid/);
  await assert.rejects(assistants.status({ ...who, account: RELAYER }), /not valid/);
  await assert.rejects(fakeServer({ revoked: true }).assistants.status(who), /revoked/);
  await assert.rejects(fakeServer({ expiryUnix: 1799999999 }).assistants.pass({ account: ACCOUNT, assistant: assistant.address }), /Link the assistant key/);
});

test("funding relays exactly the escrow's fund call the assistant signed, then texts the recipient", async () => {
  const { assistants, relayed, delivered } = fakeServer();
  const { pass } = await assistants.pass({ account: ACCOUNT, assistant: assistant.address });
  const who = { pass, account: ACCOUNT, assistant: assistant.address };
  const { row, nonce } = await assistants.create({ ...who, payment: { phone: "+2348012345678", amount: "2", seconds: 604800, requestKey: "x" } });
  assert.equal(row.owner, "organiser");
  assert.equal(nonce, "7");
  const signature = "0x" + "11".repeat(65);
  const out = await assistants.fund({ ...who, id: row.id, nonce, signature });
  assert.equal(out.hash, "H1");
  assert.deepEqual(delivered, [row.id]);
  const fields = {};
  const r = new BinaryReader(relayed[0].message.value);
  while (r.pos < r.len) {
    const tag = r.uint32();
    const n = tag >>> 3;
    fields[n] = [1, 2, 3, 6, 7].includes(n) ? r.string() : [9, 10].includes(n) ? r.uint64().toString() : r.bytes();
  }
  assert.equal(fields[1], RELAYER);
  assert.equal(fields[2], ACCOUNT);
  assert.equal(fields[6], ESCROW);
  assert.equal(hexlify(fields[8]).slice(0, 10), selectors.fund);
  assert.equal(fields[9], String(ASSISTANT_GAS));
  assert.equal(fields[10], "7");
  await assert.rejects(assistants.fund({ ...who, id: row.id, nonce, signature: "0x12" }), /Invalid signature/);
});

test("on the V5 escrow the page and the server build the same V5 fund call, inside the key's rule", async () => {
  const v5 = { asset: FEST, vestSeconds: 0, phoneCommit: "0x" + "ef".repeat(32) };
  const { assistants, relayed, rows } = fakeServer();
  const { pass } = await assistants.pass({ account: ACCOUNT, assistant: assistant.address });
  const who = { pass, account: ACCOUNT, assistant: assistant.address };
  const { row, nonce } = await assistants.create({ ...who, payment: { phone: "+2348012345678", amount: "2", seconds: 604800, requestKey: "x" } });
  Object.assign(rows.get(row.id), v5);
  await assistants.fund({ ...who, id: row.id, nonce, signature: "0x" + "11".repeat(65) });
  const secretCommit = keccak256("0x" + createHmac("sha256", Buffer.from("k".repeat(32))).update("link-secret:" + row.id).digest("hex"));
  const page = fundData({ ...row, ...v5, secretCommit });
  assert.equal(page.slice(0, 10), selectorsV5.fund);
  assert.ok(hexlify(relayed[0].message.value).includes(page.slice(2)), "the relayed call is the one the page signs");
  assert.ok(assistantRule(5000000n, FEST, ESCROW, 5).allowedEvmCalls.includes(ESCROW + "/" + page.slice(0, 10)));
});

test("a payment over the daily limit comes back in plain words", async () => {
  const { assistants, delivered } = fakeServer({ failed: "daily limit 5000000erc20/" + FEST + " exceeded: spent 4000000, remaining 1000000, attempted 2000000" });
  const { pass } = await assistants.pass({ account: ACCOUNT, assistant: assistant.address });
  const who = { pass, account: ACCOUNT, assistant: assistant.address };
  const { row, nonce } = await assistants.create({ ...who, payment: { phone: "+2348012345678", amount: "2", seconds: 604800, requestKey: "x" } });
  await assert.rejects(assistants.fund({ ...who, id: row.id, nonce, signature: "0x" + "11".repeat(65) }), /over the daily cap of 5 test fUSD\. 1 test fUSD is left for today/);
  assert.deepEqual(delivered, []);
});
