import { HDNodeWallet, Interface, encodeBase64, getBytes, hexlify, parseEther, sha256 } from "ethers";
import { pqSign } from "@qorechain/qoresign";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx.js";
import { AuthInfo, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx.js";
import { convertFusd, crossVmGas, crossVmMsg, nativeKeys, qorAddress, signedCalls, signedNative } from "../web/native.js";

const calls = new Interface([
  "function approve(address,uint256)",
  "function fund(bytes32,uint128,uint64)",
  "function fundMany((bytes32 salt,uint128 amount,uint64 expiry,bytes32 secretCommit)[])",
]);
import { broadcast, chainRead } from "./native.mjs";
import { fundManyData } from "../web/escrow5.js";
import { FEST, now, requireThat } from "./common.mjs";

// One grant pays for key registration, the claim, a first transfer and moving
// the key onto a recovery code (0.075). GRANT is in uqor (0.4 test QOR).
export const GRANT = 400000n;
// V5's claim checks three ML-DSA-87 signatures and may swap in the same
// transaction (about 0.36 test QOR with the swap), so its grant is 0.65.
export const GRANT_V5 = 650000n;
export const ENOUGH = parseEther("0.2");
export const DAILY = 30;
// Visitors who try sending get this much test fUSD as well (1 fUSD), from a
// separate daily allowance so they cannot use up the recipients' one.
export const SENDER_FUSD = 1000000n;
export const SENDER_DAILY = 20;
export const senderId = (visitor) => "sender:" + visitor;
// A grant plus its own network fee.
const reserveFor = (grant) => grant * 1000000000000n + parseEther("0.05");

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const hashOf = (raw) =>
  sha256(Buffer.from(raw, "base64")).slice(2).toUpperCase();
const sequenceOf = (raw) =>
  Number(
    AuthInfo.decode(TxRaw.decode(Buffer.from(raw, "base64")).authInfoBytes)
      .signerInfos[0].sequence,
  );
export const sendMessage = (from, to, fusd = 0n, grant = GRANT) => ({
  typeUrl: "/cosmos.bank.v1beta1.MsgSend",
  value: MsgSend.encode(
    MsgSend.fromPartial({
      fromAddress: from,
      toAddress: to,
      // Coins must be listed in order of denomination.
      amount: [
        ...(fusd ? [{ denom: "erc20:" + FEST, amount: String(fusd) }] : []),
        { denom: "uqor", amount: String(grant) },
      ],
    }),
  ).finish(),
});

// Pays gas with a native transfer that carries an ML-DSA-87 signature, so the
// sponsor account never needs an open EVM window.
export function createSponsor({
  mnemonic,
  store,
  balance,
  escrow,
  grant = GRANT,
  net = { broadcast, read: chainRead },
  wait = pause,
  clock = now,
}) {
  const wallet = HDNodeWallet.fromPhrase(mnemonic);
  const RESERVE = reserveFor(grant);
  const keys = nativeKeys(wallet);
  const account = async () => (await net.read("account", keys.account)).info;

  async function settled(hash, attempts) {
    for (let i = 0; i < attempts; i++) {
      const { tx_response: r } = await net.read("receipt", hash);
      if (r) return Number(r.code) === 0 ? "confirmed" : "failed";
      if (i + 1 < attempts) await wait(1000);
    }
    return "unknown";
  }
  async function submit(raw) {
    const { tx_response: r } = await net.broadcast(raw);
    // Code 19 means the same bytes are already waiting in the mempool.
    requireThat(
      [0, 19].includes(Number(r?.code)),
      "Diana refused the gas top-up. Try again shortly.",
      502,
    );
  }
  // Checked on first use, so a sponsor problem never stops the server. Registers
  // the sponsor's post-quantum key if the account does not have one yet.
  let checked = false;
  async function ready() {
    if (checked) return;
    const key = await net.read("key", keys.account);
    if (key.found) {
      requireThat(
        key.account?.possession_proven &&
          key.account.public_key === encodeBase64(keys.pqKey.publicKey),
        "The sponsor's registered key does not match its mnemonic.",
        500,
      );
      checked = true;
      return;
    }
    const raw = encodeBase64(
      signedNative(keys, await account(), null).txBytes,
    );
    await submit(raw);
    requireThat(
      (await settled(hashOf(raw), 30)) === "confirmed",
      "Sponsor key registration did not confirm.",
      502,
    );
    checked = true;
  }

  async function payGas(id, destination) {
    const sender = id.startsWith("sender:");
    await ready();
    const prior = store.db.prepare("SELECT * FROM sponsor WHERE id=?").get(id);
    requireThat(
      !prior || prior.wallet === destination,
      "This invitation already has a gas recipient.",
      409,
    );
    if (prior) {
      const hash = hashOf(prior.raw);
      let outcome = await settled(hash, 1);
      if (outcome === "unknown") {
        // While the account has not moved past the signed sequence, the
        // original bytes can still land: send those and nothing else.
        if (Number((await account()).sequence) <= sequenceOf(prior.raw)) {
          await submit(prior.raw);
          outcome = await settled(hash, 20);
          requireThat(
            outcome !== "unknown",
            "The gas top-up is still confirming. Try again shortly.",
            409,
          );
        } else outcome = await settled(hash, 10);
      }
      if (outcome === "confirmed") return { status: "funded", hash };
      // The saved bytes failed, or another transaction used their sequence.
      // They can never land, so a replacement cannot pay twice.
    } else {
      if (!sender && (await balance(destination)) >= ENOUGH)
        return { status: "sufficient" };
      requireThat(
        !store.db
          .prepare("SELECT 1 FROM sponsor WHERE wallet=?")
          .get(destination),
        "This wallet already received a top-up.",
        409,
      );
      const used = store.db
        .prepare(
          "SELECT count(*) AS n FROM sponsor WHERE created>? AND (id LIKE 'sender:%')=?",
        )
        .get(clock() - 86400, sender ? 1 : 0).n;
      requireThat(
        used < (sender ? SENDER_DAILY : DAILY),
        sender
          ? "Today's test sends are used up. You can still collect a test payment."
          : "Daily sponsor budget used. Use the festival faucet.",
        429,
      );
      // Nothing is saved for a grant the sponsor could not afford.
      requireThat(
        (await balance(wallet.address)) >= RESERVE,
        "The gas sponsor is empty. Ask the organiser to refill it, then retry.",
        503,
      );
    }
    const raw = encodeBase64(
      signedNative(
        keys,
        await account(),
        null,
        sendMessage(
          keys.account,
          qorAddress(destination),
          sender ? SENDER_FUSD : 0n,
          grant,
        ),
      ).txBytes,
    );
    // Saved before broadcast, so a crash between the two can be resumed.
    store.db
      .prepare(
        "INSERT INTO sponsor VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET raw=excluded.raw",
      )
      .run(id, destination, raw, clock());
    await submit(raw);
    const hash = hashOf(raw);
    const outcome = await settled(hash, 20);
    requireThat(
      outcome === "confirmed",
      outcome === "failed"
        ? "The gas top-up failed on Diana. Try again."
        : "The gas top-up is still confirming. Try again shortly.",
      outcome === "failed" ? 502 : 409,
    );
    return { status: "funded", hash };
  }

  // Funds demo payments for "Only collect": converts the bank fUSD they need,
  // approves the escrow and funds each one, all in one hybrid-signed
  // transaction of MsgCrossVMCall calls, so they all land or none do.
  async function fundDemo(rows) {
    await ready();
    requireThat(escrow && rows.length > 0 && rows.length <= 5, "Nothing to fund.", 400);
    requireThat(
      (await balance(wallet.address)) >= RESERVE,
      "The gas sponsor is empty. Ask the organiser to refill it, then retry.",
      503,
    );
    const total = rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);
    const messages = [
      convertFusd(keys.account, wallet.address, FEST, total),
      crossVmMsg(keys.account, FEST, calls.encodeFunctionData("approve", [escrow, total])),
      // V5 payments add a phone commitment; V4 ones a link-secret commitment.
      // Either way they go in one fundMany call.
      ...(rows[0].phoneCommit
        ? [crossVmMsg(keys.account, escrow, fundManyData(rows))]
        : rows[0].secretCommit
        ? [crossVmMsg(keys.account, escrow, calls.encodeFunctionData("fundMany", [rows.map((r) => [r.salt, r.amount, r.expiry, r.secretCommit])]))]
        : rows.map((r) => crossVmMsg(keys.account, escrow, calls.encodeFunctionData("fund", [r.salt, r.amount, r.expiry])))),
    ];
    const gas = crossVmGas.fund + 300000n * BigInt(rows.length);
    const raw = encodeBase64(signedCalls(keys, await account(), messages, gas).txBytes);
    await submit(raw);
    const hash = hashOf(raw);
    requireThat((await settled(hash, 40)) === "confirmed", "Funding the demo payments did not confirm.", 502);
    return hash;
  }

  // Relays an assistant key's signed EVM call (MsgExecuteEVM) and pays its fee.
  // The chain checks the key's signature, link, expiry and spending rule; a
  // call the rule refuses still lands, with an "execution failed" event.
  async function relay(message, gas) {
    await ready();
    requireThat(
      (await balance(wallet.address)) >= RESERVE,
      "The gas sponsor is empty. Ask the organiser to refill it, then retry.",
      503,
    );
    const raw = encodeBase64(signedCalls(keys, await account(), [message], gas).txBytes);
    await submit(raw);
    const hash = hashOf(raw);
    requireThat((await settled(hash, 30)) === "confirmed", "The assistant payment did not confirm on Diana.", 502);
    const { tx_response: r } = await net.read("receipt", hash);
    const failed = (r?.events || []).find((e) => e.type === "abstractaccount_execution_failed");
    const reason = failed?.attributes?.find((a) => a.key === "reason")?.value || (failed ? "refused" : null);
    return { hash, failed: reason };
  }

  // One job at a time keeps sequence numbers in order within this process.
  let queue = Promise.resolve();
  return {
    account: keys.account,
    address: wallet.address,
    // ML-DSA-87 signature by the sponsor's registered key, for the steal
    // page's read-only attacks on a V4 claim. Never used to move funds.
    sign: (bytes) => hexlify(pqSign(keys.pqKey.secretKey, getBytes(bytes))),
    fundDemo(rows) {
      const job = queue.then(() => fundDemo(rows));
      queue = job.catch(() => {});
      return job;
    },
    pay(id, destination) {
      const job = queue.then(() => payGas(id, destination));
      queue = job.catch(() => {});
      return job;
    },
    relay(message, gas) {
      const job = queue.then(() => relay(message, gas));
      queue = job.catch(() => {});
      return job;
    },
  };
}
