// Payout proof: an organiser shows an auditor which phone number each payment
// was for, without the numbers ever reaching Clainova's server or the chain.
//
// On chain, every V5 payment carries keccak256("clainova-phone-v1|" ‖ number ‖
// "|" ‖ salt). The organiser's browser writes a statement listing payment ids
// with their numbers and salts, signs it with the ML-DSA-87 key registered to
// the account that funded them, and seals it with ML-KEM-1024 (QoreSeal) to the
// auditor's key on QoreChain's encryption-key registry. Only the auditor can
// open it. Their browser then checks three things against Diana itself:
//   1. pqcVerify (0x0a01) accepts the signature under the key pqcKeyStatus
//      (0x0a02) reports for the funding account;
//   2. each number and salt hash to the commitment stored with the payment;
//   3. each payment was funded by that account.
// Shared by the browser, the server and the tests: no wallet, no network here.
import { getAddress, hexlify, keccak256, toUtf8Bytes } from "ethers";
import { phoneCommit } from "./escrow5.js";

export const REVEAL_PURPOSE = "clainova-payout-proof-v1";

// A bulk payout's list, fixed on chain. The fingerprint covers every deposit
// exactly as fundMany receives it: salt, amount, expiry, stream length and the
// salted phone commitment. The funding transaction carries it in its memo,
// inside the bytes QoreChain checks the ML-DSA-87 signature over, so the list
// and the money are one signed, atomic record. Anyone can recompute it from
// the transaction's own calldata.
export const LIST_MEMO = /^clainova-list:v1:(0x[0-9a-f]{64})$/;
export function listFingerprint(asset, deposits) {
  const lines = deposits.map((d, i) =>
    [i, String(d[0]).toLowerCase(), BigInt(d[1]), BigInt(d[2]), BigInt(d[3]), String(d[5]).toLowerCase()].join("|"),
  );
  return keccak256(toUtf8Bytes(["clainova-list-v1", getAddress(asset).toLowerCase(), deposits.length].join("|") + String.fromCharCode(10) + lines.join(String.fromCharCode(10))));
}
export const listMemo = (asset, deposits) => "clainova-list:v1:" + listFingerprint(asset, deposits);
const HEAD = "qorechain-msg-v1|qorechain-diana|Clainova payout proof";
const LINE = /^(0x[0-9a-f]{64})\|([^|\n]{1,40})\|(0x[0-9a-f]{64})$/;

/**
 * The exact text the organiser signs. One header line, then one line per
 * payment: id|number|salt, sorted by id so the same reveal always signs the same bytes.
 */
export function revealStatement({ sender, auditor, escrow, chainId = 9800, at, items }) {
  if (!items?.length) throw Error("Choose at least one payment to reveal.");
  if (items.length > 200) throw Error("Reveal at most 200 payments at a time.");
  const lines = items
    .map((x) => {
      const phone = String(x.phone || "").replace(/[\s|]/g, "");
      if (!phone) throw Error("A payment has no number to reveal.");
      return x.id.toLowerCase() + "|" + phone + "|" + x.salt.toLowerCase();
    })
    .sort();
  if (new Set(lines.map((l) => l.slice(0, 66))).size !== lines.length) throw Error("A payment is listed twice.");
  return (
    HEAD +
    ": " +
    getAddress(sender) +
    " reveals to " +
    getAddress(auditor) +
    " the numbers of " +
    lines.length +
    " payment" +
    (lines.length === 1 ? "" : "s") +
    " on escrow " +
    getAddress(escrow) +
    " (chain " +
    chainId +
    "), signed " +
    new Date(at * 1000).toISOString().replace(".000Z", "Z") +
    "\n" +
    lines.join("\n")
  );
}

/** Reads a statement back. Throws on anything that is not exactly the format above. */
export function parseStatement(text) {
  const [head, ...rest] = String(text).split("\n");
  const m = head.match(
    /^qorechain-msg-v1\|qorechain-diana\|Clainova payout proof: (0x[0-9a-fA-F]{40}) reveals to (0x[0-9a-fA-F]{40}) the numbers of (\d+) payments? on escrow (0x[0-9a-fA-F]{40}) \(chain (\d+)\), signed (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/,
  );
  if (!m) throw Error("This is not a Clainova payout proof.");
  const items = rest.map((line) => {
    const x = line.match(LINE);
    if (!x) throw Error("A line of the proof is malformed.");
    return { id: x[1], phone: x[2], salt: x[3] };
  });
  if (items.length !== Number(m[3])) throw Error("The proof lists a different number of payments than it says.");
  return {
    sender: getAddress(m[1]),
    auditor: getAddress(m[2]),
    escrow: getAddress(m[4]),
    chainId: Number(m[5]),
    at: Date.parse(m[6]) / 1000,
    items,
  };
}

/** The sealed plaintext: the statement and the organiser's ML-DSA-87 signature over its bytes. */
export const revealBundle = (statement, signature) => JSON.stringify({ v: 1, statement, signature: hexlify(signature) });
export function readBundle(text) {
  const b = JSON.parse(text);
  if (b?.v !== 1 || typeof b.statement !== "string" || !/^0x[0-9a-f]+$/.test(b.signature)) throw Error("This sealed file is not a payout proof.");
  return b;
}
export const statementBytes = (statement) => toUtf8Bytes(statement);

/**
 * Which of the account's funded payments a proof leaves out. `funded` is every
 * payment id the account funded, as read from Diana; `items` the proof's lines.
 * An organiser can choose what to reveal, but not hide that they chose.
 */
export function coverage(items, funded) {
  const shown = new Set(items.map((x) => x.id.toLowerCase()));
  const all = [...new Set(funded.map((id) => id.toLowerCase()))];
  const missing = all.filter((id) => !shown.has(id));
  return { revealed: all.length - missing.length, total: all.length, missing, complete: missing.length === 0 };
}

/**
 * Checks a reveal against what Diana says. `chain` supplies the reads:
 *   keyStatus(address) -> { active, algorithm, key, proven }   (pqcKeyStatus, 0x0a02)
 *   pqcVerify(key, signature, message) -> boolean              (0x0a01)
 *   payment(id) -> { sender, phoneCommit, state, amount, asset, recipient, payTo } | null
 * Returns the parsed statement, whether the signature holds, and one result per payment.
 */
export async function checkReveal(bundle, chain, { page, auditor } = {}) {
  const s = parseStatement(bundle.statement);
  const problems = [];
  if (page && s.sender !== getAddress(page)) problems.push("This proof is about another organiser's payments.");
  if (auditor && s.auditor !== getAddress(auditor)) problems.push("This proof was made for another auditor.");
  const status = await chain.keyStatus(s.sender);
  const keyOk = status.active && Number(status.algorithm) === 1 && status.proven;
  const signed = keyOk && (await chain.pqcVerify(status.key, bundle.signature, statementBytes(bundle.statement)));
  if (!keyOk) problems.push("The funding account has no active, possession-proven ML-DSA-87 key on QoreChain.");
  else if (!signed) problems.push("QoreChain's pqcVerify refused the signature: the proof was changed or not signed by this account.");
  const items = [];
  for (const x of s.items) {
    const p = await chain.payment(x.id);
    const fromSender = !!p && getAddress(p.sender) === s.sender;
    const matches = !!p && p.phoneCommit?.toLowerCase() === phoneCommit(x.phone, x.salt).toLowerCase();
    items.push({ ...x, payment: p, fromSender, matches, ok: fromSender && matches });
  }
  return { statement: s, signed, keyOk, problems, items, ok: signed && !problems.length && items.every((i) => i.ok) };
}

/** The organiser's link for the auditor: the sealed proof rides in the #fragment, which browsers never send to a server. */
export const revealLink = (origin, sender, envelopeText) =>
  origin + "/proof/" + getAddress(sender) + "#reveal=" + encodeURIComponent(envelopeText);
export function revealFromHash(hash) {
  const m = String(hash || "").match(/[#&]reveal=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
