// Assistant keys: an organiser links a key that may fund escrow payments from
// the organiser's account, up to a daily fUSD cap QoreChain enforces, until an
// expiry. Messages are encoded by hand, field for field as @qorechain/sdk does
// (tests/assistant.test.mjs compares the bytes), so neither the browser nor the
// server has to load the whole SDK.
import { BinaryWriter } from "cosmjs-types/binary.js";
import { Interface, getAddress, getBytes, sha256 } from "ethers";
import { escrowV5, fundData as fundDataV5 } from "./escrow5.js";

export const CHAIN_ID = "qorechain-diana";
export const ASSISTANT_GAS = 400000n; // one fund call; 651k measured for the whole relayed tx
export const RELAY_GAS = 900000n;
export const MAX_ASSISTANT_DAYS = 30;
export const MAX_DAILY_CAP = 100000000n; // 100 test fUSD
const escrowCalls = new Interface([
  "function fund(bytes32,uint128,uint64,bytes32)",
  "function fundMany((bytes32,uint128,uint64,bytes32)[])",
]);
const tokenCalls = new Interface(["function approve(address,uint256)"]);
export const selectors = {
  fund: escrowCalls.getFunction("fund").selector,
  fundMany: escrowCalls.getFunction("fundMany").selector,
  approve: tokenCalls.getFunction("approve").selector,
};
export const selectorsV5 = {
  fund: escrowV5.getFunction("fund").selector,
  fundMany: escrowV5.getFunction("fundMany").selector,
};

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const be64 = (n) => {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const lp = (b) => concat([be64(b.length), b]);

// The rule every assistant key of an account shares: fUSD only, at most `cap`
// a day and per payment, and only the escrow's fund and fundMany as calls.
// QoreChain counts an approval as outflow too, so the organiser approves the
// escrow itself and the assistant never needs to.
export function assistantRule(cap, token, escrow, version = 4) {
  const calls = version >= 5 ? selectorsV5 : selectors;
  const fusd = "erc20/" + getAddress(token);
  return {
    id: "clainova-assistants",
    enabled: true,
    allowedDenoms: [fusd],
    denomLimits: [{ denom: fusd, perTxLimit: String(cap), dailyLimit: String(cap) }],
    allowedEvmCalls: [getAddress(escrow) + "/" + calls.fund, getAddress(escrow) + "/" + calls.fundMany],
  };
}

function encodeRule(w, rule) {
  const r = BinaryWriter.create();
  if (rule.id) r.uint32(10).string(rule.id);
  if (rule.dailyLimit && BigInt(rule.dailyLimit) !== 0n) r.uint32(16).int64(BigInt(rule.dailyLimit));
  if (rule.perTxLimit && BigInt(rule.perTxLimit) !== 0n) r.uint32(24).int64(BigInt(rule.perTxLimit));
  for (const d of rule.allowedDenoms || []) r.uint32(34).string(d);
  if (rule.enabled) r.uint32(40).bool(true);
  for (const c of rule.allowedEvmCalls || []) r.uint32(50).string(c);
  for (const d of rule.denomLimits || []) {
    const x = BinaryWriter.create();
    if (d.denom) x.uint32(10).string(d.denom);
    if (d.perTxLimit) x.uint32(18).string(d.perTxLimit);
    if (d.dailyLimit) x.uint32(26).string(d.dailyLimit);
    r.uint32(58).bytes(x.finish());
  }
  w.uint32(26).bytes(r.finish());
}

// MsgUpdateSpendingRules replaces the account's rules wholesale.
export function spendingRulesMsg(account, rule) {
  const w = BinaryWriter.create().uint32(10).string(account).uint32(18).string(account);
  encodeRule(w, rule);
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules", value: w.finish() };
}

// The text the assistant key signs (EIP-191) to prove it holds the key.
export function linkText(account, assistant) {
  return [
    "QoreChain authenticator link v1",
    "chain: " + CHAIN_ID,
    "account: " + account,
    "scheme: secp256k1",
    "key: " + hex(getBytes(getAddress(assistant))),
  ].join("\n");
}

export function registerAssistantMsg({ account, assistant, expiry, label, proof }) {
  const w = BinaryWriter.create()
    .uint32(10)
    .string(account)
    .uint32(18)
    .string(account)
    .uint32(26)
    .string("secp256k1")
    .uint32(34)
    .bytes(getBytes(getAddress(assistant)))
    .uint32(42)
    .string("evm")
    .uint32(48)
    .int64(BigInt(expiry));
  if (label) w.uint32(58).string(label);
  w.uint32(66).bytes(getBytes(proof));
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgRegisterAuthenticator", value: w.finish() };
}

export function revokeAssistantMsg(account, assistant) {
  const value = BinaryWriter.create()
    .uint32(10)
    .string(account)
    .uint32(18)
    .string(account)
    .uint32(26)
    .string("secp256k1")
    .uint32(34)
    .bytes(getBytes(getAddress(assistant)))
    .finish();
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgRevokeAuthenticator", value };
}

// The 32 bytes that bind one EVM call to its chain, account, key and nonce (QoreChain's v2 digest).
export function evmDigest({ account, assistant, to, value = "0", data, nonce, gasLimit = ASSISTANT_GAS }) {
  return sha256(
    concat([
      utf8("qorechain-evm-auth-v2"),
      lp(utf8(CHAIN_ID)),
      lp(utf8(account)),
      lp(getBytes(getAddress(assistant))),
      lp(utf8(to)),
      lp(utf8(value)),
      lp(getBytes(data)),
      be64(nonce),
      be64(gasLimit),
    ]),
  );
}

// Wei as the chain writes it, e.g. "1.5 QOR (1500000000000000000 wei)".
function qorText(value) {
  const wei = BigInt(value);
  const one = 10n ** 18n;
  const frac = (wei % one).toString().padStart(18, "0").replace(/0+$/, "");
  return wei / one + (frac ? "." + frac : "") + " QOR (" + wei + " wei)";
}

// What the assistant signs since QoreChain v3.3.0: the call in readable lines,
// with the digest last. The chain rebuilds this text from the message and
// refuses a signature over the bare digest.
export function evmAuthorizationText(call) {
  const { account, to, value = "0", data, nonce, gasLimit = ASSISTANT_GAS } = call;
  const body = getBytes(data);
  return [
    "QoreChain authorization v1",
    "action: evm call",
    "chain: " + CHAIN_ID,
    "account: " + account,
    "to: " + to,
    "value: " + qorText(value),
    "data: " + (body.length ? body.length + " bytes, starts 0x" + hex(body.slice(0, 4)) : "none"),
    "gas limit: " + gasLimit,
    "nonce: " + nonce,
    "digest: " + evmDigest(call),
  ].join("\n");
}

// MsgExecuteEVM: the relayer broadcasts and pays; the call runs as `account`.
export function executeEvmMsg({ relayer, account, assistant, signature, to, data, nonce, gasLimit = ASSISTANT_GAS }) {
  const w = BinaryWriter.create()
    .uint32(10)
    .string(relayer)
    .uint32(18)
    .string(account)
    .uint32(26)
    .string("secp256k1")
    .uint32(34)
    .bytes(getBytes(getAddress(assistant)))
    .uint32(42)
    .bytes(getBytes(signature))
    .uint32(50)
    .string(to)
    .uint32(58)
    .string("0");
  const body = getBytes(data);
  if (body.length) w.uint32(66).bytes(body);
  // Like the SDK, the nonce is written even when it is 0.
  w.uint32(72).uint64(BigInt(gasLimit)).uint32(80).uint64(BigInt(nonce));
  return { typeUrl: "/qorechain.abstractaccount.v1.MsgExecuteEVM", value: w.finish() };
}

// A V5 row carries its phone commitment, asset and schedule; a V4 row doesn't.
export const fundData = (row) =>
  row.phoneCommit ? fundDataV5(row) : escrowCalls.encodeFunctionData("fund", [row.salt, row.amount, row.expiry, row.secretCommit]);
export const approveData = (spender, amount) => tokenCalls.encodeFunctionData("approve", [spender, amount]);
