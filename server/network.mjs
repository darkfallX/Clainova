import { findEvidence, observeWallet, readEvidence } from "./evidence.mjs";
import fs from "node:fs";
import {
  Contract,
  JsonRpcProvider,
  getBytes,
  hexlify,
  formatEther,
  id,
} from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import { FEST, requireThat } from "./common.mjs";
import { createSponsor } from "./sponsor.mjs";
export const TEST_RPC = "https://evm-testnet.qore.host";
export function authority(seed) {
  const pair = mldsa87.keygen(seed);
  const sign = (payload) => hexlify(mldsa87.sign(pair.secretKey, getBytes(payload)));
  return {
    publicKey: hexlify(pair.publicKey),
    where: "in-process",
    sign,
    // An escrow attestation: payload is the exact message the escrow checks.
    attest: async ({ payload }) => sign(payload),
    verify: (payload, sig) =>
      mldsa87.verify(pair.publicKey, getBytes(payload), getBytes(sig)),
  };
}
// The verifier key in its own process: rust/verifier, which signs nothing but
// V4 attestations for one escrow on one chain. The web server holds no seed and
// can only ask for an attestation; it checks the bytes signed are its own.
export async function remoteAuthority(url, token, contract, chainId) {
  const call = async (path, body) => {
    const res = await fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    requireThat(res.ok, "The verifier refused (" + res.status + ").", 502);
    return res.json();
  };
  const { publicKey } = await call("/key");
  const key = getBytes(publicKey);
  return {
    publicKey: hexlify(key),
    where: "separate process (Rust)",
    attest: async ({ id, destination, deadline, payload }) => {
      const out = await call("/attest", { contract, chainId, id, destination, deadline: Number(deadline) });
      requireThat(hexlify(getBytes(out.message)) === hexlify(getBytes(payload)), "The verifier signed different bytes.", 502);
      return out.signature;
    },
    verify: (payload, sig) => mldsa87.verify(key, getBytes(payload), getBytes(sig)),
  };
}
// Public and unauthenticated, so repeated calls must not reach Diana.
function cached(ms, load) {
  let value, at = 0;
  return () => {
    if (Date.now() - at > ms) {
      at = Date.now();
      value = load();
      value.catch(() => (at = 0));
    }
    return value;
  };
}
export async function liveAdapters(env, signer, store, sms) {
  const rpc = new JsonRpcProvider(env.RPC_URL || TEST_RPC);
  requireThat(
    (await rpc.getNetwork()).chainId === 9800n,
    "Set the Diana testnet RPC.",
  );
  const version = await escrowVersion(rpc, env.ESCROW_ADDRESS);
  const { abi } = JSON.parse(fs.readFileSync(version >= 4 ? "dist/contract-v4.json" : "dist/contract.json"));
  const escrow = new Contract(env.ESCROW_ADDRESS, abi, rpc);
  requireThat(
    (await escrow.token()).toLowerCase() === FEST.toLowerCase() &&
      (version >= 4 ? await escrow.verifierKey(0) : await escrow.verifierKey()) === signer.publicKey,
    "Escrow asset or verifier key mismatch.",
  );
  const sponsor = env.SPONSOR_MNEMONIC
    ? createSponsor({
        mnemonic: env.SPONSOR_MNEMONIC,
        store,
        balance: (wallet) => rpc.getBalance(wallet),
        escrow: env.ESCROW_ADDRESS,
      })
    : null;
  return {
    rpc,
    escrow,
    version,
    observeWallet,
    evidence: (row, kind, hash) => readEvidence(rpc, escrow, row, kind, hash),
    recover: (row, kind) => findEvidence(rpc, escrow, row, kind),
    sponsored: Boolean(sponsor),
    sponsor: (id, dest) => sponsor.pay(id, dest),
    sponsorAddress: sponsor?.address,
    sponsorSign: sponsor ? (bytes) => sponsor.sign(bytes) : null,
    fundDemo: sponsor ? (rows) => sponsor.fundDemo(rows) : null,
    sponsorAccount: sponsor?.account,
    relay: sponsor ? (message, gas) => sponsor.relay(message, gas) : null,
    send: sms.send,
    accepted: sms.accepted,
    // Operational state only: no phone data, keys or invitation details.
    health: cached(10000, async () => ({
      block: await rpc.getBlockNumber(),
      escrow: await escrow.getAddress(),
      channel: sms.channel,
      sponsor: sponsor
        ? {
            account: sponsor.account,
            testQor: formatEther(await rpc.getBalance(sponsor.address)),
          }
        : null,
    })),
    read: async (id) => {
      const p = await escrow.payments(id);
      return {
        state: ["draft", "funded", "collected", "refunded"][Number(p.state)],
        amount: Number(p.amount),
        expiry: Number(p.expiry),
        sender: p.sender,
        destination: p.recipient,
      };
    },
  };
}

// V4 has threshold(); earlier versions don't. Read from the contract itself, so
// the app follows whatever ESCROW_ADDRESS points at.
export async function escrowVersion(rpc, address) {
  try {
    const out = await rpc.call({ to: address, data: id("threshold()").slice(0, 10) });
    return out && out.length === 66 ? 4 : 3;
  } catch {
    return 3;
  }
}
