import test from "node:test";
import assert from "node:assert/strict";
import { HDNodeWallet, Wallet, getBytes, hexlify, keccak256, toUtf8Bytes } from "ethers";
import { pqKeyFromSeed, pqSign, pqVerify, createSiwqMessage, signSiwq } from "@qorechain/qoresign";
import { revealStatement, parseStatement, revealBundle, readBundle, checkReveal, statementBytes, revealLink, revealFromHash } from "../web/payout-proof.js";
import { phoneCommit, escrowV5 } from "../web/escrow5.js";
import { nativeKeys } from "../web/native.js";
import { escrowCalls } from "../server/payout.mjs";
import { paymentId } from "../server/watch.mjs";
import { createSiwq } from "../server/siwq.mjs";

const ESCROW = "0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc";
const organiser = Wallet.createRandom().address;
const auditor = Wallet.createRandom().address;
const key = pqKeyFromSeed(new Uint8Array(32).fill(7));
const salt = (n) => keccak256(toUtf8Bytes("salt" + n));
const id = (n) => keccak256(toUtf8Bytes("payment" + n));
const items = [
  { id: id(2), phone: "+2348031234567", salt: salt(2) },
  { id: id(1), phone: "+254712345678", salt: salt(1) },
];

// A chain where both payments were funded by the organiser, as the escrow stores them.
function chain({ keyActive = true, payments = {} } = {}) {
  const book = {
    [id(1)]: { sender: organiser, phoneCommit: phoneCommit("+254712345678", salt(1)), state: "collected" },
    [id(2)]: { sender: organiser, phoneCommit: phoneCommit("+2348031234567", salt(2)), state: "open" },
    ...payments,
  };
  return {
    keyStatus: async () => ({ active: keyActive, algorithm: 1, key: hexlify(key.publicKey), proven: true }),
    pqcVerify: async (k, sig, msg) => pqVerify(getBytes(k), getBytes(msg), getBytes(sig)),
    payment: async (x) => book[x] || null,
  };
}
function signed(over = {}) {
  const statement = revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1796070000, items, ...over });
  return readBundle(revealBundle(statement, pqSign(key.secretKey, statementBytes(statement))));
}

test("the statement is readable, sorted by payment, and reads back exactly", () => {
  const text = revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1796070000, items });
  const [head, first, second] = text.split("\n");
  assert.match(head, /^qorechain-msg-v1\|qorechain-diana\|Clainova payout proof: 0x[0-9a-fA-F]{40} reveals to 0x[0-9a-fA-F]{40} the numbers of 2 payments on escrow .* \(chain 9800\), signed 2026-11-30T/);
  assert.ok(first < second, "lines sorted by id");
  const back = parseStatement(text);
  assert.equal(back.sender, organiser);
  assert.equal(back.auditor, auditor);
  assert.equal(back.escrow, ESCROW);
  assert.deepEqual(new Set(back.items.map((x) => x.phone)), new Set(["+254712345678", "+2348031234567"]));
  // The same reveal always signs the same bytes, whatever order it was given in.
  assert.equal(revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1796070000, items: [...items].reverse() }), text);
});

test("the statement refuses nothing to reveal, duplicates and edited lines", () => {
  assert.throws(() => revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1, items: [] }), /at least one/);
  assert.throws(() => revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1, items: [items[0], items[0]] }), /twice/);
  const text = revealStatement({ sender: organiser, auditor, escrow: ESCROW, at: 1, items });
  assert.throws(() => parseStatement(text + "\nextra"), /malformed/);
  assert.throws(() => parseStatement(text.replace("2 payments", "3 payments")), /different number/);
  assert.throws(() => parseStatement("hello"), /not a Clainova payout proof/);
});

test("a reveal signed by the funding account's key, matching every commitment, holds", async () => {
  const r = await checkReveal(signed(), chain(), { page: organiser, auditor });
  assert.equal(r.ok, true);
  assert.equal(r.signed, true);
  assert.deepEqual(r.problems, []);
  assert.ok(r.items.every((x) => x.matches && x.fromSender));
});

test("a changed number, a payment funded by someone else, or an edited statement fails", async () => {
  // The organiser claims another number for payment 1: its commitment says otherwise.
  const wrong = signed({ items: [{ ...items[1], phone: "+254700000000" }, items[0]] });
  const a = await checkReveal(wrong, chain());
  assert.equal(a.ok, false);
  assert.equal(a.signed, true, "the signature is fine; the number is not");
  assert.equal(a.items.find((x) => x.id === id(1)).matches, false);

  const b = await checkReveal(signed(), chain({ payments: { [id(2)]: { sender: auditor, phoneCommit: phoneCommit("+2348031234567", salt(2)) } } }));
  assert.equal(b.items.find((x) => x.id === id(2)).fromSender, false);
  assert.equal(b.ok, false);

  const edited = signed();
  edited.statement = edited.statement.replace("+254712345678", "+254712345679");
  const c = await checkReveal(edited, chain());
  assert.equal(c.signed, false, "pqcVerify refuses a statement changed after signing");
  assert.match(c.problems.join(" "), /refused the signature/);
});

test("a reveal for another auditor or another organiser's page, or without an on-chain key, is flagged", async () => {
  const other = Wallet.createRandom().address;
  const a = await checkReveal(signed(), chain(), { auditor: other });
  assert.match(a.problems.join(" "), /another auditor/);
  const b = await checkReveal(signed(), chain(), { page: other });
  assert.match(b.problems.join(" "), /another organiser/);
  const c = await checkReveal(signed(), chain({ keyActive: false }));
  assert.equal(c.ok, false);
  assert.match(c.problems.join(" "), /no active, possession-proven ML-DSA-87 key/);
});

test("the sealed proof travels in the link's #fragment, never in the path or query", () => {
  const link = revealLink("https://clainova.onrender.com", organiser, "QSEAL1.abc+/=");
  const url = new URL(link);
  assert.equal(url.pathname, "/proof/" + organiser);
  assert.equal(url.search, "");
  assert.equal(revealFromHash(url.hash), "QSEAL1.abc+/=");
  assert.equal(revealFromHash("#nothing"), null);
});

test("the public index reads fund, claim and refund calls out of native cross-VM transactions", () => {
  const sender = Wallet.createRandom();
  const account = nativeKeys(HDNodeWallet.fromPhrase(Wallet.createRandom().mnemonic.phrase)).account;
  const d = [salt(9), 1000000n, 1796100000n, 0, salt(8), salt(7)];
  const msg = (data) => ({ "@type": "/qorechain.crossvm.v1.MsgCrossVMCall", sender: account, target_contract: ESCROW, payload: Buffer.from(getBytes(data)).toString("base64") });
  const tx = {
    code: 0,
    txhash: "AB".repeat(32),
    height: "100",
    timestamp: "2026-11-30T20:00:00Z",
    events: [0, 1, 2].map((i) => ({ type: "crossvm_response", attributes: [{ key: "status", value: "executed" }, { key: "msg_index", value: String(i) }] })),
    tx: {
      body: {
        messages: [
          msg(escrowV5.encodeFunctionData("fund", ["0x97143B771D34ddb9130b807b135Ae675A5a963CA", d])),
          msg(escrowV5.encodeFunctionData("claim", [id(1), 1796100000n, salt(3), ["0x01"], "0x02", sender.address])),
          msg(escrowV5.encodeFunctionData("refund", [id(2)])),
        ],
      },
    },
  };
  const calls = escrowCalls(tx, ESCROW);
  assert.deepEqual(calls.map((c) => c.kind), ["funded", "collected", "refunded"]);
  assert.equal(calls[0].id, paymentId(calls[0].by, salt(9)), "the funded id is keccak(sender, salt), as the escrow derives it");
  assert.equal(calls[1].id, id(1));
  assert.equal(calls[0].time, Date.parse("2026-11-30T20:00:00Z") / 1000);
  // A failed transaction, or a call to another contract, is not counted.
  assert.deepEqual(escrowCalls({ ...tx, code: 5 }, ESCROW), []);
  assert.deepEqual(escrowCalls(tx, sender.address), []);
});

test("a bulk payout's list is fixed by the signed memo of the transaction that funds it", async () => {
  const { listFingerprint, listMemo } = await import("../web/payout-proof.js");
  const account = nativeKeys(HDNodeWallet.fromPhrase(Wallet.createRandom().mnemonic.phrase)).account;
  const FUSD = "0x97143B771D34ddb9130b807b135Ae675A5a963CA";
  const deposits = [1, 2, 3].map((i) => [salt(20 + i), 1000000n * BigInt(i), 1796100000n, 0, salt(30 + i), salt(40 + i)]);
  const tx = (memo, ds = deposits) => ({
    code: 0,
    txhash: "CD".repeat(32),
    height: "120",
    timestamp: "2026-12-01T20:00:00Z",
    events: [{ type: "crossvm_response", attributes: [{ key: "status", value: "executed" }, { key: "msg_index", value: "0" }] }],
    tx: { body: { memo, messages: [{ "@type": "/qorechain.crossvm.v1.MsgCrossVMCall", sender: account, target_contract: ESCROW, payload: Buffer.from(getBytes(escrowV5.encodeFunctionData("fundMany", [FUSD, ds]))).toString("base64") }] } },
  });
  const calls = escrowCalls(tx(listMemo(FUSD, deposits)), ESCROW);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.list.matches && c.list.count === 3), "the memo matches the deposits in the same call");
  assert.equal(calls[0].list.fingerprint, listFingerprint(FUSD, deposits));
  // Any change to the list (one phone commitment, one amount, one person left out) changes the fingerprint.
  const swapped = deposits.map((d, i) => (i === 1 ? [...d.slice(0, 5), salt(99)] : d));
  assert.notEqual(listFingerprint(FUSD, swapped), listFingerprint(FUSD, deposits));
  assert.notEqual(listFingerprint(FUSD, deposits.slice(0, 2)), listFingerprint(FUSD, deposits));
  assert.ok(escrowCalls(tx(listMemo(FUSD, deposits), swapped), ESCROW).every((c) => !c.list.matches), "a memo for another list does not match");
  assert.ok(escrowCalls(tx(""), ESCROW).every((c) => c.list.memo === null && !c.list.matches), "no memo, no list");
});

// ------------------------------------------------------------ SIWQ
function siwqFor(wallet, { now = 1796070000 } = {}) {
  const keys = nativeKeys(wallet);
  const store = { sign: (x) => keccak256(toUtf8Bytes("server-secret|" + x)).slice(2) };
  let t = now;
  const s = createSiwq({ store, clock: () => t, keyStatus: async () => ({ active: true, algorithm: 1, key: hexlify(keys.pqKey.publicKey), proven: true }) });
  const sign = (fields) => {
    const message = createSiwqMessage({ ...fields, address: keys.account, version: "1" });
    return { message, signature: signSiwq({ message, classicalKey: keys.classicalKey, pqKey: keys.pqKey }) };
  };
  return { s, sign, keys, advance: (n) => (t += n) };
}

test("Sign In With QoreChain accepts both keys of the account, once, on this site", async () => {
  const wallet = HDNodeWallet.fromPhrase(Wallet.createRandom().mnemonic.phrase);
  const { s, sign } = siwqFor(wallet);
  const fields = s.challenge("clainova.onrender.com");
  const who = await s.verify(sign(fields), "clainova.onrender.com");
  assert.equal(who.address, wallet.address);
  assert.equal(s.who(s.token(who)), wallet.address, "the signed cookie names the account");
  // The nonce works once.
  await assert.rejects(s.verify(sign(fields), "clainova.onrender.com"), /expired/);
  // Signed for another site: refused.
  const f2 = s.challenge("clainova.onrender.com");
  await assert.rejects(s.verify(sign({ ...f2, domain: "evil.example", uri: "https://evil.example/" }), "clainova.onrender.com"), /refused/);
});

test("Sign In With QoreChain refuses an ML-DSA-87 key that is not the one on record", async () => {
  const wallet = HDNodeWallet.fromPhrase(Wallet.createRandom().mnemonic.phrase);
  const store = { sign: (x) => keccak256(toUtf8Bytes("k|" + x)).slice(2) };
  const other = pqKeyFromSeed(new Uint8Array(32).fill(9));
  const s = createSiwq({ store, keyStatus: async () => ({ active: true, algorithm: 1, key: hexlify(other.publicKey), proven: true }) });
  const keys = nativeKeys(wallet);
  const fields = s.challenge("clainova.onrender.com");
  const message = createSiwqMessage({ ...fields, address: keys.account, version: "1" });
  await assert.rejects(
    s.verify({ message, signature: signSiwq({ message, classicalKey: keys.classicalKey, pqKey: keys.pqKey }) }, "clainova.onrender.com"),
    /refused/,
  );
  // And an account without a proven key cannot sign in at all.
  const none = createSiwq({ store, keyStatus: async () => ({ active: false, algorithm: 0, key: "0x", proven: false }) });
  const f = none.challenge("clainova.onrender.com");
  const m = createSiwqMessage({ ...f, address: keys.account, version: "1" });
  await assert.rejects(none.verify({ message: m, signature: signSiwq({ message: m, classicalKey: keys.classicalKey, pqKey: keys.pqKey }) }, "clainova.onrender.com"), /no possession-proven/);
});

test("a sign-in cookie expires after an hour and can't be forged", async () => {
  const wallet = HDNodeWallet.fromPhrase(Wallet.createRandom().mnemonic.phrase);
  const { s, sign, advance } = siwqFor(wallet);
  const who = await s.verify(sign(s.challenge("clainova.onrender.com")), "clainova.onrender.com");
  const token = s.token(who);
  assert.equal(s.who(token.replace(/.$/, (c) => (c === "0" ? "1" : "0"))), null);
  assert.equal(s.who(token.replace(wallet.address, Wallet.createRandom().address)), null);
  advance(3601);
  assert.equal(s.who(token), null);
});

test("coverage names the payments a proof leaves out", async () => {
  const { coverage } = await import("../web/payout-proof.js");
  const a = "0x" + "a".repeat(64), b = "0x" + "B".repeat(64), c = "0x" + "c".repeat(64);
  assert.deepEqual(coverage([{ id: a }, { id: b.toLowerCase() }], [a, b, c]), { revealed: 2, total: 3, missing: [c], complete: false });
  assert.equal(coverage([{ id: a }], [a, a]).complete, true);
  assert.deepEqual(coverage([], []), { revealed: 0, total: 0, missing: [], complete: true });
});
