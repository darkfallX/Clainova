// Assistant keys on the server. The organiser links a key on QoreChain with a
// daily fUSD cap; the server then gives the assistant a signed pass. Every
// assistant request needs that pass AND a key Diana still lists as linked,
// unrevoked and unexpired, so a revoke on-chain stops the assistant at once.
// Payments the assistant funds are the organiser's: they show in the ledger,
// and refunds return to the organiser's wallet.
import { getAddress, keccak256 } from "ethers";
import { chainRead } from "./native.mjs";
import { now, requireThat } from "./common.mjs";
import { equal } from "./service.mjs";
import { ASSISTANT_GAS, RELAY_GAS, executeEvmMsg, fundData } from "../web/assistant.js";

const qor = /^qor1[0-9a-z]{38}$/;
const hex20 = (address) => getAddress(address).slice(2).toLowerCase();

// budget(account): the fUSD the organiser has approved the escrow to draw,
// which assistant payments use up (QoreChain counts approvals as outflow, so
// the organiser approves once and the assistant never does).
export function createAssistants({ store, app, live, evmAddress, budget, read = chainRead, clock = now }) {
  const passFor = (account, assistant, expiry) =>
    expiry + "." + store.sign("assistant:" + account + ":" + getAddress(assistant) + ":" + expiry);

  // The key as Diana lists it for the account, or null.
  async function linked(account, assistant) {
    const { authenticators = [] } = await read("authenticators", account);
    const key = authenticators.find((a) => a.scheme === "secp256k1" && a.pubkey_hex === hex20(assistant));
    if (!key || key.revoked || Number(key.expiry_unix) <= clock() || !key.permissions?.includes("evm")) return null;
    return key;
  }
  async function check(b) {
    requireThat(live?.relay, "Assistants need the Diana sponsor.", 409);
    requireThat(qor.test(b.account || "") && /^0x[0-9a-fA-F]{40}$/.test(b.assistant || ""), "Invalid assistant link.", 400);
    const [expiry, sig] = String(b.pass || "").split(".");
    requireThat(
      Number(expiry) > clock() && !!sig && equal(sig, passFor(b.account, b.assistant, expiry).split(".")[1]),
      "This assistant link has expired or is not valid. Ask the organiser for a new one.",
      401,
    );
    const key = await linked(b.account, b.assistant);
    requireThat(key, "The organiser has revoked this assistant key, or it has expired on QoreChain.", 401);
    requireThat(
      store.limit("assist:" + getAddress(b.assistant), 60, 86400, clock()),
      "This assistant has made too many requests today.",
      429,
    );
    return key;
  }
  const nonceOf = async (b) => String((await read("nonce", b.account + "/" + hex20(b.assistant))).nonce ?? "0");
  // QoreChain's refusal, in words: "daily limit … exceeded: spent X, remaining Y".
  function refusal(reason, left) {
    const m = /daily limit (\d+)\S* exceeded: spent (\d+), remaining (\d+)/.exec(reason);
    if (m) return "QoreChain refused it: over the daily cap of " + Number(m[1]) / 1e6 + " test fUSD. " + Number(m[3]) / 1e6 + " test fUSD is left for today.";
    if (/execution reverted/.test(reason))
      return "QoreChain refused it: the organiser's budget for assistants has " + Number(left) / 1e6 + " test fUSD left. Ask the organiser for a new assistant link to add more.";
    return "QoreChain refused this payment: " + reason;
  }
  async function cap(account) {
    const { rules = [] } = await read("rules", account);
    const limit = rules.find((r) => r.enabled)?.denom_limits?.find((d) => d.denom === "erc20/" + getAddress(app.token));
    return limit ? Number(limit.daily_limit) : 0;
  }

  return {
    // Organiser: a pass for a key already linked on-chain.
    async pass(b) {
      requireThat(qor.test(b.account || "") && /^0x[0-9a-fA-F]{40}$/.test(b.assistant || ""), "Invalid assistant.", 400);
      const key = await linked(b.account, b.assistant);
      requireThat(key, "Link the assistant key on QoreChain first.", 409);
      return { pass: passFor(b.account, b.assistant, Number(key.expiry_unix)), expiry: Number(key.expiry_unix) };
    },
    // Assistant: who they act for, until when, and the daily cap.
    async status(b) {
      const key = await check(b);
      return {
        account: b.account,
        label: key.label,
        expiry: Number(key.expiry_unix),
        cap: await cap(b.account),
        budget: budget ? Number(await budget(b.account)) : null,
        nonce: await nonceOf(b),
      };
    },
    // Assistant: a new invitation, owned by the organiser, sent from the organiser's wallet.
    async create(b) {
      await check(b);
      requireThat(b.payment && typeof b.payment === "object" && !b.payment.demo, "Invalid payment.", 400);
      const row = await app.create("organiser", { ...b.payment, demo: false, sender: evmAddress(b.account) });
      return { row, nonce: await nonceOf(b) };
    },
    // Assistant: fund an invitation with a signed EVM call, relayed by the sponsor,
    // then text the recipient. QoreChain refuses a call over the daily cap.
    async fund(b) {
      await check(b);
      const row = store.get(String(b.id || ""));
      requireThat(row && row.owner === "organiser" && row.sender === evmAddress(b.account), "Payment unavailable.", 404);
      requireThat(row.state === "draft", "This payment is already funded.", 409);
      requireThat(/^\d{1,12}$/.test(String(b.nonce)) && /^0x[0-9a-fA-F]{130}$/.test(b.signature || ""), "Invalid signature.", 400);
      const data = fundData({ salt: row.salt, amount: row.amount, expiry: row.expiry, secretCommit: keccak256(app.secretFor(row.id)) });
      const message = executeEvmMsg({
        relayer: live.sponsorAccount,
        account: b.account,
        assistant: b.assistant,
        signature: b.signature,
        to: app.contract,
        data,
        nonce: BigInt(b.nonce),
        gasLimit: ASSISTANT_GAS,
      });
      const { hash, failed } = await live.relay(message, RELAY_GAS);
      if (failed) requireThat(false, refusal(String(failed), budget ? await budget(b.account) : 0n), 409);
      const funded = await app.deliverFunded(row.id);
      return { hash, row: funded };
    },
  };
}
