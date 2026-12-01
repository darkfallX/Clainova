// Payout proof in the browser: the auditor's own browser asks Diana, never
// Clainova's server, whether a reveal holds (see web/payout-proof.js).
import { Contract, JsonRpcProvider, getBytes, hexlify } from "ethers";
import { checkReveal, readBundle } from "./payout-proof.js";
// The page loads this one module lazily; it brings everything payout proof needs.
export { phoneCommit, deposit, FUSD } from "./escrow5.js";
export { revealStatement, revealBundle, statementBytes, revealLink, revealFromHash, parseStatement, coverage, listMemo } from "./payout-proof.js";

const RPC = "https://evm-testnet.qore.host";
const PAYMENTS =
  "function payments(bytes32) view returns (address sender,uint64 expiry,uint8 state,uint128 amount,uint128 paid,address recipient,uint64 vestStart,uint32 vestSeconds,address payTo,address asset,bytes32 secretCommit,bytes32 phoneCommit)";
const STATES = ["none", "open", "collected", "refunded"];

/** Reads for checkReveal, straight from Diana's public EVM endpoint. */
export function dianaReads(escrowAddress) {
  const rpc = new JsonRpcProvider(RPC, 9800, { staticNetwork: true });
  const registry = new Contract("0x0000000000000000000000000000000000000a02", ["function pqcKeyStatus(address) view returns(bool,uint8,bytes,bool)"], rpc);
  const verify = new Contract("0x0000000000000000000000000000000000000a01", ["function pqcVerify(bytes,bytes,bytes) view returns(bool)"], rpc);
  const escrow = new Contract(escrowAddress, [PAYMENTS], rpc);
  return {
    async keyStatus(address) {
      const [active, algorithm, key, proven] = await registry.pqcKeyStatus(address);
      return { active, algorithm: Number(algorithm), key, proven };
    },
    // QoreChain's own ML-DSA-87 precompile decides, not this page's code.
    pqcVerify: (key, signature, message) => verify.pqcVerify(getBytes(key), getBytes(signature), hexlify(message)),
    async payment(id) {
      const p = await escrow.payments(id);
      if (Number(p.state) === 0) return null;
      return {
        sender: p.sender,
        phoneCommit: p.phoneCommit,
        state: STATES[Number(p.state)],
        amount: p.amount,
        paid: p.paid,
        asset: p.asset,
        recipient: p.recipient,
        payTo: p.payTo,
      };
    },
    close: () => rpc.destroy(),
  };
}

/** Opens nothing: takes the auditor's decrypted bundle text and checks it on Diana. */
export async function checkOnDiana(plaintext, escrowAddress, page, auditor) {
  const reads = dianaReads(escrowAddress);
  try {
    return await checkReveal(readBundle(plaintext), reads, { page, auditor });
  } finally {
    reads.close();
  }
}
