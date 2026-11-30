// An independent model of ClainovaClaimsV4, written from its rules rather than
// from the Solidity. tests/contract/escrow-v4-diff.cjs runs the same random
// steps against the model and the real contract and requires identical
// outcomes, refusal reasons, payment records and token balances after every step.
// Signatures are modelled by their meaning (valid for this message or not); the
// contract side uses real ML-DSA-87 signatures.

export const MAX_PERIOD = 30n * 86400n;
export const MAX_BATCH = 50;
export const TIP_BPS = 50n;
export const TIP_CAP = 100000n;
const ZERO = "0x" + "00".repeat(32);

export function createModel({ escrow, keys, threshold }) {
  const payments = new Map(); // id -> { sender, expiry, state, amount, recipient, secretCommit }
  const balances = new Map(); // address -> bigint (token)
  let frozen = false;
  let guardianNonce = 0n;
  let verifiers = [...keys];
  let k = threshold;
  const bal = (a) => balances.get(a) || 0n;
  const move = (from, to, amount) => {
    balances.set(from, bal(from) - amount);
    balances.set(to, bal(to) + amount);
  };
  const refuse = (reason) => ({ ok: false, reason });

  function open(sender, d, now) {
    if (!(d.amount > 0n && d.expiry > now && d.expiry <= now + MAX_PERIOD && d.secretCommit !== ZERO)) return "Invalid payment";
    if (payments.has(d.id)) return "Duplicate payment";
    return null;
  }

  return {
    get frozen() {
      return frozen;
    },
    get guardianNonce() {
      return guardianNonce;
    },
    get threshold() {
      return k;
    },
    get verifierCount() {
      return verifiers.length;
    },
    payment: (id) => payments.get(id),
    balance: bal,
    mint(to, amount) {
      balances.set(to, bal(to) + amount);
    },
    // d: { id, amount, expiry, secretCommit }; the caller has approved enough.
    fund(sender, d, now) {
      const why = open(sender, d, now);
      if (why) return refuse(why);
      if (bal(sender) < d.amount) return refuse("Deposit failed");
      payments.set(d.id, { sender, expiry: d.expiry, state: 1, amount: d.amount, recipient: null, secretCommit: d.secretCommit });
      move(sender, escrow, d.amount);
      return { ok: true };
    },
    fundMany(sender, deposits, now) {
      if (deposits.length === 0 || deposits.length > MAX_BATCH) return refuse("Invalid batch");
      const seen = new Set();
      let total = 0n;
      for (const d of deposits) {
        const why = open(sender, d, now) || (seen.has(d.id) ? "Duplicate payment" : null);
        if (why) return refuse(why);
        seen.add(d.id);
        total += d.amount;
      }
      if (bal(sender) < total) return refuse("Deposit failed");
      for (const d of deposits)
        payments.set(d.id, { sender, expiry: d.expiry, state: 1, amount: d.amount, recipient: null, secretCommit: d.secretCommit });
      move(sender, escrow, total);
      return { ok: true };
    },
    // c: { caller, id, deadline, secretMatches, keyOk, ownSignatureValid, attestations: [true|false per slot], slots }
    claim(c, now) {
      if (frozen) return refuse("Claims frozen");
      const p = payments.get(c.id);
      if (!p || p.state !== 1) return refuse("Payment closed");
      if (!(now < c.deadline && c.deadline <= p.expiry)) return refuse("Signature expired");
      if (!c.secretMatches) return refuse("Wrong link secret");
      if (!c.keyOk) return refuse("Register a possession-proven ML-DSA key");
      if (!c.ownSignatureValid) return refuse("Invalid recipient signature");
      if (c.attestations.length !== verifiers.length) return refuse("Invalid attestation");
      const valid = c.attestations.filter(Boolean).length;
      if (valid < k) return refuse("Invalid attestation");
      p.state = 2;
      p.recipient = c.caller;
      move(escrow, c.caller, p.amount);
      return { ok: true };
    },
    refund(caller, id, now) {
      const p = payments.get(id);
      if (!p || p.state !== 1 || now < p.expiry) return refuse("Refund unavailable");
      p.state = 3;
      let tip = 0n;
      if (caller !== p.sender) {
        tip = (p.amount * TIP_BPS) / 10000n;
        if (tip > TIP_CAP) tip = TIP_CAP;
      }
      if (tip > 0n) move(escrow, caller, tip);
      move(escrow, p.sender, p.amount - tip);
      return { ok: true };
    },
    // g: { nonce, signatureValid }
    freeze(g) {
      if (g.nonce !== guardianNonce) return refuse("Stale nonce");
      if (!g.signatureValid) return refuse("Invalid guardian signature");
      guardianNonce++;
      frozen = true;
      return { ok: true };
    },
    rotate(g, newKeys, newK) {
      if (g.nonce !== guardianNonce) return refuse("Stale nonce");
      if (!g.signatureValid) return refuse("Invalid guardian signature");
      if (!(newKeys.length > 0 && newKeys.length <= 3 && newK > 0 && newK <= newKeys.length)) return refuse("Invalid verifiers");
      if (new Set(newKeys).size !== newKeys.length || newKeys.includes("guardian")) return refuse("Invalid verifiers");
      guardianNonce++;
      verifiers = [...newKeys];
      k = newK;
      frozen = false;
      return { ok: true };
    },
  };
}
