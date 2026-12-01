import { getAddress, getBytes, encodeBase64 } from "ethers";
import {
  addressFromBytes,
  parseAddress,
  buildRegisterPqKeyMessage,
  classicalKeyFromPrivate,
  deriveCanonicalPqKey,
  messagePqSignBytes,
  signHybrid,
} from "@qorechain/qoresign";
import { TxBody, AuthInfo } from "cosmjs-types/cosmos/tx/v1beta1/tx.js";
import { BinaryWriter } from "cosmjs-types/binary.js";
import { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin.js";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys.js";
// Deep import on purpose. The package root (wallet-adapter 0.6.0) also loads its
// Phantom and authenticator helpers, whose Node fallbacks `import('crypto')`:
// esbuild then fails for the browser, and with crypto marked external the bundle
// grows from 549 KB to 1.95 MB. Its exports map has no subpath, hence the path.
import { openEvmWindowMsg } from "../node_modules/@qorechain/wallet-adapter/src/evm-window.js";
// QoreChain's QRC1 recovery codes, from the same package and for the same reason.
import { pqcKeyFromRecoveryCode } from "../node_modules/@qorechain/wallet-adapter/src/recovery.js";
import { mldsa87 } from "@qorechain/pqc";
export const chainId = "qorechain-diana";
// Diana's minimum gas price is 0.1 uqor. Paying 0.125 leaves headroom, and the
// limits sit above measured use (registration 300k, window 190k, conversion
// 450k, sponsor transfer 203k gas, key rotation 458k).
export const nativeGas = {
  setup: 400000n,
  conversion: 600000n,
  send: 300000n,
  rotate: 600000n,
};
export const nativeFee = (gas) => String(gas / 8n);
export const qorAddress = (address) =>
  addressFromBytes(getBytes(address)).bech32;
// The EVM address of a qor1 account: the same 20 bytes.
export const evmAddress = (account) => getAddress(parseAddress(account).hex);
// A wallet whose ML-DSA-87 key was moved onto a recovery code signs with that
// key from then on (useRecoveryKey); every other wallet with the key its phrase gives.
const recoveryKeys = new Map();
export function useRecoveryKey(address, pqKey) {
  if (pqKey) recoveryKeys.set(getAddress(address), pqKey);
  else recoveryKeys.delete(getAddress(address));
}
export function nativeKeys(wallet) {
  const account = qorAddress(wallet.address),
    classicalKey = classicalKeyFromPrivate(
      getBytes(wallet.privateKey),
      "eth_secp256k1",
    );
  const pqKey =
    recoveryKeys.get(getAddress(wallet.address)) ||
    deriveCanonicalPqKey({
      address: account,
      mnemonic: wallet.mnemonic.phrase,
    });
  return { account, classicalKey, pqKey };
}
// The ML-DSA-87 key a QRC1 recovery code gives this account, in the shape signHybrid takes.
export async function recoveryKey(code, account) {
  const { publicKey, secretKey } = await pqcKeyFromRecoveryCode(code, account);
  return { algorithmId: 1, publicKey, secretKey };
}
// MsgRotatePQCKey: sender, old_public_key, new_public_key, old_signature,
// new_signature. Both keys sign the same sentence, so the chain knows the old
// key agreed and the new key is held.
export function rotationSentence(account, oldKey, newKey) {
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return ["qorechain-pqc-rotate-v1", chainId, 1, account, hex(oldKey), hex(newKey)].join("|");
}
export function rotationMsg(account, oldPq, newPq) {
  const bytes = new TextEncoder().encode(rotationSentence(account, oldPq.publicKey, newPq.publicKey));
  const value = BinaryWriter.create()
    .uint32(10)
    .string(account)
    .uint32(18)
    .bytes(oldPq.publicKey)
    .uint32(26)
    .bytes(newPq.publicKey)
    .uint32(34)
    .bytes(mldsa87.sign(oldPq.secretKey, bytes))
    .uint32(42)
    .bytes(mldsa87.sign(newPq.secretKey, bytes))
    .finish();
  return { typeUrl: "/qorechain.pqc.v1.MsgRotatePQCKey", value };
}
export function convertFusd(account, recipient, token, amount) {
  const coin = Coin.encode({
    denom: "erc20:" + token,
    amount: String(amount),
  }).finish();
  const value = BinaryWriter.create()
    .uint32(10)
    .bytes(coin)
    .uint32(18)
    .string(recipient)
    .uint32(26)
    .string(account)
    .finish();
  return { typeUrl: "/cosmos.evm.erc20.v1.MsgConvertCoin", value };
}
export function signedNative(keys, info, targets, conversion, mode) {
  const { account, classicalKey, pqKey } = keys;
  const gasLimit =
    {
      "/cosmos.evm.erc20.v1.MsgConvertCoin": nativeGas.conversion,
      "/cosmos.bank.v1beta1.MsgSend": nativeGas.send,
      "/qorechain.pqc.v1.MsgRotatePQCKey": nativeGas.rotate,
    }[conversion?.typeUrl] || nativeGas.setup;
  const msg =
    conversion ||
    (targets
      ? openEvmWindowMsg({
          sender: account,
          blocks: 120,
          maxTxs: targets.length,
          maxValue: "250000",
          allowedTargets: targets,
        })
      : buildRegisterPqKeyMessage({
          chainId,
          account,
          pqKey,
          classicalPublicKey: classicalKey.publicKey,
        }));
  const bodyBytes = TxBody.encode(
    TxBody.fromPartial({ messages: [msg] }),
  ).finish();
  const key = {
    typeUrl: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey",
    value: PubKey.encode({ key: classicalKey.publicKey }).finish(),
  };
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [
        {
          publicKey: key,
          sequence: BigInt(info.sequence),
          modeInfo: { single: { mode: 1 } },
        },
      ],
      fee: {
        amount: [{ denom: "uqor", amount: nativeFee(gasLimit) }],
        gasLimit,
      },
    }),
  ).finish();
  return signHybrid({
    chainId,
    accountNumber: BigInt(info.account_number),
    bodyBytes,
    authInfoBytes,
    classicalKey,
    pqKey,
    mode: mode || (targets || conversion ? "hybrid" : "classicalOnly"),
    signBytesVersion: "v2",
  });
}
// Gas for each kind of cross-VM transaction, above the use measured on Diana
// (claim 924k with the ML-DSA-87 check, approve and fund 540k, transfer 299k).
// The fee is an eighth of the limit in uqor, so a claim costs 0.1375 test QOR.
export const crossVmGas = {
  // Converting 0.01 fUSD to a bank coin and swapping it used 528k.
  swap: 650000n,
  claim: 1100000n,
  // ClainovaClaimsV4 checks two ML-DSA-87 signatures: 1,245,922 measured on Diana
  // (FFBF8FE5…01AB), and about 75k more with the encryption-key registration.
  claimV4: 1350000n,
  // ClainovaClaimsV5 on Diana checks three: two verifier keys and the recipient's.
  claimV5: 2000000n,
  // A V5 stream withdrawal: 517,844 measured on Diana for native QOR.
  withdraw: 800000n,
  fund: 750000n,
  refund: 500000n,
  transfer: 400000n,
};
// /qorechain.crossvm.v1.MsgCrossVMCall: sender, source_vm, target_vm,
// target_contract, payload. The chain ignores source_vm but refuses it when it
// equals the target, so it names the native side.
export function crossVmMsg(sender, target, payload) {
  const value = BinaryWriter.create()
    .uint32(10)
    .string(sender)
    .uint32(18)
    .string("cosmwasm")
    .uint32(26)
    .string("evm")
    .uint32(34)
    .string(target)
    .uint32(42)
    .bytes(getBytes(payload))
    .finish();
  return { typeUrl: "/qorechain.crossvm.v1.MsgCrossVMCall", value };
}
// QoreChain's native fUSD/QOR pool. A swap names both of its denominations.
export const FEE_POOL = 2n;
// /cosmos.evm.erc20.v1.MsgConvertERC20: contract, amount, receiver, sender.
// Moves ERC-20 fUSD back to the bank coin, which the pool trades.
export function convertErc20Msg(account, token, amount) {
  const value = BinaryWriter.create()
    .uint32(10)
    .string(token)
    .uint32(18)
    .string(String(amount))
    .uint32(26)
    .string(account)
    .uint32(34)
    .string(account)
    .finish();
  return { typeUrl: "/cosmos.evm.erc20.v1.MsgConvertERC20", value };
}
// /qorechain.amm.v1.MsgSwapExactIn: sender, pool_id, token_in, denom_out,
// min_out. min_out is always set, so a moved price refuses the swap.
export function swapMsg(account, token, amount, minOut) {
  const coin = Coin.encode({ denom: "erc20:" + token, amount: String(amount) }).finish();
  const value = BinaryWriter.create()
    .uint32(10)
    .string(account)
    .uint32(16)
    .uint64(FEE_POOL)
    .uint32(26)
    .bytes(coin)
    .uint32(34)
    .string("uqor")
    .uint32(42)
    .string(String(minOut))
    .finish();
  return { typeUrl: "/qorechain.amm.v1.MsgSwapExactIn", value };
}
// Any MsgSwapExactIn: pool, what goes in, what comes out, and a floor.
export function swapExactInMsg(account, pool, denomIn, amount, denomOut, minOut) {
  const coin = Coin.encode({ denom: denomIn, amount: String(amount) }).finish();
  const value = BinaryWriter.create()
    .uint32(10)
    .string(account)
    .uint32(16)
    .uint64(pool)
    .uint32(26)
    .bytes(coin)
    .uint32(34)
    .string(denomOut)
    .uint32(42)
    .string(String(minOut))
    .finish();
  return { typeUrl: "/qorechain.amm.v1.MsgSwapExactIn", value };
}
// Collect as stable money: a QOR payment swaps in the fUSD/QOR pool (2), an
// fETH payment converts to the bank coin and swaps in the fETH/fUSD pool (3).
// Either way the fUSD coin is converted back to the ERC-20 the wallet shows.
// fBTC's only fUSD pool is too shallow to use, so it stays fBTC.
export const STABLE_ROUTES = {
  qor: { pool: 2n, denomIn: "uqor" },
  feth: { pool: 3n, denomIn: "erc20:0x02292293c13880a26242690eb70a0e42B8E91c28", token: "0x02292293c13880a26242690eb70a0e42B8E91c28" },
};
export async function stableMessages(account, evm, api, route, amountIn, fusd) {
  const r = STABLE_ROUTES[route];
  if (!r || amountIn <= 0n) return [];
  const quote = await api("/api/native/stable/" + route + "-" + amountIn).catch(() => ({}));
  const expected = BigInt(quote.amount_out || 0);
  if (expected <= 0n) return [];
  // Accept at most 3% below the quote; the chain refuses the whole transaction otherwise.
  const minOut = (expected * 97n) / 100n;
  return [
    ...(r.token ? [convertErc20Msg(account, r.token, amountIn)] : []),
    swapExactInMsg(account, r.pool, r.denomIn, amountIn, "erc20:" + fusd, minOut),
    convertFusd(account, evm, fusd, minOut),
  ];
}
// memo: optional text inside the signed body, e.g. a bulk payout's list fingerprint.
export function signedCalls(keys, info, messages, gasLimit, memo = "") {
  const { classicalKey, pqKey } = keys;
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages, memo })).finish();
  const authInfoBytes = AuthInfo.encode(
    AuthInfo.fromPartial({
      signerInfos: [
        {
          publicKey: {
            typeUrl: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey",
            value: PubKey.encode({ key: classicalKey.publicKey }).finish(),
          },
          sequence: BigInt(info.sequence),
          modeInfo: { single: { mode: 1 } },
        },
      ],
      fee: { amount: [{ denom: "uqor", amount: nativeFee(gasLimit) }], gasLimit },
    }),
  ).finish();
  return signHybrid({
    chainId,
    accountNumber: BigInt(info.account_number),
    bodyBytes,
    authInfoBytes,
    classicalKey,
    pqKey,
    mode: "hybrid",
    signBytesVersion: "v2",
  });
}
// A retry after a failed EVM call can use the window that is already open.
// Only an untouched window with exactly these targets qualifies.
function reusable(state, targets) {
  const allowed = (state?.allowed_targets || []).map((x) => x.toLowerCase());
  return (
    state?.live === true &&
    Number(state.used_txs) === 0 &&
    Number(state.max_txs) === targets.length &&
    Number(state.remaining_blocks) >= 60 &&
    allowed.length === targets.length &&
    targets.every((t) => allowed.includes(t.toLowerCase()))
  );
}
// Sends one hybrid-signed native transaction and waits for it. Every
// transaction here carries an ML-DSA-87 signature except key registration,
// which proves possession of that key inside the message instead.
async function submit(keys, api, build, what) {
  const { info } = await api("/api/native/account/" + keys.account);
  if (!info) throw Error("Fund the account with test QOR and retry.");
  const tx = build(info);
  const response = await api("/api/native/broadcast", {
    raw: encodeBase64(tx.txBytes),
  });
  if (Number(response.tx_response?.code) !== 0)
    throw Error(
      "Diana refused the " + what + ". " +
        (response.tx_response?.raw_log || "Check the test QOR balance."),
    );
  const hash = response.tx_response.txhash;
  for (let i = 0; i < 30; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // A failed check (Diana's REST briefly unavailable) is the same as "not yet".
    const result = await api("/api/native/receipt/" + hash).catch(() => ({}));
    if (result.tx_response) {
      if (Number(result.tx_response.code) !== 0)
        throw Error(
          "The " + what + " failed. " + result.tx_response.raw_log,
        );
      return result.tx_response;
    }
  }
  throw Error(
    "Confirmation is pending for " + hash + ". Check the explorer, then retry.",
  );
}
// Registers the wallet's post-quantum key if needed, then converts any faucet
// fUSD shortfall from the bank coin into the ERC-20 the escrow uses.
async function setup(wallet, api, progress, conversion) {
  const keys = nativeKeys(wallet);
  const key = await api("/api/native/key/" + keys.account);
  if (!key.found) {
    progress("Registering your post-quantum key…");
    await submit(keys, api, (info) => signedNative(keys, info, null), "key registration");
  } else if (
    !key.account?.possession_proven ||
    key.account.public_key !== encodeBase64(keys.pqKey.publicKey)
  )
    throw Error(
      "The registered key does not match this wallet or lacks proof of possession.",
    );
  if (conversion) {
    progress("Converting faucet fUSD for this payment…");
    await submit(keys, api, (info) => signedNative(keys, info, null, conversion), "conversion");
  }
  return keys;
}
// For QoreX accounts, which sign their own EVM transactions inside a window.
export async function openWindow(wallet, targets, api, progress, conversion) {
  const keys = await setup(wallet, api, progress, conversion);
  if (reusable(await api("/api/native/window/" + keys.account), targets))
    return "reused";
  progress("Opening a 120-block spending window…");
  return (
    await submit(keys, api, (info) => signedNative(keys, info, targets), "window")
  ).txhash;
}
export async function prepareKey(wallet, api, progress) {
  await setup(wallet, api, progress);
}
// Any of the setup messages the relay accepts (linking or revoking an assistant
// key), in one hybrid transaction from the wallet's own account.
export async function sendMessages(wallet, api, progress, messages, gasLimit, what) {
  const keys = await setup(wallet, api, progress);
  const response = await submit(keys, api, (info) => signedCalls(keys, info, messages, gasLimit), what);
  return { hash: response.txhash };
}
// Moves the account's ML-DSA-87 key onto the key a recovery code gives, in one
// hybrid transaction signed with the current key. Afterwards only the new key
// signs for this account.
export async function rotateToRecovery(wallet, api, progress, code) {
  const keys = await setup(wallet, api, progress);
  const next = await recoveryKey(code, keys.account);
  progress("Moving your post-quantum key onto your recovery code…");
  const response = await submit(
    keys,
    api,
    (info) => signedNative(keys, info, null, rotationMsg(keys.account, keys.pqKey, next)),
    "key rotation",
  );
  useRecoveryKey(wallet.address, next);
  return { hash: response.txhash, pqKey: next };
}
// Calls the escrow or the token from the wallet's own native account. Each call
// is a MsgCrossVMCall inside one hybrid-signed transaction, so the chain checks
// the wallet's ML-DSA-87 signature and the EVM sees the wallet as msg.sender.
// No EVM window is opened and no ECDSA-only EVM transaction is sent. Several
// calls in one transaction succeed or fail together.
export async function callEvm(wallet, api, progress, calls, kind, conversion, before = [], after = [], extraGas = 0n, memo = "") {
  const keys = await setup(wallet, api, progress, conversion);
  const response = await submit(
    keys,
    api,
    (info) =>
      signedCalls(
        keys,
        info,
        [
          ...before,
          ...calls.map(({ to, data }) => crossVmMsg(keys.account, to, data)),
          ...after,
        ],
        // Registering the encryption key in the same transaction used about 75k.
        // kind names a fixed limit, or is a computed one (a bulk payout grows per payment).
        (typeof kind === "bigint" ? kind : crossVmGas[kind]) + (before.length ? 150000n : 0n) + extraGas,
        memo,
      ),
    "post-quantum transaction",
  );
  const done = (response.events || []).filter(
    (e) =>
      e.type === "crossvm_response" &&
      e.attributes?.some((a) => a.key === "status" && a.value === "executed"),
  ).length;
  if (done !== calls.length)
    throw Error("Diana did not run every call in " + response.txhash + ".");
  return { hash: response.txhash, native: true };
}

// The fee swap as messages to append to another transaction (a claim): convert
// 0.01 fUSD back to the bank coin and swap it for QOR in pool 2, with the same
// 3% limit. Returns [] when the pool has no quote, so the caller goes without.
export async function feeSwapMessages(account, api, token, amount = 10000n) {
  const quote = await api("/api/native/quote/" + amount).catch(() => ({}));
  const expected = BigInt(quote.amount_out || 0);
  if (expected <= 0n) return [];
  return [convertErc20Msg(account, token, amount), swapMsg(account, token, amount, (expected * 97n) / 100n)];
}
// Swaps a little of the received fUSD for QOR in QoreChain's own pool, so the
// wallet pays its own fees afterwards instead of relying on the sponsor. The
// conversion and the swap are one hybrid-signed transaction: both or neither.
export async function swapForFees(wallet, api, progress, token, amount) {
  const keys = await setup(wallet, api, progress);
  const quote = await api("/api/native/quote/" + amount);
  const expected = BigInt(quote.amount_out || 0);
  if (expected <= 0n) throw Error("The fUSD/QOR pool has no quote right now.");
  // Accept at most 3% less than the quote.
  const minOut = (expected * 97n) / 100n;
  progress("Swapping in QoreChain's fUSD/QOR pool…");
  const response = await submit(
    keys,
    api,
    (info) =>
      signedCalls(
        keys,
        info,
        [
          convertErc20Msg(keys.account, token, amount),
          swapMsg(keys.account, token, amount, minOut),
        ],
        crossVmGas.swap,
      ),
    "swap",
  );
  return { hash: response.txhash, expected };
}

// ClainovaClaimsV4: the sentence a recipient's own ML-DSA-87 key signs to
// collect, in QoreSign's message format ("qorechain-msg-v1|<chain>|" + text).
// It must match ClainovaClaimsV4.recipientMessage byte for byte; QoreX shows the
// sentence before signing it with signArbitrary.
export function recipientClaimText(id, destination, deadline, contract, evmChainId = 9800) {
  return (
    "Clainova: collect payment " + id.toLowerCase() +
    " into " + destination.toLowerCase() +
    " before " + String(deadline) +
    " (contract " + contract.toLowerCase() + ", chain " + String(evmChainId) + ")"
  );
}
// V5: the sentence also names the payout address (escrow5.js claimText).
export const claimBytesV5 = (text) => messagePqSignBytes(chainId, text);
// /cosmos.bank.v1beta1.MsgSend of uqor, for native QOR into the V5 escrow.
export function bankSendMsg(from, to, uqor) {
  const coin = Coin.encode({ denom: "uqor", amount: String(uqor) }).finish();
  const value = BinaryWriter.create().uint32(10).string(from).uint32(18).string(to).uint32(26).bytes(coin).finish();
  return { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value };
}
export const recipientClaimBytes = (id, destination, deadline, contract, evmChainId = 9800) =>
  messagePqSignBytes(chainId, recipientClaimText(id, destination, deadline, contract, evmChainId));
