// ClainovaPocket on Diana (submission/diana-pocket.json): a recipient's fUSD
// under a daily limit, spent only with the owner's ML-DSA-87 signature.
// Shared by the browser and the server's relay rules.
import { Interface, AbiCoder, keccak256, concat, getCreate2Address, toUtf8Bytes } from "ethers";

export const POCKET_FACTORY = "0xDA6426D73C187264376d178f3c2A61b4c11A3b6A";
export const POCKET_IMPLEMENTATION = "0x3E0cba665666c7a8BB6578BA0330bbd712b7fb02";
export const factoryCalls = new Interface(["function create(bytes32 recoveryKeyHash,uint128 limit) returns (address)"]);
export const pocketCalls = new Interface([
  "function send(address to,uint128 amount,uint64 deadline,bytes signature)",
  "function nonce() view returns (uint64)",
  "function dailyLimit() view returns (uint128)",
  "function spentToday() view returns (uint128)",
  "function day() view returns (uint64)",
  "function owner() view returns (address)",
]);
const coder = AbiCoder.defaultAbiCoder();
// The factory's CREATE2 address for `owner`'s pocket, existing or not.
export function pocketFor(owner) {
  const code = concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", POCKET_IMPLEMENTATION, "0x5af43d82803e903d91602b57fd5bf3"]);
  return getCreate2Address(POCKET_FACTORY, keccak256(coder.encode(["address"], [owner])), keccak256(code));
}
export const createData = (recoveryKeyHash, limit) => factoryCalls.encodeFunctionData("create", [recoveryKeyHash, limit]);
const SEND = keccak256(toUtf8Bytes("ClainovaPocket/send/v1"));
// The exact bytes the owner's key signs for one payment out of the pocket.
export const sendMessage = (pocket, nonce, deadline, to, amount, chainId = 9800) =>
  coder.encode(["bytes32", "uint256", "address", "uint64", "uint64", "address", "uint128"], [SEND, chainId, pocket, nonce, deadline, to, amount]);
export const sendData = (to, amount, deadline, signature) => pocketCalls.encodeFunctionData("send", [to, amount, deadline, signature]);
