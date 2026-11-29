// Attacks on the escrow contract's own checks, for /try/steal. Each one is a
// read-only eth_call against ClainovaClaimsV3 on Diana: nothing is broadcast,
// no gas is spent, and only Diana's answer leaves the server. Signatures made
// here are never returned and are dropped after the call.
import { Wallet, getBytes, hexlify } from "ethers";
import { requireThat } from "./common.mjs";

const REST = "https://api-testnet.qore.host";
// The guardian's real freeze from 27 November 2026 (nonce 0), see
// submission/diana-deployment-v3.json.
export const GUARDIAN_FREEZE = "24461513859F47166D0B52947DDD8902CC2E40E292CBE43643920846310E92E8";

export function createProbes({ escrow, signer, waiting, keyedWallet, fetchTx = defaultFetchTx, clock = () => Math.floor(Date.now() / 1000) }) {
  // Diana's answer to a call, word for word.
  async function answer(call) {
    try {
      await call();
      return { refused: false, reason: "Accepted" };
    } catch (err) {
      const reason = err.reason || err.revert?.args?.[0] || err.shortMessage || "Reverted";
      return { refused: true, reason: String(reason).replace(/^execution reverted:?\s*/i, "") };
    }
  }
  async function attestation(id, destination) {
    const deadline = clock() + 600;
    return { deadline, signature: signer.sign(await escrow.message(id, destination, deadline)) };
  }
  const flip = (signature) => {
    const bytes = getBytes(signature);
    bytes[1000] ^= 1;
    return hexlify(bytes);
  };
  const kinds = {
    // A wallet with a proven ML-DSA-87 key presents a real attestation with
    // one bit changed. The same call with the untouched signature passes, so
    // the bit is the only reason for the refusal.
    async bitflip() {
      const id = waiting();
      requireThat(id, "No demo payment is waiting right now. Try again in a minute.", 409);
      const { deadline, signature } = await attestation(id, keyedWallet);
      const refused = await answer(() => escrow.claim.staticCall(id, deadline, flip(signature), { from: keyedWallet }));
      const control = await answer(() => escrow.claim.staticCall(id, deadline, signature, { from: keyedWallet }));
      return { ...refused, control: control.refused ? control.reason : "Accepted" };
    },
    // A perfectly valid attestation for an ordinary account with no
    // post-quantum key. pqcKeyStatus refuses it before the signature matters.
    async classical() {
      const id = waiting();
      requireThat(id, "No demo payment is waiting right now. Try again in a minute.", 409);
      const account = Wallet.createRandom().address;
      const { deadline, signature } = await attestation(id, account);
      return answer(() => escrow.claim.staticCall(id, deadline, signature, { from: account }));
    },
    // Replays the guardian's real, already used freeze signature.
    async replay() {
      const tx = await fetchTx(GUARDIAN_FREEZE);
      const message = tx?.tx?.body?.messages?.[0];
      requireThat(message?.payload, "Could not read the guardian's freeze from Diana.", 502);
      const data = hexlify(Buffer.from(message.payload, "base64"));
      return answer(() => escrow.runner.call({ to: escrow.target, data }));
    },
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
