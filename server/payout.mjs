// Payout proof, the public half: every V5 payment an organiser's account
// funded, with what happened to it, read from Diana alone. Nothing here comes
// from Clainova's database, so the page shows the same thing whoever runs it
// and survives the demo host forgetting everything on a restart.
//
// Diana's EVM log search does not return events from cross-VM calls, so the
// index reads both: native transactions that call the escrow through
// MsgCrossVMCall (fund, fundMany, fundSent, claim, withdraw, refund) and the
// escrow's EVM events for anything sent on the EVM lane.
import { Contract, Interface, formatUnits, getAddress, ZeroAddress } from "ethers";
import { parseAddress } from "@qorechain/qoresign";
import { paymentId, searchNative, defaultFetch } from "./watch.mjs";
import { escrowV5, assetOf, FUSD } from "../web/escrow5.js";
import { listFingerprint, LIST_MEMO } from "../web/payout-proof.js";

const SPAN = 9000;
const STATES = ["none", "open", "collected", "refunded"];
const events = new Interface([
  "event Funded(bytes32 indexed id, address indexed sender, address indexed asset, uint128 amount, uint64 expiry, uint32 vestSeconds)",
  "event Collected(bytes32 indexed id, address indexed recipient, address payTo, uint256 paid)",
  "event Withdrawn(bytes32 indexed id, address indexed payTo, uint256 paid)",
  "event Refunded(bytes32 indexed id, address indexed sender, address indexed caller, uint256 tip)",
]);
export const PAYMENTS_V5 =
  "function payments(bytes32) view returns (address sender,uint64 expiry,uint8 state,uint128 amount,uint128 paid,address recipient,uint64 vestStart,uint32 vestSeconds,address payTo,address asset,bytes32 secretCommit,bytes32 phoneCommit)";

/** What one native transaction did to which payments, from its MsgCrossVMCall messages. */
export function escrowCalls(tx, escrowAddress) {
  if (Number(tx.code) !== 0) return [];
  const ran = new Set(
    (tx.events || [])
      .filter((e) => e.type === "crossvm_response" && e.attributes.some((a) => a.key === "status" && a.value === "executed"))
      .map((e) => e.attributes.find((a) => a.key === "msg_index")?.value),
  );
  const out = [];
  (tx.tx?.body?.messages || []).forEach((m, i) => {
    if (m["@type"] !== "/qorechain.crossvm.v1.MsgCrossVMCall" || !ran.has(String(i))) return;
    if (getAddress(m.target_contract) !== getAddress(escrowAddress)) return;
    let call;
    try {
      call = escrowV5.parseTransaction({ data: "0x" + Buffer.from(m.payload, "base64").toString("hex") });
    } catch {
      return;
    }
    const sender = getAddress(parseAddress(m.sender).hex);
    const at = { hash: tx.txhash, height: Number(tx.height), time: Date.parse(tx.timestamp) / 1000 || null, by: sender };
    if (call.name === "fund") out.push({ kind: "funded", id: paymentId(sender, call.args[1][0]), ...at });
    else if (call.name === "fundMany") {
      // A bulk payout: the list's fingerprint from this call's own deposits,
      // and whether the signed memo of the same transaction commits to it.
      const fingerprint = listFingerprint(call.args[0], call.args[1]);
      const memo = LIST_MEMO.exec(tx.tx?.body?.memo || "")?.[1] || null;
      const list = { count: call.args[1].length, fingerprint, memo, matches: memo === fingerprint };
      for (const d of call.args[1]) out.push({ kind: "funded", id: paymentId(sender, d[0]), ...at, list });
    }
    else if (call.name === "fundSent") out.push({ kind: "funded", id: paymentId(sender, call.args[0][0]), ...at });
    else if (call.name === "claim") out.push({ kind: "collected", id: call.args[0], ...at });
    else if (call.name === "withdraw") out.push({ kind: "withdrawn", id: call.args[0], ...at });
    else if (call.name === "refund") out.push({ kind: "refunded", id: call.args[0], ...at });
  });
  return out;
}

export function createPayoutProof({ escrow: escrowAddress, rpc, fromBlock, fetchJson = defaultFetch, clock = () => Math.floor(Date.now() / 1000) }) {
  const escrow = new Contract(escrowAddress, [PAYMENTS_V5], rpc);
  const evm = new Contract(escrowAddress, events.fragments, rpc);
  // id -> { funded, collected, refunded, withdrawals: [] }, plus who funded it.
  const index = new Map();
  const blockTimes = new Map();
  let scanned = fromBlock - 1,
    refreshed = 0,
    job = null;

  function note(e) {
    const row = index.get(e.id) || { withdrawals: [] };
    const { kind, id, ...at } = e;
    if (kind === "withdrawn") {
      if (!row.withdrawals.some((w) => w.hash === at.hash)) row.withdrawals.push(at);
    } else if (kind === "funded" && at.list && row.funded && !row.funded.list) row.funded = at;
    else row[kind] ||= at;
    index.set(id, row);
  }
  async function time(block) {
    if (!blockTimes.has(block)) blockTimes.set(block, (await rpc.getBlock(block))?.timestamp ?? null);
    return blockTimes.get(block);
  }
  async function refresh() {
    const address = getAddress(escrowAddress);
    for (const tx of await searchNative(address, fetchJson)) for (const e of escrowCalls(tx, address)) note(e);
    const head = await rpc.getBlockNumber();
    while (scanned < head) {
      const to = Math.min(scanned + SPAN, head);
      for (const log of await evm.queryFilter("*", scanned + 1, to)) {
        const name = log.fragment?.name;
        const kind = { Funded: "funded", Collected: "collected", Withdrawn: "withdrawn", Refunded: "refunded" }[name];
        if (!kind) continue;
        note({ kind, id: log.args[0], hash: log.transactionHash, height: log.blockNumber, time: await time(log.blockNumber), by: name === "Funded" ? getAddress(log.args[1]) : null });
      }
      scanned = to;
    }
    refreshed = clock();
  }
  // At most one refresh every 30 seconds, shared by everyone asking.
  const fresh = () => (clock() - refreshed < 30 ? Promise.resolve() : (job ||= refresh().finally(() => (job = null))));

  return {
    /**
     * Onboarding numbers for the whole escrow, from the same chain-only index:
     * how many payments were funded, collected, refunded or still open, how long
     * collection took, and how many different wallets collected. Nothing from
     * Clainova's database. Collections through MsgCrossVMCall were hybrid-signed
     * with ML-DSA-87 (QoreChain refuses that message otherwise).
     */
    async stats() {
      await fresh();
      const rows = [...index.values()].filter((r) => r.funded);
      const collected = rows.filter((r) => r.collected);
      const waits = collected
        .map((r) => (r.collected.time && r.funded.time ? r.collected.time - r.funded.time : null))
        .filter((x) => x !== null && x >= 0)
        .sort((a, b) => a - b);
      const median = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2) : null;
      const native = (f) => /^[0-9A-F]{64}$/.test(f?.hash || "");
      const lists = new Map(rows.filter((r) => r.funded.list).map((r) => [r.funded.hash, r.funded.list]));
      return {
        escrow: getAddress(escrowAddress),
        at: refreshed,
        funded: rows.length,
        collected: collected.length,
        refunded: rows.filter((r) => r.refunded).length,
        open: rows.filter((r) => !r.collected && !r.refunded).length,
        senders: new Set(rows.map((r) => r.funded.by)).size,
        collectors: new Set(collected.map((r) => r.collected.by).filter(Boolean)).size,
        medianSecondsToCollect: median,
        fastestSecondsToCollect: waits[0] ?? null,
        collectedPostQuantum: collected.filter((r) => native(r.collected)).length,
        lists: lists.size,
        listsFixedOnChain: [...lists.values()].filter((l) => l.matches).length,
      };
    },
    /** Every payment `sender` funded on this escrow, newest first, with totals per asset. */
    async ledger(sender) {
      const who = getAddress(sender);
      await fresh();
      const ids = [...index].filter(([, r]) => r.funded?.by === who).map(([id]) => id);
      const rows = [];
      for (let i = 0; i < ids.length; i += 10)
        rows.push(
          ...(await Promise.all(
            ids.slice(i, i + 10).map(async (id) => {
              const p = await escrow.payments(id);
              const asset = getAddress(p.asset === ZeroAddress ? ZeroAddress : p.asset || FUSD);
              const { symbol, decimals } = assetOf(asset);
              const r = index.get(id);
              return {
                id,
                asset,
                symbol,
                amount: formatUnits(p.amount, decimals),
                paid: formatUnits(p.paid, decimals),
                state: STATES[Number(p.state)] || "none",
                expired: Number(p.state) === 1 && Number(p.expiry) <= clock(),
                expiry: Number(p.expiry),
                vestSeconds: Number(p.vestSeconds),
                recipient: p.recipient === ZeroAddress ? null : getAddress(p.recipient),
                payTo: p.payTo === ZeroAddress ? null : getAddress(p.payTo),
                phoneCommit: p.phoneCommit,
                sender: getAddress(p.sender),
                funded: r.funded,
                collected: r.collected || null,
                refunded: r.refunded || null,
                withdrawals: r.withdrawals,
              };
            }),
          )),
        );
      // The escrow is the authority on who funded a payment.
      const mine = rows.filter((r) => r.sender === who).sort((a, b) => (b.funded?.height || 0) - (a.funded?.height || 0));
      const totals = {};
      for (const r of mine) {
        const t = (totals[r.symbol] ||= { symbol: r.symbol, payments: 0, funded: 0, paidOut: 0, refunded: 0, open: 0 });
        t.payments++;
        t.funded += Number(r.amount);
        if (r.state === "collected") t.paidOut += Number(r.paid);
        if (r.state === "refunded") t.refunded += Number(r.amount);
        if (r.state === "open") t.open += Number(r.amount);
      }
      return { escrow: getAddress(escrowAddress), sender: who, at: clock(), payments: mine, totals: Object.values(totals) };
    },
    /** One payment as the auditor's browser needs it, or null. */
    async payment(id) {
      const p = await escrow.payments(id);
      return Number(p.state) === 0 ? null : { sender: getAddress(p.sender), phoneCommit: p.phoneCommit, state: STATES[Number(p.state)] };
    },
  };
}
