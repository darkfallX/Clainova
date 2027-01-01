import {
  HDNodeWallet,
  Wallet,
  Contract,
  Interface,
  decodeBase64,
  encodeBase64,
  JsonRpcProvider,
  VoidSigner,
  getAddress,
  getBytes,
  hexlify,
  parseUnits,
} from "ethers";
import { pqSign, createSiwqMessage, signSiwq } from "@qorechain/qoresign";
import { keystore } from "./keystore.js";
import { REVEAL_PURPOSE } from "./payout-proof.js";
import {
  buildRegisterKemKeyMessage,
  deriveSealKeys,
  envelopeFromText,
  envelopeToText,
  open as openEnvelope,
  seal as sealEnvelope,
} from "@qorechain/qoreseal";
import {
  QORECHAIN_TESTNET_EVM_CHAIN_ID,
  QOREX_DOWNLOAD_URLS,
  discoverQorexEip1193,
} from "@qorechain/qorex-types";
import {
  qorAddress,
  openWindow,
  convertFusd,
  callEvm,
  prepareKey,
  swapForFees,
  feeSwapMessages,
  crossVmGas,
  nativeKeys,
  recipientClaimBytes,
  recipientClaimText,
  recoveryKey,
  rotateToRecovery,
  useRecoveryKey,
  sendMessages,
  crossVmMsg,
  claimBytesV5,
  bankSendMsg,
  stableMessages,
} from "./native.js";
import {
  fundData as fundDataV5,
  fundManyData as fundManyDataV5,
  fundSentData,
  claimData as claimDataV5,
  withdrawData,
  redirectData,
  claimText,
  assetOf,
  toChain,
  FUSD,
} from "./escrow5.js";
import { POCKET_FACTORY, pocketFor, createData, pocketCalls, sendMessage, sendData } from "./pocket.js";
import {
  assistantRule,
  spendingRulesMsg,
  registerAssistantMsg,
  revokeAssistantMsg,
  linkText,
  approveData,
} from "./assistant.js";
import {
  generatePqcRecoveryCode,
  isValidRecoveryCode,
  normalizeRecoveryCode,
} from "../node_modules/@qorechain/wallet-adapter/src/recovery.js";
const erc20 = [
  "function approve(address,uint256) returns(bool)",
  "function balanceOf(address) view returns(uint256)",
  "function allowance(address,address) view returns(uint256)",
  "function transfer(address,uint256) returns(bool)",
];
const escrow = [
  "function fund(bytes32,uint128,uint64)",
  "function claim(bytes32,uint64,bytes)",
  "function refund(bytes32)",
];
const rpc = "https://evm-testnet.qore.host";
// Sealed notes: ML-KEM-1024 envelopes made with QoreSeal, to keys published
// on QoreChain's encryption-key registry.
const NOTE = { chainId: "qorechain-diana", purpose: "clainova-note-v1" };
const tokenCalls = new Interface(erc20),
  escrowCalls = new Interface(escrow),
  // ClainovaClaimsV4: fund carries the link-secret commitment; claim carries the
  // secret, the verifier attestations and the wallet's own ML-DSA-87 signature.
  escrowV4 = new Interface([
    "function fund(bytes32,uint128,uint64,bytes32)",
    "function claim(bytes32,uint64,bytes32,bytes[],bytes)",
    "function fundMany((bytes32,uint128,uint64,bytes32)[])",
  ]);
// The demo sender keeps its wallet in its own slot, so the same browser can also
// be the recipient with a different wallet.
export function walletTools(cfg, api, progress, slot = "") {
  const local = cfg.mode === "rehearsal",
    storage = "clainova.keystore." + cfg.mode + slot;
  let wallet,
    external = false;
  const provider = local
    ? null
    : new JsonRpcProvider(rpc, 9800, { staticNetwork: true, cacheTimeout: -1 });
  // Reports every tenth only: redrawing on each callback slows the work itself.
  function share(verb) {
    let last = -1;
    return (done) => {
      const tenth = Math.floor(done * 10) * 10;
      if (tenth === last) return;
      last = tenth;
      progress(verb + " your wallet… " + tenth + "%");
    };
  }
  async function unlock(password, file) {
    if (password.length < 10)
      throw Error("Use a password of at least 10 characters.");
    const saved = file || localStorage.getItem(storage);
    if (saved) {
      let opened;
      try {
        opened = await keystore({ json: saved, password }, share("Unlocking"));
      } catch {
        throw Error("That password does not open this wallet or backup.");
      }
      if (!opened.phrase)
        throw Error("Choose a Clainova backup with recovery data.");
      wallet = HDNodeWallet.fromPhrase(opened.phrase, "", opened.path);
      if (file) localStorage.setItem(storage, saved);
    } else {
      const created = HDNodeWallet.createRandom();
      // Deliberately slow, so a stolen backup is hard to guess. Slow phones need
      // up to half a minute, so the share done is shown.
      const json = await keystore(
        { phrase: created.mnemonic.phrase, password },
        share("Encrypting"),
      );
      localStorage.setItem(storage, json);
      wallet = created;
    }
    external = false;
    if (provider) wallet = wallet.connect(provider);
    await loadRecovery();
    return wallet.address;
  }
  // Recovery code (QRC1). Once the account's ML-DSA-87 key has been moved onto
  // it, this device keeps the code encrypted with a key only this wallet's
  // private key gives, so the wallet keeps signing after an unlock. The backup
  // file never holds it: a backup alone can no longer sign for the account.
  const recoveryStorage = () => storage + ".recovery." + wallet.address;
  async function codeKey() {
    const material = new Uint8Array([
      ...new TextEncoder().encode("clainova-recovery-code-v1|"),
      ...getBytes(wallet.privateKey),
    ]);
    const digest = await crypto.subtle.digest("SHA-256", material);
    return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  async function saveCode(code) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await codeKey(), new TextEncoder().encode(code));
    localStorage.setItem(recoveryStorage(), JSON.stringify({ iv: encodeBase64(iv), data: encodeBase64(new Uint8Array(data)) }));
  }
  async function loadRecovery() {
    useRecoveryKey(wallet.address, null);
    const saved = localStorage.getItem(recoveryStorage());
    if (!saved || local) return;
    try {
      const { iv, data } = JSON.parse(saved);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decodeBase64(iv) }, await codeKey(), decodeBase64(data));
      useRecoveryKey(wallet.address, await recoveryKey(new TextDecoder().decode(plain), qorAddress(wallet.address)));
    } catch {
      localStorage.removeItem(recoveryStorage());
    }
  }
  // The key QoreChain holds for this account, as base64, or null if none yet.
  async function chainKey() {
    const key = await api("/api/native/key/" + qorAddress(wallet.address));
    return key.found ? key.account.public_key : null;
  }
  const recovery = {
    // "unavailable" (practice mode, QoreX), "open" (no code yet), "protected"
    // (this device signs with the code's key) or "needed" (QoreChain holds a key
    // this device doesn't have: a backup restored after a code was added).
    async status() {
      if (local || external || !wallet?.mnemonic) return "unavailable";
      const onChain = await chainKey();
      const mine = encodeBase64(nativeKeys(wallet).pqKey.publicKey);
      if (onChain && onChain !== mine) return "needed";
      return localStorage.getItem(recoveryStorage()) ? "protected" : "open";
    },
    generate: () => generatePqcRecoveryCode(),
    // Moves the account's key onto the code, then keeps the code on this device.
    async protect(code) {
      const clean = normalizeRecoveryCode(code);
      const { hash } = await rotateToRecovery(wallet, api, progress, clean);
      await saveCode(clean);
      return { hash };
    },
    // After restoring a backup: accepts the code only if it gives the key
    // QoreChain holds for this account.
    async restore(code) {
      if (!isValidRecoveryCode(code)) throw Error("That isn't a complete recovery code. Check each group of four.");
      const clean = normalizeRecoveryCode(code);
      const key = await recoveryKey(clean, qorAddress(wallet.address));
      if ((await chainKey()) !== encodeBase64(key.publicKey))
        throw Error("That recovery code is for another wallet. This wallet's key on QoreChain doesn't match it.");
      useRecoveryKey(wallet.address, key);
      await saveCode(clean);
    },
  };
  function backup() {
    const url = URL.createObjectURL(
      new Blob([localStorage.getItem(storage)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "Clainova-" + cfg.mode + slot.replace(".", "-") + "-wallet.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  // QoreX signs Clainova's contract calls on its EVM lane. Its approval shows
  // the decoded call and opens a one-transaction EVM window for that contract,
  // signed with the account's ML-DSA-87 key on the native lane. QoreX refuses
  // MsgCrossVMCall, which it cannot display, and windows opened by a site, so
  // QoreX accounts do not use the cross-VM path of Clainova's own wallets.
  // Only an Ethereum-style (coin 60) QoreX account can send on the EVM lane.
  let qorex;
  async function connect() {
    // Found by its EIP-6963 announcement, as QoreX asks; QoreChain's test
    // double announces under another name and is reached through window.qorex.
    const q = (await discoverQorexEip1193()) || window.qorex?.evm;
    if (!q)
      throw Error("QoreX is not installed in this browser. Get it at " + QOREX_DOWNLOAD_URLS.chrome + " or create a Clainova wallet.");
    if (BigInt(await q.request({ method: "eth_chainId" })) !== BigInt(QORECHAIN_TESTNET_EVM_CHAIN_ID))
      throw Error("Select Diana testnet inside QoreX.");
    const [account] = await q.request({ method: "eth_requestAccounts" });
    if (!account) throw Error("Choose an account in QoreX, then connect again.");
    // Reads, gas and receipts go through Clainova's own Diana connection.
    wallet = new VoidSigner(getAddress(account), provider);
    qorex = q;
    external = true;
    return wallet.address;
  }
  // Gas for one EVM call, from receipts on Diana with about 35% headroom:
  // claim used 441,833 to 446,441, fund 92,093 to 104,393, a transfer 51,577
  // and a refund 45,194. Diana's estimate for a claim, which runs pqcVerify, is
  // about four times too high, and the account pays for the whole limit up front.
  // claimV4 checks two ML-DSA-87 signatures (about 1.25M through cross-VM): room to spare.
const EVM_GAS = { claim: 600000n, claimV4: 1300000n, claimV5: 1900000n, fund: 150000n, transfer: 80000n, refund: 80000n };
  async function viaQorex(to, data, kind) {
    const from = wallet.address;
    const gas = EVM_GAS[kind];
    progress("Approve in QoreX. It opens a one-transaction window for this contract…");
    let hash;
    try {
      hash = await qorex.request({
        method: "eth_sendTransaction",
        params: [{ from, to, data, gas: "0x" + gas.toString(16), chainId: "0x2648" }],
      });
    } catch (err) {
      const text = String(err?.message || err);
      if (/coin.?60|ethereum-style/i.test(text))
        throw Error("QoreX sends contract calls only from an Ethereum-style account. In QoreX, add or select one, then connect again. (" + text + ")");
      throw err;
    }
    progress("Waiting for confirmation… " + hash);
    const r = await provider.waitForTransaction(hash, 1, 120000);
    if (r?.status !== 1) throw Error("The transaction did not settle.");
    return r;
  }
  // The wallet's ML-KEM-1024 keys come from its recovery phrase, so a restored
  // backup opens the same notes. QoreX keeps its phrase, and refuses this
  // registration from websites, so QoreX accounts have no sealed notes.
  let sealKeys;
  const ownSealKeys = () =>
    (sealKeys ||= deriveSealKeys({ mnemonic: wallet.mnemonic.phrase }));
  async function kemKeyOf(address) {
    const r = await api("/api/native/kem/" + qorAddress(address));
    return r.found ? decodeBase64(r.key.public_key) : null;
  }
  // The registration rides in the claim or deposit transaction, the first time.
  async function kemRegistration() {
    if (local || external) return [];
    const mine = ownSealKeys().mlkemPublicKey;
    const listed = await kemKeyOf(wallet.address).catch(() => null);
    if (listed && listed.length === mine.length && listed.every((b, i) => b === mine[i]))
      return [];
    return [
      buildRegisterKemKeyMessage({
        sender: qorAddress(wallet.address),
        mlkemPublicKey: mine,
      }),
    ];
  }
  // Every escrow and token call from a Clainova wallet: one hybrid transaction.
  const v4 = (cfg.version || 3) >= 4,
    v5 = (cfg.version || 3) >= 5;
  const fundData = (row) =>
    v5
      ? fundDataV5(row)
      : v4
      ? escrowV4.encodeFunctionData("fund", [row.salt, row.amount, row.expiry, row.secretCommit])
      : escrowCalls.encodeFunctionData("fund", [row.salt, row.amount, row.expiry]);
  // V4: the wallet's own ML-DSA-87 signature over a readable sentence in
  // QoreSign's message format. QoreX shows the sentence before signing.
  async function recipientSignature(row, deadline, payTo) {
    // V5 names where the money goes, so the signature can't be reused for another address.
    const text = v5 ? claimText(row.id, wallet.address, payTo, deadline, cfg.contract) : null;
    if (!external)
      return hexlify(
        pqSign(
          nativeKeys(wallet).pqKey.secretKey,
          v5 ? claimBytesV5(text) : recipientClaimBytes(row.id, wallet.address, deadline, cfg.contract),
        ),
      );
    const q = window.qorex?.native;
    if (!q?.signArbitrary) throw Error("This QoreX version cannot sign the collection message. Create a Clainova wallet instead.");
    await q.enable?.("qorechain-diana");
    const { bech32Address } = await q.getKey("qorechain-diana");
    if (bech32Address !== qorAddress(wallet.address))
      throw Error("Choose the same Ethereum-style account in QoreX, then connect again.");
    const signed = await q.signArbitrary("qorechain-diana", bech32Address, text || recipientClaimText(row.id, wallet.address, deadline, cfg.contract));
    if (!signed?.pq?.signature) throw Error("QoreX returned no ML-DSA-87 signature.");
    return hexlify(decodeBase64(signed.pq.signature));
  }
  const claimData = async (row, a) =>
    v5
      ? claimDataV5(
          row.id,
          a.deadline,
          a.secret,
          a.signatures || [a.signature],
          await recipientSignature(row, a.deadline, a.payTo || wallet.address),
          a.payTo || wallet.address,
        )
      : v4
      ? escrowV4.encodeFunctionData("claim", [row.id, a.deadline, a.secret, [a.signature], await recipientSignature(row, a.deadline)])
      : escrowCalls.encodeFunctionData("claim", [row.id, a.deadline, a.signature]);
  // V5 funding in any listed asset. Native QOR: a bank send to the escrow's
  // account and fundSent for that amount, in one atomic hybrid transaction.
  // A token: approve on top of any existing allowance, then fund.
  async function fundV5(row, allowConversion) {
    const asset = row.asset || FUSD,
      info = assetOf(asset),
      units = toChain(asset, row.amount);
    if (info.native) {
      progress("Sending " + info.symbol + " into the escrow in one post-quantum transaction…");
      return call(
        [{ to: cfg.contract, data: fundSentData(row) }],
        "fund",
        undefined,
        false,
        [],
        0n,
        [bankSendMsg(qorAddress(wallet.address), qorAddress(cfg.contract), row.amount)],
      );
    }
    const token = new Contract(asset, erc20, wallet);
    const shortfall = units - (await token.balanceOf(wallet.address));
    if (shortfall > 0n && !allowConversion)
      throw Error("Not enough ERC-20 test " + info.symbol + ". Enable conversion or fund your ERC-20 balance.");
    const conversion = shortfall > 0n ? convertFusd(qorAddress(wallet.address), wallet.address, asset, shortfall) : undefined;
    const allowance = await token.allowance(wallet.address, cfg.contract);
    progress("Approving and funding in one post-quantum transaction…");
    return call(
      [
        { to: asset, data: tokenCalls.encodeFunctionData("approve", [cfg.contract, allowance + units]) },
        { to: cfg.contract, data: fundData(row) },
      ],
      "fund",
      conversion,
      true,
    );
  }
  async function call(calls, kind, conversion, withKem = false, after = [], extraGas = 0n, first = [], memo = "") {
    const before = [...first, ...(withKem ? await kemRegistration() : [])];
    return callEvm(wallet, api, progress, calls, kind, conversion, before, after, extraGas, memo);
  }
  const scope = (targets, conversion) =>
    openWindow(wallet, targets, api, progress, conversion);
  async function confirm(tx) {
    const sent = await tx;
    progress("Waiting for confirmation… " + sent.hash);
    const r = await sent.wait(1, 90000);
    if (r?.status !== 1) throw Error("The transaction did not settle.");
    return r;
  }
  return {
    unlock,
    backup,
    connect,
    get saved() {
      return !!localStorage.getItem(storage);
    },
    get current() {
      return wallet;
    },
    get external() {
      return external;
    },
    async fund(row, allowConversion = false) {
      if (v5 && !external) return fundV5(row, allowConversion);
      const token = new Contract(cfg.token, erc20, wallet);
      const shortfall =
        BigInt(row.amount) - (await token.balanceOf(wallet.address));
      if (shortfall > 0n && (external || !allowConversion))
        throw Error(
          "Insufficient ERC-20 test fUSD. Enable faucet conversion or fund your ERC-20 balance.",
        );
      const conversion =
        shortfall > 0n
          ? convertFusd(
              qorAddress(wallet.address),
              wallet.address,
              cfg.token,
              shortfall,
            )
          : undefined;
      const allowance = await token.allowance(wallet.address, cfg.contract);
      const approval = allowance < BigInt(row.amount);
      if (!external) {
        progress("Approving and funding in one post-quantum transaction…");
        // Approves on top of what is already approved, so an allowance set
        // aside for assistant keys is still there after this payment.
        return call(
          [
            {
              to: cfg.token,
              data: tokenCalls.encodeFunctionData("approve", [
                cfg.contract,
                allowance + BigInt(row.amount),
              ]),
            },
            {
              to: cfg.contract,
              data: fundData(row),
            },
          ],
          "fund",
          conversion,
          true,
        );
      }
      // QoreX: two approvals, each opening a window for its one contract.
      if (approval) {
        progress("Approving the exact payment amount…");
        await viaQorex(cfg.token, tokenCalls.encodeFunctionData("approve", [cfg.contract, row.amount]), "transfer");
      }
      progress("Funding escrow…");
      return viaQorex(cfg.contract, fundData(row), "fund");
    },
    // Assistant keys (organiser): link a new key with a daily cap, set the
    // escrow allowance it funds from, list and revoke keys.
    async linkAssistant({ label, cap, days }) {
      if (local || external) throw Error("Assistant keys need a Clainova wallet on Diana.");
      const account = qorAddress(wallet.address);
      const assistant = Wallet.createRandom();
      const proof = await assistant.signMessage(linkText(account, assistant.address));
      const expiry = BigInt(Math.floor(Date.now() / 1000) + days * 86400);
      const token = new Contract(cfg.token, erc20, wallet);
      const allowance = await token.allowance(wallet.address, cfg.contract);
      progress("Linking the assistant key on QoreChain…");
      const { hash } = await sendMessages(
        wallet,
        api,
        progress,
        [
          spendingRulesMsg(account, assistantRule(cap, cfg.token, cfg.contract, cfg.version)),
          registerAssistantMsg({ account, assistant: assistant.address, expiry, label, proof }),
          // QoreChain counts an approval as outflow, so the organiser approves
          // the escrow for the whole budget here and the assistant never does.
          crossVmMsg(account, cfg.token, approveData(cfg.contract, allowance + cap * BigInt(days))),
        ],
        900000n,
        "assistant link",
      );
      return { hash, account, address: assistant.address, privateKey: assistant.privateKey, expiry: Number(expiry) };
    },
    async assistants() {
      if (local || external) return [];
      const { authenticators = [] } = await api("/api/native/authenticators/" + qorAddress(wallet.address));
      return authenticators.filter((a) => a.scheme === "secp256k1");
    },
    async revokeAssistant(address) {
      const account = qorAddress(wallet.address);
      progress("Revoking the assistant key on QoreChain…");
      return sendMessages(wallet, api, progress, [revokeAssistantMsg(account, address)], 400000n, "assistant revoke");
    },
    recoveryStatus: () => recovery.status(),
    makeRecoveryCode: () => recovery.generate(),
    protectWithCode: (code) => recovery.protect(code),
    restoreWithCode: (code) => recovery.restore(code),
    async prepare() {
      if (local || external) return;
      return prepareKey(wallet, api, progress);
    },
    async claim(row, a) {
      if (!local && !external) {
        // V5 into a Pocket: create it first if it doesn't exist yet, in the same transaction.
        if (v5 && a.pocketLimit) {
          a.payTo = pocketFor(wallet.address);
          const exists = (await provider.getCode(a.payTo)).length > 2;
          const calls = [
            ...(exists ? [] : [{ to: POCKET_FACTORY, data: createData(cfg.recoveryKeyHash, a.pocketLimit) }]),
            { to: cfg.contract, data: await claimData(row, a) },
          ];
          progress((exists ? "Collecting into your Vault" : "Creating your Vault and collecting into it") + ", in one post-quantum transaction…");
          return call(calls, v5 ? "claimV5" : v4 ? "claimV4" : "claim", undefined, true, [], exists ? 0n : 250000n);
        }
        const calls = [{ to: cfg.contract, data: await claimData(row, a) }];
        const kind = v5 ? "claimV5" : v4 ? "claimV4" : "claim";
        // V5, QOR or fETH: receive it as fUSD, swapped in QoreChain's own pool in
        // the same transaction. Native QOR keeps 0.1 for fees.
        const asset = (row.asset || FUSD).toLowerCase();
        const route = !v5 || !a.stable ? null : asset === "0x" + "0".repeat(40) ? "qor" : asset === "0x02292293c13880a26242690eb70a0e42b8e91c28" ? "feth" : null;
        if (route) {
          const receive = BigInt(a.receive ?? row.amount);
          const amountIn = route === "qor" ? receive - 100000n : toChain(row.asset, receive);
          const stable = await stableMessages(qorAddress(wallet.address), wallet.address, api, route, amountIn, cfg.token);
          if (stable.length) {
            progress("Collecting and swapping it into test fUSD, in one post-quantum transaction…");
            try {
              return { ...(await call(calls, kind, undefined, true, stable, crossVmGas.swap + 250000n)), stable: true };
            } catch (err) {
              if (/already|collected|Payment closed|pending/i.test(err.message)) throw err;
              progress("The pool refused the price; collecting without the swap…");
            }
          }
          return call(calls, kind, undefined, true);
        }
        // From 0.02 fUSD, the same transaction keeps 0.01 fUSD as QOR from
        // QoreChain's own pool, so the new wallet pays its own fees from its
        // first transaction. If the pool or the swap refuses, collect without it.
        const swap = asset === FUSD.toLowerCase() && BigInt(a.receive ?? row.amount) >= 20000n ? await feeSwapMessages(qorAddress(wallet.address), api, cfg.token) : [];
        if (swap.length) {
          progress("Collecting, and keeping 0.01 fUSD as QOR for fees, in one post-quantum transaction…");
          try {
            return { ...(await call(calls, kind, undefined, true, swap, crossVmGas.swap)), feeSwap: true };
          } catch (err) {
            if (/already|collected|Payment closed|pending/i.test(err.message)) throw err;
            progress("Collecting without the fee swap…");
          }
        } else progress("Collecting in one post-quantum transaction…");
        return call(calls, kind, undefined, true);
      }
      return viaQorex(
        cfg.contract,
        await claimData(row, a),
        v5 ? "claimV5" : v4 ? "claimV4" : "claim",
      );
    },
    // V5 stream: pays whatever more has vested to the payout address. Anyone
    // may send it; the money only ever goes to that address.
    async withdraw(row) {
      if (!v5) throw Error("Streams need the V5 escrow.");
      progress("Withdrawing what has vested, in one post-quantum transaction…");
      return call([{ to: cfg.contract, data: withdrawData(row.id) }], "withdraw");
    },
    // The recipient's Pocket: its address, fUSD, daily limit and what is left today.
    async pocket() {
      const address = pocketFor(wallet.address);
      if ((await provider.getCode(address)).length <= 2) return { address, exists: false };
      const p = new Contract(address, pocketCalls.fragments, provider);
      const [limit, spent, day, balance] = await Promise.all([
        p.dailyLimit(),
        p.spentToday(),
        p.day(),
        new Contract(cfg.token, erc20, provider).balanceOf(address),
      ]);
      const today = BigInt(Math.floor(Date.now() / 86400000));
      const used = day === today ? spent : 0n;
      return { address, exists: true, limit, balance, left: limit > used ? limit - used : 0n };
    },
    // Out of the Pocket: the owner's ML-DSA-87 key signs the payment intent, and
    // the same key's hybrid transaction submits it through a cross-VM call.
    async pocketSend(to, amount) {
      const address = pocketFor(wallet.address);
      const nonce = await new Contract(address, pocketCalls.fragments, provider).nonce();
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const signature = hexlify(pqSign(nativeKeys(wallet).pqKey.secretKey, getBytes(sendMessage(address, nonce, deadline, to, amount))));
      progress("Sending from your Vault, in one post-quantum transaction…");
      return call([{ to: address, data: sendData(to, amount, deadline, signature) }], "transfer", undefined, false, [], 600000n);
    },
    // V5 stream: the collecting wallet moves future payouts, for example back to itself
    // when the first payout address can't receive the asset.
    async redirect(row, payTo) {
      if (!v5) throw Error("Streams need the V5 escrow.");
      progress("Moving future payouts, in one post-quantum transaction…");
      return call([{ to: cfg.contract, data: redirectData(row.id, payTo) }], "refund");
    },
    async balanceOf(asset) {
      if (assetOf(asset)?.native) return provider.getBalance(wallet.address);
      return new Contract(asset, erc20, provider).balanceOf(wallet.address);
    },
    // Bulk payouts (V4): approve the total once and fund every payment with one
    // fundMany call, in one hybrid-signed transaction.
    // memo: the list's fingerprint (clainova-list:v1:…), signed with the transaction.
    async fundMany(rows, allowConversion = false, memo = "") {
      if (!v4) throw Error("Paying several people at once needs the V4 escrow.");
      if (external) throw Error("Bulk payouts need a Clainova wallet. With QoreX, send payments one at a time.");
      const total = rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);
      const token = new Contract(cfg.token, erc20, wallet);
      const shortfall = total - (await token.balanceOf(wallet.address));
      if (shortfall > 0n && !allowConversion)
        throw Error("Insufficient ERC-20 test fUSD. Enable faucet conversion or fund your ERC-20 balance.");
      const conversion = shortfall > 0n ? convertFusd(qorAddress(wallet.address), wallet.address, cfg.token, shortfall) : undefined;
      const allowance = await token.allowance(wallet.address, cfg.contract);
      progress("Funding " + rows.length + " payments in one post-quantum transaction…");
      return call(
        [
          // On top of any allowance set aside for assistant keys.
          { to: cfg.token, data: tokenCalls.encodeFunctionData("approve", [cfg.contract, allowance + total]) },
          { to: cfg.contract, data: v5 ? fundManyDataV5(rows) : escrowV4.encodeFunctionData("fundMany", [rows.map((r) => [r.salt, r.amount, r.expiry, r.secretCommit])]) },
        ],
        // Measured: V4 approve and fundMany for 3, with a conversion, used 1,066,430.
        // V5 stores more per payment (asset, stream, phone commitment): 6 ran out
        // of gas at 1,715,779 on Diana (07F28987…), so V5 gets its own allowance.
        v5 ? 700000n + 300000n * BigInt(rows.length) : 500000n + 120000n * BigInt(rows.length),
        conversion,
        true,
        [],
        0n,
        [],
        memo,
      );
    },
    async refund(row) {
      if (!local && !external)
        return call(
          [{ to: cfg.contract, data: escrowCalls.encodeFunctionData("refund", [row.id]) }],
          "refund",
        );
      if (external)
        return viaQorex(cfg.contract, escrowCalls.encodeFunctionData("refund", [row.id]), "refund");
      await scope([cfg.contract]);
      return confirm(new Contract(cfg.contract, escrow, wallet).refund(row.id));
    },
    // Test QOR held by this wallet, in wei, to decide on a gas top-up.
    gas: async () => (local ? 0n : provider.getBalance(wallet.address)),
    async waitForGas(minimum) {
      for (let i = 0; i < 30; i++) {
        if ((await provider.getBalance(wallet.address)) >= minimum) return;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw Error("The gas top-up is still confirming. Wait a moment, then retry.");
    },
    qor: () => qorAddress(wallet.address),
    // Sealed notes need a Clainova wallet whose key is on the registry.
    get canSeal() {
      return !local && !external && !!wallet?.mnemonic;
    },
    kemKeyOf,
    // Seals to the other party and to this wallet, so both can read the thread.
    async sealNote(text, to) {
      const theirs = await kemKeyOf(to);
      if (!theirs) throw Error("The other wallet has no encryption key on QoreChain yet.");
      const envelope = sealEnvelope({
        ...NOTE,
        recipients: [{ mlkemPublicKey: theirs }, { mlkemPublicKey: ownSealKeys().mlkemPublicKey }],
        plaintext: new TextEncoder().encode(text),
        mode: "mlkem",
      });
      return envelopeToText(envelope);
    },
    // Sign In With QoreChain (SIWQ v1): the same sign-in text signed with this
    // account's secp256k1 key (ADR-36) and its ML-DSA-87 key. The server checks
    // the second against the key QoreChain has on record for the account.
    signIn(fields) {
      if (external) throw Error("Sign in with QoreChain needs a Clainova wallet on this device.");
      const keys = nativeKeys(wallet);
      const message = createSiwqMessage({ ...fields, address: keys.account, version: "1" });
      return { message, signature: signSiwq({ message, classicalKey: keys.classicalKey, pqKey: keys.pqKey }) };
    },
    // Payout proof (web/payout-proof.js): the statement is signed with this
    // account's registered ML-DSA-87 key and sealed to the auditor's ML-KEM-1024
    // key and to this wallet's own, so the organiser can reopen what they sent.
    signWithAccountKey: (bytes) => pqSign(nativeKeys(wallet).pqKey.secretKey, bytes),
    async sealProof(text, to) {
      const theirs = await kemKeyOf(to);
      if (!theirs) throw Error("That wallet has no encryption key on QoreChain yet. It gets one when it first collects or pays with Clainova.");
      return envelopeToText(
        sealEnvelope({
          ...NOTE,
          purpose: REVEAL_PURPOSE,
          recipients: [{ mlkemPublicKey: theirs }, { mlkemPublicKey: ownSealKeys().mlkemPublicKey }],
          plaintext: new TextEncoder().encode(text),
          mode: "mlkem",
        }),
      );
    },
    openProof(text) {
      try {
        return new TextDecoder().decode(
          openEnvelope({ ...NOTE, purpose: REVEAL_PURPOSE, envelope: envelopeFromText(text), keys: ownSealKeys() }),
        );
      } catch {
        return null;
      }
    },
    // A copy only this wallet can open: its own ML-KEM-1024 key, nobody else's.
    sealForMe(text) {
      return envelopeToText(
        sealEnvelope({
          ...NOTE,
          purpose: "clainova-payout-v1",
          recipients: [{ mlkemPublicKey: ownSealKeys().mlkemPublicKey }],
          plaintext: new TextEncoder().encode(text),
          mode: "mlkem",
        }),
      );
    },
    openForMe(text) {
      try {
        return new TextDecoder().decode(
          openEnvelope({ ...NOTE, purpose: "clainova-payout-v1", envelope: envelopeFromText(text), keys: ownSealKeys() }),
        );
      } catch {
        return null;
      }
    },
    openNote(text) {
      try {
        return new TextDecoder().decode(
          openEnvelope({ ...NOTE, envelope: envelopeFromText(text), keys: ownSealKeys() }),
        );
      } catch {
        return null;
      }
    },
    // 0.01 test fUSD by default, swapped for QOR in QoreChain's own pool.
    swapForFees: (amount = 10000n) =>
      swapForFees(wallet, api, progress, cfg.token, amount),
    sign: (payload) => wallet.signMessage(getBytes(payload)),
    balance: async () =>
      local
        ? (await api("/api/balance/" + wallet.address)).balance
        : Number(
            await new Contract(cfg.token, erc20, provider).balanceOf(
              wallet.address,
            ),
          ),
    async send(to, value) {
      to = getAddress(to);
      const amount = parseUnits(value, 6);
      if (amount <= 0n || amount > 10000n * 1000000n)
        throw Error("Enter a positive amount up to 10,000 test fUSD.");
      if (!local && !external) {
        progress("Sending in one post-quantum transaction…");
        return call(
          [{ to: cfg.token, data: tokenCalls.encodeFunctionData("transfer", [to, amount]) }],
          "transfer",
        );
      }
      if (!local)
        return viaQorex(cfg.token, tokenCalls.encodeFunctionData("transfer", [to, amount]), "transfer");
      const body = {
        to,
        from: wallet.address,
        amount: Number(amount),
        time: Math.floor(Date.now() / 1000),
        nonce: crypto.randomUUID().replaceAll("-", ""),
      };
      body.proof = await wallet.signMessage(
        [
          "Clainova rehearsal transfer",
          body.from,
          to,
          body.amount,
          body.time,
          body.nonce,
        ].join("|"),
      );
      return api("/api/transfer", body);
    },
  };
}
