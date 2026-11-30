import { requireThat } from "./common.mjs";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx.js";
import { BinaryReader } from "cosmjs-types/binary.js";
import { Interface, getAddress } from "ethers";
import { evmAddress } from "../web/native.js";
import { POCKET_FACTORY, pocketFor, factoryCalls, pocketCalls } from "../web/pocket.js";
const root = "https://api-testnet.qore.host";
// Shared by the recipient proxy below and the server's own gas sponsor.
export const broadcast = (raw) =>
  request("broadcast", "/cosmos/tx/v1beta1/txs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tx_bytes: raw, mode: "BROADCAST_MODE_SYNC" }),
  });
// Newest first. Used to find a cross-VM settlement whose browser never reported
// it: these leave no EVM log, so only the native index knows them.
export const nativeSearch = (query) =>
  request(
    "search",
    "/cosmos/tx/v1beta1/txs?query=" +
      encodeURIComponent(query) +
      "&order_by=ORDER_BY_DESC&pagination.limit=20",
  );
export function chainRead(action, value) {
  const prefix = {
    receipt: "/cosmos/tx/v1beta1/txs/",
    account: "/cosmos/auth/v1beta1/account_info/",
    key: "/qorechain/pqc/v1/account/",
    window: "/qorechain/pqc/v1/evm_window/",
    kem: "/qorechain/pqc/v1/kem/",
    bank: "/cosmos/bank/v1beta1/balances/",
    // Keys linked to an account, and the spending rules that bound them.
    authenticators: (v) => "/qorechain/abstractaccount/v1/accounts/" + v + "/authenticators",
    rules: (v) => "/qorechain/abstractaccount/v1/accounts/" + v + "/spending_rules",
    // "<qor1 account>/<key hex>": the nonce the key's next call must carry.
    nonce: (v) => "/qorechain/abstractaccount/v1/auth_nonce/" + v,
  }[action];
  requireThat(prefix, "Unknown network read.");
  return request(action, typeof prefix === "function" ? prefix(value) : prefix + value);
}
async function request(action, path, options = {}) {
  let res;
  // Reads are safe to repeat, so one dropped connection is not an error.
  for (let left = options.method ? 0 : 2; ; left--) {
    try {
      res = await fetch(root + path, {
        ...options,
        signal: AbortSignal.timeout(options.method ? 14000 : 7000),
      });
      if (res.status < 500 || !left) break;
    } catch (err) {
      if (!left) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  if (res.status === 404 && action === "receipt") return { pending: true };
  // An account that never linked a key has no abstract-account record yet.
  if (res.status === 404 && action === "authenticators") return { authenticators: [] };
  if (res.status === 404 && action === "rules") return { rules: [] };
  requireThat(
    res.ok,
    action === "account"
      ? "Account unavailable. Fund this address with test QOR first."
      : "Diana could not complete this request.",
    502,
  );
  return res.json();
}
export async function nativeRequest(action, value, body, method, contracts = {}) {
  if (action === "broadcast" && method === "POST") {
    requireThat(
      typeof body.raw === "string" && body.raw.length <= 32000,
      "Invalid signed transaction.",
    );
    const raw = TxRaw.decode(Buffer.from(body.raw, "base64"));
    const { messages } = TxBody.decode(raw.bodyBytes);
    requireThat(allowedTransaction(messages, contracts), "Unsupported setup transaction.");
    return broadcast(body.raw);
  }
  if (
    action === "receipt" &&
    method === "GET" &&
    /^[0-9A-Fa-f]{64}$/.test(value)
  )
    return chainRead(action, value);
  if (action === "quote" && method === "GET") {
    requireThat(
      contracts.token && /^[1-9][0-9]{0,6}$/.test(String(value)) && Number(value) <= MAX_SWAP,
      "Invalid swap amount.",
    );
    return request(
      "quote",
      "/qorechain/amm/v1/quote/exact_in?pool_id=" +
        POOL +
        "&denom_in=erc20:" +
        contracts.token +
        "&amount_in=" +
        value,
    );
  }
  // A quote for collecting QOR or fETH as fUSD: "qor-<uqor>" or "feth-<wei>".
  if (action === "stable" && method === "GET") {
    const m = /^(qor|feth)-([1-9][0-9]{0,24})$/.exec(String(value));
    requireThat(m, "Invalid swap amount.");
    const route = STABLE[m[1]];
    return request(
      "quote",
      "/qorechain/amm/v1/quote/exact_in?pool_id=" + route.pool + "&denom_in=" + route.denomIn + "&amount_in=" + m[2],
    );
  }
  requireThat(
    method === "GET" &&
      action !== "receipt" &&
      /^qor1[0-9a-z]{38}$/.test(value),
    "Invalid native address.",
  );
  return chainRead(action, value);
}

const CROSS_VM = "/qorechain.crossvm.v1.MsgCrossVMCall";
const tokenAbi = new Interface([
  "function approve(address,uint256)",
  "function transfer(address,uint256)",
]);
// V3 and V4 calls: V4's fund adds the link-secret commitment, and its claim the
// secret, the verifier attestations and the recipient's own signature.
const escrowAbi = new Interface([
  "function fund(bytes32,uint128,uint64)",
  "function fund(bytes32,uint128,uint64,bytes32)",
  "function claim(bytes32,uint64,bytes)",
  "function claim(bytes32,uint64,bytes32,bytes[],bytes)",
  "function fundMany((bytes32,uint128,uint64,bytes32)[])",
  "function refund(bytes32)",
  // V5: an asset in front of each deposit, a payout address on the claim, a
  // withdrawal for streams, and native QOR booked from a send in the same tx.
  "function fund(address,(bytes32,uint128,uint64,uint32,bytes32,bytes32))",
  "function fundMany(address,(bytes32,uint128,uint64,uint32,bytes32,bytes32)[])",
  "function fundSent((bytes32,uint128,uint64,uint32,bytes32,bytes32))",
  "function claim(bytes32,uint64,bytes32,bytes[],bytes,address)",
  "function withdraw(bytes32)",
  "function redirect(bytes32,address)",
]);
const selector = (abi, signature) => abi.getFunction(signature).selector;
const CLAIM_OR_FUND = [
  selector(escrowAbi, "fund(bytes32,uint128,uint64)"),
  selector(escrowAbi, "fund(bytes32,uint128,uint64,bytes32)"),
  selector(escrowAbi, "claim(bytes32,uint64,bytes)"),
  selector(escrowAbi, "claim(bytes32,uint64,bytes32,bytes[],bytes)"),
  selector(tokenAbi, "approve(address,uint256)"),
  selector(escrowAbi, "fund(address,(bytes32,uint128,uint64,uint32,bytes32,bytes32))"),
  selector(escrowAbi, "claim(bytes32,uint64,bytes32,bytes[],bytes,address)"),
  selector(escrowAbi, "fundMany(address,(bytes32,uint128,uint64,uint32,bytes32,bytes32)[])"),
];
const CLAIMS = [CLAIM_OR_FUND[2], CLAIM_OR_FUND[3], CLAIM_OR_FUND[6]];
// Creating the recipient's own Pocket may ride along with a V5 claim into it.
CLAIM_OR_FUND.push(factoryCalls.getFunction("create").selector);
export function decodeCrossVm(bytes) {
  const reader = new BinaryReader(bytes),
    msg = { funds: 0, async: false };
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const field = tag >>> 3;
    if (field === 1) msg.sender = reader.string();
    else if (field === 3) msg.targetVm = reader.string();
    else if (field === 4) msg.target = reader.string();
    else if (field === 5) msg.payload = reader.bytes();
    else if (field === 6) (msg.funds++, reader.skipType(tag & 7));
    else if (field === 7) msg.async = reader.bool();
    else reader.skipType(tag & 7);
  }
  return msg;
}
// The relay forwards cross-VM calls only to this app's escrow and token, and
// only the calls the app makes: one claim, refund or transfer, or a deposit
// with its approval for the escrow. Anything else is refused before Diana.
// What the relay forwards: one setup message, this app's cross-VM calls, or the fee swap.
export const SETUP_MESSAGES = [
  "/qorechain.pqc.v1.MsgRegisterPQCKeyV2",
  "/qorechain.pqc.v1.MsgOpenEVMWindow",
  "/cosmos.evm.erc20.v1.MsgConvertCoin",
  // Moving the key onto a recovery code. The chain checks that the sender
  // signed it, with both the old and the new key.
  "/qorechain.pqc.v1.MsgRotatePQCKey",
];
export function allowedTransaction(messages, contracts = {}) {
  return (
    (messages.length === 1 && SETUP_MESSAGES.includes(messages[0].typeUrl)) ||
    allowedCalls(messages, contracts) ||
    allowedSwap(messages, contracts) ||
    allowedAssistant(messages, contracts) ||
    allowedClaimWithSwap(messages, contracts) ||
    allowedClaimToStable(messages, contracts)
  );
}
// Collect as stable money (V5): this app's claim, then a swap of QOR (pool 2)
// or fETH (pool 3, after converting it to the bank coin) into fUSD, then the
// fUSD coin converted back to the account's own ERC-20, at most what the swap
// guarantees. One account, nothing else.
const STABLE = {
  qor: { pool: 2n, denomIn: "uqor" },
  feth: { pool: 3n, denomIn: "erc20:0x02292293c13880a26242690eb70a0e42B8E91c28", token: "0x02292293c13880a26242690eb70a0e42B8E91c28" },
};
export function decodeSwap(bytes) {
  const reader = new BinaryReader(bytes),
    msg = {};
  while (reader.pos < reader.len) {
    const tag = reader.uint32(),
      field = tag >>> 3;
    if (field === 1) msg.sender = reader.string();
    else if (field === 2) msg.pool = BigInt(reader.uint64().toString());
    else if (field === 3) {
      const coin = new BinaryReader(reader.bytes());
      while (coin.pos < coin.len) {
        const t = coin.uint32();
        if (t >>> 3 === 1) msg.denomIn = coin.string();
        else if (t >>> 3 === 2) msg.amountIn = coin.string();
        else coin.skipType(t & 7);
      }
    } else if (field === 4) msg.denomOut = reader.string();
    else if (field === 5) msg.minOut = reader.string();
    else reader.skipType(tag & 7);
  }
  return msg;
}
export function allowedClaimToStable(messages, contracts = {}) {
  if (!contracts.escrowAccount || messages.length < 3) return false;
  try {
    const swapAt = messages.findIndex((m) => m.typeUrl === "/qorechain.amm.v1.MsgSwapExactIn");
    if (swapAt < 1 || swapAt !== messages.length - 2) return false;
    const swap = decodeSwap(messages[swapAt].value);
    const route = Object.values(STABLE).find((r) => r.pool === swap.pool && r.denomIn === swap.denomIn);
    if (!route) return false;
    const before = messages.slice(0, swapAt);
    let head = before;
    if (route.token) {
      // fETH first becomes the bank coin, exactly the amount swapped.
      const convert = before.at(-1);
      if (convert?.typeUrl !== "/cosmos.evm.erc20.v1.MsgConvertERC20") return false;
      const c = Object.fromEntries(Object.entries(fieldsOf(convert.value)).map(([k, v]) => [k, Buffer.from(v).toString("utf8")]));
      if (getAddress(c[1]) !== getAddress(route.token) || c[2] !== swap.amountIn || c[3] !== swap.sender || c[4] !== swap.sender) return false;
      head = before.slice(0, -1);
    }
    if (!allowedCalls(head, contracts)) return false;
    const calls = head.filter((m) => m.typeUrl === CROSS_VM).map((m) => decodeCrossVm(m.value));
    const claim =
      calls.length === 1 &&
      getAddress(calls[0].target) === getAddress(contracts.escrow) &&
      CLAIMS.includes("0x" + Buffer.from(calls[0].payload).toString("hex").slice(0, 8));
    // The fUSD coin back to the ERC-20, into the account's own 0x address.
    const back = messages.at(-1);
    if (back.typeUrl !== "/cosmos.evm.erc20.v1.MsgConvertCoin") return false;
    const f = fieldsOf(back.value);
    const coin = new BinaryReader(f[1]);
    const out = {};
    while (coin.pos < coin.len) {
      const t = coin.uint32();
      if (t >>> 3 === 1) out.denom = coin.string();
      else if (t >>> 3 === 2) out.amount = coin.string();
      else coin.skipType(t & 7);
    }
    const receiver = Buffer.from(f[2]).toString("utf8"),
      sender = Buffer.from(f[3]).toString("utf8");
    return (
      claim &&
      swap.sender === calls[0].sender &&
      swap.denomOut === "erc20:" + contracts.token &&
      /^[1-9][0-9]*$/.test(swap.minOut || "") &&
      out.denom === swap.denomOut &&
      BigInt(out.amount) <= BigInt(swap.minOut) &&
      sender === swap.sender &&
      getAddress(receiver) === getAddress(evmAddress(sender))
    );
  } catch {
    return false;
  }
}
// A claim that keeps a little of the payment as QOR for fees: this app's claim
// (with its optional encryption-key registration), then exactly the fee swap,
// all from the same account.
export function allowedClaimWithSwap(messages, contracts = {}) {
  if (messages.length < 3) return false;
  const head = messages.slice(0, -2),
    swap = messages.slice(-2);
  if (!allowedCalls(head, contracts) || !allowedSwap(swap, contracts)) return false;
  try {
    const calls = head.filter((m) => m.typeUrl === CROSS_VM).map((m) => decodeCrossVm(m.value));
    const claim = calls.length === 1 && getAddress(calls[0].target) === getAddress(contracts.escrow) && CLAIMS.includes("0x" + Buffer.from(calls[0].payload).toString("hex").slice(0, 8));
    const sender = Buffer.from(fieldsOf(swap[0].value)[4]).toString("utf8");
    return claim && sender === calls[0].sender;
  } catch {
    return false;
  }
}
// An organiser linking an assistant key: the spending rule, the key, and
// optionally the escrow approval the key will fund from, in one owner-signed
// transaction. Or revoking a key on its own.
const RULES = "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules";
const REGISTER = "/qorechain.abstractaccount.v1.MsgRegisterAuthenticator";
const REVOKE = "/qorechain.abstractaccount.v1.MsgRevokeAuthenticator";
export function allowedAssistant(messages, contracts = {}) {
  if (messages.length === 1 && messages[0].typeUrl === REVOKE) return true;
  if (messages[0]?.typeUrl !== RULES || messages[1]?.typeUrl !== REGISTER) return false;
  const rest = messages.slice(2);
  if (rest.length === 0) return true;
  if (rest.length !== 1 || rest[0].typeUrl !== CROSS_VM || !contracts.escrow || !contracts.token) return false;
  // The one extra message may only approve the escrow, from the same account.
  try {
    const msg = decodeCrossVm(rest[0].value);
    const call = tokenAbi.parseTransaction({ data: "0x" + Buffer.from(msg.payload).toString("hex") });
    const rules = fieldsOf(messages[0].value);
    return (
      getAddress(msg.target) === getAddress(contracts.token) &&
      msg.targetVm === "evm" &&
      !msg.funds &&
      !msg.async &&
      call?.name === "approve" &&
      getAddress(call.args[0]) === getAddress(contracts.escrow) &&
      Buffer.from(rules[1]).toString("utf8") === msg.sender
    );
  } catch {
    return false;
  }
}
const KEM = "/qorechain.pqc.v1.MsgRegisterKEMKey";
// MsgRegisterKEMKey: sender, algorithm_id (2 is ML-KEM-1024), public_key.
export function decodeKem(bytes) {
  const reader = new BinaryReader(bytes),
    msg = {};
  while (reader.pos < reader.len) {
    const tag = reader.uint32(),
      field = tag >>> 3;
    if (field === 1) msg.sender = reader.string();
    else if (field === 2) msg.algorithm = reader.uint32();
    else if (field === 3) msg.key = reader.bytes();
    else reader.skipType(tag & 7);
  }
  return msg;
}
export function allowedCalls(messages, contracts = {}) {
  // A wallet may register its ML-KEM-1024 encryption key in the same
  // transaction as its claim or deposit, for sealed notes. Nothing else rides along.
  if (messages[0]?.typeUrl === KEM) {
    let kem;
    try {
      kem = decodeKem(messages[0].value);
    } catch {
      return false;
    }
    if (kem.algorithm !== 2 || kem.key?.length !== 1568) return false;
    const rest = messages.slice(1);
    if (!allowedCalls(rest, contracts)) return false;
    const first = decodeCrossVm(rest[0].value);
    const parsed = rest.map((m) => {
      const d = decodeCrossVm(m.value);
      return "0x" + Buffer.from(d.payload).toString("hex").slice(0, 8);
    });
    const claimOrFund = parsed.every((sel) => CLAIM_OR_FUND.includes(sel));
    return first.sender === kem.sender && claimOrFund;
  }
  const { escrow, token } = contracts;
  if (!escrow || !token || messages.length < 1 || messages.length > 2)
    return false;
  if (messages[0].typeUrl === BANK_SEND) return allowedNativeFunding(messages, contracts);
  const tokens = [token, ...(contracts.assets || [])].map((a) => getAddress(a));
  const calls = [];
  for (const any of messages) {
    if (any.typeUrl !== CROSS_VM) return false;
    let msg, target, call;
    try {
      msg = decodeCrossVm(any.value);
      target = getAddress(msg.target);
      // V5 adds the Pocket factory, and the sender's own Pocket (nobody else's).
      const v5 = !!contracts.escrowAccount;
      const abi =
        target === getAddress(escrow)
          ? escrowAbi
          : tokens.includes(target)
            ? tokenAbi
            : v5 && target === getAddress(POCKET_FACTORY)
              ? factoryCalls
              : v5 && target === pocketFor(evmAddress(msg.sender))
                ? pocketCalls
                : null;
      call = abi?.parseTransaction({ data: "0x" + Buffer.from(msg.payload).toString("hex") });
    } catch {
      return false;
    }
    if (!call || msg.targetVm !== "evm" || msg.funds || msg.async) return false;
    if (call.name === "approve" && getAddress(call.args[0]) !== getAddress(escrow))
      return false;
    calls.push({ sender: msg.sender, name: call.name });
  }
  if (calls.some((c) => c.sender !== calls[0].sender)) return false;
  const names = calls.map((c) => c.name).join(",");
  // fundMany (V4 bulk payouts) only moves the sender's own money into the escrow.
  if (calls.some((c) => c.name === "create" || c.name === "send") && !contracts.escrowAccount) return false;
  return ["claim", "refund", "transfer", "fund", "approve,fund", "fundMany", "approve,fundMany", "withdraw", "redirect", "create,claim", "send"].includes(names);
}

// V5 native QOR: a bank send of uqor from the account to the escrow, then a
// cross-VM fundSent for exactly that amount (1 uqor is 10^12 of the EVM's
// 18-decimal QOR), by the same account, in one atomic transaction.
const BANK_SEND = "/cosmos.bank.v1beta1.MsgSend";
export function decodeBankSend(bytes) {
  const reader = new BinaryReader(bytes),
    msg = { coins: [] };
  while (reader.pos < reader.len) {
    const tag = reader.uint32(),
      field = tag >>> 3;
    if (field === 1) msg.from = reader.string();
    else if (field === 2) msg.to = reader.string();
    else if (field === 3) {
      const coin = new BinaryReader(reader.bytes()),
        c = {};
      while (coin.pos < coin.len) {
        const t = coin.uint32();
        if (t >>> 3 === 1) c.denom = coin.string();
        else if (t >>> 3 === 2) c.amount = coin.string();
        else coin.skipType(t & 7);
      }
      msg.coins.push(c);
    } else reader.skipType(tag & 7);
  }
  return msg;
}
function allowedNativeFunding(messages, contracts) {
  if (messages.length !== 2 || messages[1].typeUrl !== CROSS_VM || !contracts.escrowAccount) return false;
  try {
    const send = decodeBankSend(messages[0].value);
    const call = decodeCrossVm(messages[1].value);
    const parsed = escrowAbi.parseTransaction({ data: "0x" + Buffer.from(call.payload).toString("hex") });
    return (
      send.to === contracts.escrowAccount &&
      send.coins.length === 1 &&
      send.coins[0].denom === "uqor" &&
      /^[1-9][0-9]{0,15}$/.test(send.coins[0].amount) &&
      call.sender === send.from &&
      call.targetVm === "evm" &&
      !call.funds &&
      !call.async &&
      getAddress(call.target) === getAddress(contracts.escrow) &&
      parsed?.name === "fundSent" &&
      BigInt(parsed.args[0][1]) === BigInt(send.coins[0].amount) * 1000000000000n
    );
  } catch {
    return false;
  }
}

// The fee swap: exactly one ERC-20-to-coin conversion of this app's token,
// followed by a swap of the same amount into QOR in pool 2, by one account,
// for at most 0.1 fUSD. Nothing else of the AMM or the erc20 module passes.
const POOL = 2n;
export const MAX_SWAP = 100000;
export function allowedSwap(messages, { token } = {}) {
  if (!token || messages.length !== 2) return false;
  const [convert, swap] = messages;
  if (
    convert.typeUrl !== "/cosmos.evm.erc20.v1.MsgConvertERC20" ||
    swap.typeUrl !== "/qorechain.amm.v1.MsgSwapExactIn"
  )
    return false;
  try {
    const text = (m) =>
      Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString("utf8") : v]));
    const c = text(fieldsOf(convert.value)),
      raw = fieldsOf(swap.value),
      w = text(raw);
    const coin = text(fieldsOf(raw[3]));
    const amount = c[2];
    return (
      getAddress(c[1]) === getAddress(token) &&
      /^[1-9][0-9]*$/.test(amount) &&
      Number(amount) <= MAX_SWAP &&
      c[3] === c[4] &&
      w[1] === c[3] &&
      BigInt(w[2]) === POOL &&
      coin[1] === "erc20:" + getAddress(token) &&
      coin[2] === amount &&
      w[4] === "uqor" &&
      /^[1-9][0-9]*$/.test(w[5])
    );
  } catch {
    return false;
  }
}
// Reads a flat message: length-delimited fields as text, varints as strings.
// The swap's token_in (field 3) is a nested Coin, read again with this.
function fieldsOf(bytes) {
  const reader = new BinaryReader(bytes),
    out = {};
  while (reader.pos < reader.len) {
    const tag = reader.uint32(),
      field = tag >>> 3,
      wire = tag & 7;
    if (wire === 2) out[field] = reader.bytes();
    else if (wire === 0) out[field] = reader.uint64().toString();
    else reader.skipType(wire);
  }
  for (const k of Object.keys(out))
    if (out[k] instanceof Uint8Array) out[k] = Buffer.from(out[k]);
  return out;
}
