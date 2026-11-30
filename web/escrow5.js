// ClainovaClaimsV5, shared by the browser and the server: the assets it takes,
// amounts, calldata, the sentence a recipient signs and the phone commitment.
import { Interface, keccak256, solidityPacked, getAddress, ZeroAddress } from "ethers";

// The app keeps every amount in millionths (6 decimals, like fUSD) and scales
// it to each asset's own decimals only at the chain boundary.
export const ASSETS = {
  "0x97143B771D34ddb9130b807b135Ae675A5a963CA": { symbol: "fUSD", decimals: 6 },
  "0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A": { symbol: "fBTC", decimals: 8 },
  "0x02292293c13880a26242690eb70a0e42B8E91c28": { symbol: "fETH", decimals: 18 },
  [ZeroAddress]: { symbol: "QOR", decimals: 18, native: true },
};
export const FUSD = "0x97143B771D34ddb9130b807b135Ae675A5a963CA";
export const assetOf = (address) => ASSETS[getAddress(address || FUSD)] || null;
export const symbolOf = (address) => assetOf(address)?.symbol || "fUSD";
const scale = (address) => 10n ** BigInt(assetOf(address).decimals - 6);
export const toChain = (address, micro) => BigInt(micro) * scale(address);
export const fromChain = (address, units) => {
  const s = scale(address);
  return BigInt(units) % s === 0n ? Number(BigInt(units) / s) : NaN;
};
// Streams the organiser can pick: a lump sum, a week, a month or a quarter.
export const VEST_CHOICES = [0, 604800, 2592000, 7776000];

export const escrowV5 = new Interface([
  "function fund(address asset,(bytes32 salt,uint128 amount,uint64 expiry,uint32 vestSeconds,bytes32 secretCommit,bytes32 phoneCommit) d) payable returns (bytes32)",
  "function fundMany(address asset,(bytes32 salt,uint128 amount,uint64 expiry,uint32 vestSeconds,bytes32 secretCommit,bytes32 phoneCommit)[] deposits) payable returns (bytes32[])",
  "function fundSent((bytes32 salt,uint128 amount,uint64 expiry,uint32 vestSeconds,bytes32 secretCommit,bytes32 phoneCommit) d) returns (bytes32)",
  "function claim(bytes32 id,uint64 deadline,bytes32 secret,bytes[] attestations,bytes recipientSignature,address payTo)",
  "function withdraw(bytes32 id)",
  "function redirect(bytes32 id,address payTo)",
  "function refund(bytes32 id)",
]);
const assetAddress = (row) => getAddress(row.asset || FUSD);
export const deposit = (row) => [
  row.salt,
  toChain(assetAddress(row), row.amount),
  row.expiry,
  row.vestSeconds || 0,
  row.secretCommit,
  row.phoneCommit,
];
export const fundData = (row) => escrowV5.encodeFunctionData("fund", [assetAddress(row), deposit(row)]);
export const fundSentData = (row) => escrowV5.encodeFunctionData("fundSent", [deposit(row)]);
export const fundManyData = (rows) => escrowV5.encodeFunctionData("fundMany", [assetAddress(rows[0]), rows.map(deposit)]);
export const claimData = (id, deadline, secret, attestations, signature, payTo) =>
  escrowV5.encodeFunctionData("claim", [id, deadline, secret, attestations, signature, payTo]);
export const withdrawData = (id) => escrowV5.encodeFunctionData("withdraw", [id]);
export const redirectData = (id, payTo) => escrowV5.encodeFunctionData("redirect", [id, payTo]);

// What the recipient's own ML-DSA-87 key signs, after QoreSign's
// "qorechain-msg-v1|qorechain-diana|" prefix; the contract rebuilds it.
export function claimText(id, wallet, payTo, deadline, contract, evmChainId = 9800) {
  return (
    "Clainova: collect payment " + id.toLowerCase() +
    " as " + wallet.toLowerCase() +
    " into " + payTo.toLowerCase() +
    " before " + String(deadline) +
    " (contract " + contract.toLowerCase() + ", chain " + String(evmChainId) + ")"
  );
}

// keccak256 of the number and a secret salt. Without the salt, Nigeria's whole
// mobile number space could be hashed in minutes; with it, the commitment says
// nothing until the organiser chooses to reveal both.
export const phoneCommit = (phone, salt) =>
  keccak256(solidityPacked(["string", "string", "string", "bytes32"], ["clainova-phone-v1|", phone, "|", salt]));

// How much of a stream has vested: in vesting.js, which the first page loads
// without ethers.
export { vestedNow } from "./vesting.js";
