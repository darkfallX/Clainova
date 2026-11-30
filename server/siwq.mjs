// Sign In With QoreChain (SIWQ v1, from @qorechain/qoresign). An organiser
// proves they control a QoreChain account with both of its keys: an ADR-36
// secp256k1 signature and an ML-DSA-87 signature over the same sign-in text.
// The ML-DSA-87 key is checked against the one QoreChain itself has on record
// for the account (pqcKeyStatus, 0x0a02), so a stolen classical key alone, or a
// key the visitor made up, signs nobody in.
//
// What a sign-in unlocks: the phone salts of the payments that account funded,
// which payout proof needs. A salt together with the on-chain commitment would
// let anyone try every phone number, so they go to the funding account only.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Contract, getAddress, getBytes } from "ethers";
import { parseAddress, parseSiwqMessage, verifySiwq } from "@qorechain/qoresign";

const CHAIN = "qorechain-diana";
const HOUR = 3600;

export function createSiwq({ rpc, store, clock = () => Math.floor(Date.now() / 1000), keyStatus }) {
  const registry = rpc && new Contract("0x0000000000000000000000000000000000000a02", ["function pqcKeyStatus(address) view returns(bool,uint8,bytes,bool)"], rpc);
  const status =
    keyStatus ||
    (async (address) => {
      const [active, algorithm, key, proven] = await registry.pqcKeyStatus(address);
      return { active, algorithm: Number(algorithm), key, proven };
    });
  // Nonces live ten minutes and work once. A restart forgets them, which only
  // means asking for a new one.
  const nonces = new Map();
  const sweep = () => {
    for (const [n, until] of nonces) if (until < clock()) nonces.delete(n);
  };

  return {
    /** The fields the browser puts into the sign-in text. */
    challenge(host) {
      sweep();
      if (nonces.size > 5000) throw Object.assign(Error("Too many sign-ins in progress. Try again shortly."), { status: 429 });
      const nonce = randomBytes(12).toString("hex");
      nonces.set(nonce, clock() + 600);
      return {
        domain: host,
        uri: "https://" + host + "/",
        chainId: CHAIN,
        nonce,
        issuedAt: new Date(clock() * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        statement: "Sign in to Clainova to prove the payouts this account funded.",
      };
    },
    /** Checks a signed sign-in and returns the account, or throws with the reason. */
    async verify({ message, signature }, host) {
      const fields = parseSiwqMessage(String(message || ""));
      if (!nonces.has(fields.nonce) || nonces.get(fields.nonce) < clock()) throw Object.assign(Error("This sign-in has expired. Start again."), { status: 401 });
      nonces.delete(fields.nonce);
      const evm = getAddress(parseAddress(fields.address).hex);
      const key = await status(evm);
      if (!(key.active && key.algorithm === 1 && key.proven))
        throw Object.assign(Error("This account has no possession-proven ML-DSA-87 key on QoreChain, so it can't sign in."), { status: 401 });
      try {
        verifySiwq({
          message,
          signature,
          domain: host,
          nonce: fields.nonce,
          chainId: CHAIN,
          pqPublicKey: getBytes(key.key),
          requirePq: true,
          now: new Date(clock() * 1000),
        });
      } catch (err) {
        throw Object.assign(Error("QoreChain sign-in refused: " + err.message), { status: 401 });
      }
      return { account: fields.address, address: evm, until: clock() + HOUR };
    },
    /** A cookie value bound to the account, signed by the server, for an hour. */
    token: ({ address, until }) => address + "." + until + "." + store.sign("siwq:" + address + ":" + until),
    /** The signed-in account from a cookie value, or null. */
    who(value) {
      const [address, until, sig] = String(value || "").split(".");
      if (!/^0x[0-9a-fA-F]{40}$/.test(address || "") || !(Number(until) > clock())) return null;
      const want = Buffer.from(store.sign("siwq:" + address + ":" + until));
      const got = Buffer.from(String(sig || ""));
      return got.length === want.length && timingSafeEqual(got, want) ? getAddress(address) : null;
    },
  };
}
