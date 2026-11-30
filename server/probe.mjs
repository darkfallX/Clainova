// Attacks on the escrow contract's own checks, for /try/steal. Each one is a
// read-only eth_call against the live escrow on Diana: nothing is broadcast,
// no gas is spent, and only Diana's answer leaves the server. Signatures made
// here are never returned and are dropped after the call.
import { Wallet, getBytes, hexlify } from "ethers";
import { requireThat } from "./common.mjs";

const REST = "https://api-testnet.qore.host";
// Each contract's real guardian freeze (nonce 0), already used: V3's from
// 27 November 2026, V4's from 29 November (submission/diana-deployment-v3.json, -v4.json).
export const GUARDIAN_FREEZE = "24461513859F47166D0B52947DDD8902CC2E40E292CBE43643920846310E92E8";
export const GUARDIAN_FREEZE_V4 = "37EEF1F50480D997CD25CDCE3D296434AC364896DF6DB15CE78D76A75FA1B728";

// keyed: a wallet with a registered, possession-proven ML-DSA-87 key. On V4 it
// also signs the claim sentence (sign), and secretFor gives a payment's link secret.
export function createProbes({ escrow, signer, waiting, keyedWallet, version = 3, sign, secretFor, fetchTx = defaultFetchTx, clock = () => Math.floor(Date.now() / 1000) }) {
  const v4 = version >= 4;
  // Diana's answer to a call, word for word.
  async function answer(call) {
    try {
      await call();
      return { refused: false, reason: "Accepted" };
    } catch (err) {
      // Only the contract refusing counts as an answer; anything else is a fault here.
      if (err.code !== "CALL_EXCEPTION") throw err;
      const reason = err.reason || err.revert?.args?.[0] || err.shortMessage || "Reverted";
      return { refused: true, reason: String(reason).replace(/^execution reverted:?\s*/i, "") };
    }
  }
  async function attestation(id, destination) {
    const deadline = clock() + 600;
    const payload = await escrow.message(id, destination, deadline);
    // V5 binds the payment's phone commitment, and needs both verifier keys.
    const phoneCommit = version >= 5 ? (await escrow.payments(id)).phoneCommit : undefined;
    const signature = await signer.attest({ id, destination, deadline, payload, ...(phoneCommit ? { phoneCommit } : {}) });
    let others = [],
      secondRefused = null;
    if (version >= 5 && signer.cosigner) {
      // The second key, on its own host, checks the request on Diana first and
      // may refuse it; say so rather than fail the probe.
      try {
        others = [await signer.cosigner.attest({ id, destination, deadline, payload, phoneCommit })];
      } catch (err) {
        secondRefused = err.message;
        others = ["0x" + "00".repeat(4627)];
      }
    }
    return { deadline, signature, others, secondRefused };
  }
  const flip = (signature) => {
    const bytes = getBytes(signature);
    bytes[1000] ^= 1;
    return hexlify(bytes);
  };
  // A claim as the escrow version expects it, read-only.
  async function claim(id, from, deadline, attestationSig, { secret, others = [] } = {}) {
    if (!v4) return escrow.claim.staticCall(id, deadline, attestationSig, { from });
    if (version >= 5) {
      const mine = sign(await escrow.recipientMessage(id, from, from, deadline));
      return escrow.claim.staticCall(id, deadline, secret ?? secretFor(id), [attestationSig, ...others], mine, from, { from });
    }
    const mine = sign(await escrow.recipientMessage(id, from, deadline));
    return escrow.claim.staticCall(id, deadline, secret ?? secretFor(id), [attestationSig], mine, { from });
  }
  // The first waiting payment Diana still holds as funded (state 1).
  async function payment() {
    const ids = [].concat(waiting() || []);
    for (const id of ids) {
      const p = await escrow.payments?.(id).catch(() => null);
      if (!p || Number(p[2]) === 1) return id;
    }
    requireThat(false, "No demo payment is waiting right now. Try again in a minute.", 409);
  }
  const kinds = {
    // A wallet with a proven ML-DSA-87 key presents a real attestation with
    // one bit changed. The same call with the untouched signature passes, so
    // the bit is the only reason for the refusal.
    async bitflip() {
      const id = await payment();
      const { deadline, signature, others } = await attestation(id, keyedWallet);
      const refused = await answer(() => claim(id, keyedWallet, deadline, flip(signature), { others }));
      const control = await answer(() => claim(id, keyedWallet, deadline, signature, { others }));
      return { ...refused, control: control.refused ? control.reason : "Accepted" };
    },
    // A perfectly valid attestation for an ordinary account with no
    // post-quantum key. pqcKeyStatus refuses it before the signature matters.
    async classical() {
      const id = await payment();
      const account = Wallet.createRandom().address;
      const { deadline, signature, others, secondRefused } = await attestation(id, account);
      // The escrow checks the wallet's key before any attestation, so Diana's
      // answer is about the key even when the second verifier already refused.
      const refused = await answer(() => claim(id, account, deadline, signature, { others }));
      return { ...refused, ...(secondRefused ? { also: "The second verifier, on its own host, had already refused to sign: this wallet has no possession-proven ML-DSA-87 key." } : {}) };
    },
    // Replays the guardian's real, already used freeze signature.
    async replay() {
      const tx = await fetchTx(v4 ? GUARDIAN_FREEZE_V4 : GUARDIAN_FREEZE);
      const message = tx?.tx?.body?.messages?.[0];
      requireThat(message?.payload, "Could not read the guardian's freeze from Diana.", 502);
      const data = hexlify(Buffer.from(message.payload, "base64"));
      return answer(() => escrow.runner.call({ to: escrow.target, data }));
    },
    // V4: everything valid except the link secret.
    ...(v4
      ? {
          async secret() {
            const id = await payment();
            const { deadline, signature, others } = await attestation(id, keyedWallet);
            const wrong = hexlify(Wallet.createRandom().privateKey);
            const refused = await answer(() => claim(id, keyedWallet, deadline, signature, { secret: wrong, others }));
            const control = await answer(() => claim(id, keyedWallet, deadline, signature, { others }));
            return { ...refused, control: control.refused ? control.reason : "Accepted" };
          },
        }
      : {}),
  };
  return {
    kinds: Object.keys(kinds),
    async run(kind) {
      requireThat(Object.hasOwn(kinds, kind), "Unknown attack.", 400);
      return { kind, at: clock(), ...(await kinds[kind]()) };
    },
  };
}

async function defaultFetchTx(hash) {
  const res = await fetch(REST + "/cosmos/tx/v1beta1/txs/" + hash, { signal: AbortSignal.timeout(20000) });
  requireThat(res.ok, "Could not read the guardian's freeze from Diana.", 502);
  return res.json();
}
