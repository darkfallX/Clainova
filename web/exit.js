// The exit page: Clainova keeps working if Clainova disappears.
//
// A static page, hosted apart from Clainova (GitHub Pages), that talks to
// QoreChain's Diana testnet and nothing else. It opens a wallet from its
// encrypted backup file (and its QRC1 recovery code, if it has one), shows
// what the wallet holds and every payment it funded, sends fUSD, and takes
// back expired payments. It signs with the same hybrid ML-DSA-87 code as the
// app, but broadcasts straight to Diana's REST instead of Clainova's relay.
// Fees come from the wallet's own test QOR.
import { HDNodeWallet, Wallet, Contract, Interface, JsonRpcProvider, AbiCoder, keccak256, getAddress, isAddress, formatUnits, parseUnits } from "ethers";
import { callEvm, qorAddress, useRecoveryKey, recoveryKey } from "./native.js";
import { escrowV5, FUSD, symbolOf, fromChain } from "./escrow5.js";
import { normalizeRecoveryCode } from "../node_modules/@qorechain/wallet-adapter/src/recovery.js";

const REST = "https://api-testnet.qore.host";
const RPC = "https://evm-testnet.qore.host";
const ESCROW = "0x75f547c3997A4E0Ae4c84BcaC8bC31eA50E72CAc";
const CROSS_VM = "/qorechain.crossvm.v1.MsgCrossVMCall";
const PATHS = {
  account: "/cosmos/auth/v1beta1/account_info/",
  key: "/qorechain/pqc/v1/account/",
  receipt: "/cosmos/tx/v1beta1/txs/",
  window: "/qorechain/pqc/v1/evm_window/",
  kem: "/qorechain/pqc/v1/kem/",
  bank: "/cosmos/bank/v1beta1/balances/",
};
const provider = new JsonRpcProvider(RPC, 9800, { staticNetwork: true });
const erc20 = new Interface(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"]);
const reads = new Contract(ESCROW, ["function payments(bytes32) view returns (address sender,uint64 expiry,uint8 state,uint128 amount,uint128 paid,address recipient,uint64 vestStart,uint32 vestSeconds,address payTo,address asset,bytes32 secretCommit,bytes32 phoneCommit)"], provider);
const STATES = ["none", "Open", "Collected", "Refunded"];

// Stands in for Clainova's /api/native relay: the same reads and the same
// broadcast, sent to Diana directly.
export async function dianaApi(path, body) {
  const m = /^\/api\/native\/(\w+)(?:\/(.+))?$/.exec(path);
  if (!m) throw Error("This step needs Clainova's server, which the exit page does not use.");
  if (m[1] === "broadcast") {
    const r = await fetch(REST + "/cosmos/tx/v1beta1/txs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tx_bytes: body.raw, mode: "BROADCAST_MODE_SYNC" }),
    });
    return r.json();
  }
  if (!PATHS[m[1]]) throw Error("This step needs Clainova's server, which the exit page does not use.");
  const r = await fetch(REST + PATHS[m[1]] + m[2]);
  if (r.status === 404 && m[1] === "receipt") return { pending: true };
  if (!r.ok) throw Error(m[1] === "account" ? "This account has no test QOR on Diana, so it cannot pay fees." : "Diana could not answer. Retry in a moment.");
  return r.json();
}

// Every payment this account funded on the V5 escrow, found from its own
// native transactions on Diana.
const coder = AbiCoder.defaultAbiCoder();
export const paymentId = (sender, salt) => keccak256(coder.encode(["address", "bytes32"], [sender, salt]));
export function fundedSalts(tx) {
  const salts = [];
  for (const m of tx.tx?.body?.messages || []) {
    if (m["@type"] !== CROSS_VM || getAddress(m.target_contract) !== ESCROW) continue;
    let call;
    try {
      call = escrowV5.parseTransaction({ data: "0x" + Array.from(atob(m.payload), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("") });
    } catch {
      continue;
    }
    if (call.name === "fund") salts.push(call.args[1][0]);
    else if (call.name === "fundMany") for (const d of call.args[1]) salts.push(d[0]);
    else if (call.name === "fundSent") salts.push(call.args[0][0]);
  }
  return salts;
}
async function fundedBy(address) {
  const q = encodeURIComponent("message.sender='" + qorAddress(address) + "'");
  const r = await fetch(REST + "/cosmos/tx/v1beta1/txs?query=" + q + "&order_by=ORDER_BY_DESC&pagination.limit=100");
  if (!r.ok) throw Error("Diana's transaction search did not answer.");
  const { tx_responses = [] } = await r.json();
  const ids = [...new Set(tx_responses.filter((t) => Number(t.code) === 0).flatMap((t) => fundedSalts(t)).map((s) => paymentId(address, s)))];
  const rows = [];
  for (const id of ids) {
    const p = await reads.payments(id);
    if (getAddress(p.sender) !== getAddress(address)) continue;
    rows.push({ id, state: STATES[Number(p.state)] || "?", expiry: Number(p.expiry), amount: formatUnits(fromChain(p.asset, p.amount), 6).replace(/\.0$/, ""), symbol: symbolOf(p.asset), refundable: Number(p.state) === 1 && Number(p.expiry) <= Date.now() / 1000 });
  }
  return rows;
}

// ---- the page
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const say = (text, bad) => {
  $("#status").textContent = text;
  $("#status").className = bad ? "status bad" : "status";
};
let wallet = null;

async function open(e) {
  e.preventDefault();
  const file = $("#backup").files[0];
  const password = $("#password").value;
  const code = $("#code").value.trim();
  if (!file) return say("Choose the backup file you saved from Clainova.", true);
  say("Opening the backup in this browser. This takes a few seconds…");
  try {
    const opened = await Wallet.fromEncryptedJson(await file.text(), password);
    if (!opened.mnemonic) throw Error("This file is not a Clainova wallet backup.");
    wallet = HDNodeWallet.fromPhrase(opened.mnemonic.phrase, "", opened.path).connect(provider);
    useRecoveryKey(wallet.address, null);
    if (code) {
      const key = await recoveryKey(normalizeRecoveryCode(code), qorAddress(wallet.address));
      const onChain = await dianaApi("/api/native/key/" + qorAddress(wallet.address));
      const b64 = btoa(String.fromCharCode(...key.publicKey));
      if (onChain.account?.public_key !== b64) throw Error("That recovery code does not give the key QoreChain holds for this wallet.");
      useRecoveryKey(wallet.address, key);
    }
    $("#openForm").hidden = true;
    await show();
  } catch (err) {
    say(/password|invalid/i.test(err.message) ? "That password does not open this backup." : err.message, true);
  }
}

async function show() {
  say("Reading Diana…");
  const [qor, fusd, rows] = await Promise.all([
    provider.getBalance(wallet.address),
    provider.call({ to: FUSD, data: erc20.encodeFunctionData("balanceOf", [wallet.address]) }).then((x) => BigInt(x)),
    fundedBy(wallet.address).catch(() => null),
  ]);
  $("#wallet").hidden = false;
  $("#addr").textContent = wallet.address;
  $("#qorAddr").textContent = qorAddress(wallet.address);
  $("#balances").innerHTML =
    "<div><strong>" + esc(formatUnits(fusd, 6)) + "</strong> test fUSD</div><div><strong>" + esc(Number(formatUnits(qor, 18)).toFixed(4)) + "</strong> test QOR for fees</div>";
  $("#payments").innerHTML =
    rows === null
      ? '<p class="bad">Diana’s transaction search did not answer. Reload to try again.</p>'
      : rows.length
        ? rows
            .map(
              (p) =>
                '<li><span>' + esc(p.amount + " test " + p.symbol) + " · " + esc(p.refundable ? "Expired, not collected" : p.state) +
                (p.state === "Open" && !p.refundable ? " until " + esc(new Date(p.expiry * 1000).toLocaleString()) : "") + "</span>" +
                (p.refundable ? '<button data-refund="' + esc(p.id) + '">Take it back</button>' : "") + "</li>",
            )
            .join("")
        : "<p>This wallet has funded no payment on the escrow.</p>";
  for (const b of document.querySelectorAll("[data-refund]")) b.onclick = () => refund(b.dataset.refund);
  say(qor === 0n ? "This wallet holds no test QOR, so it can read but not send. Anyone can send it a little test QOR." : "Everything above was read from Diana just now.");
}

async function run(what, calls, kind) {
  for (const b of document.querySelectorAll("button")) b.disabled = true;
  try {
    const r = await callEvm(wallet, dianaApi, (t) => say(t), calls, kind);
    say(what + " confirmed on Diana: " + r.hash);
    await new Promise((res) => setTimeout(res, 1500));
    const done = $("#status").textContent;
    await show();
    say(done);
  } catch (err) {
    say(err.message, true);
  } finally {
    for (const b of document.querySelectorAll("button")) b.disabled = false;
  }
}
function refund(id) {
  return run("Refund", [{ to: ESCROW, data: escrowV5.encodeFunctionData("refund", [id]) }], "refund");
}
function send(e) {
  e.preventDefault();
  const to = $("#to").value.trim();
  const amount = $("#amount").value.trim();
  if (!isAddress(to)) return say("Enter a 0x address to send to.", true);
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) return say("Enter an amount such as 1 or 0.5.", true);
  return run("Transfer", [{ to: FUSD, data: erc20.encodeFunctionData("transfer", [getAddress(to), parseUnits(amount, 6)]) }], "transfer");
}

if (typeof document !== "undefined") {
  $("#openForm").onsubmit = open;
  $("#sendForm").onsubmit = send;
}
