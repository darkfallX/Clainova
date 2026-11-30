// Watchtower: every hour, check on Diana that the escrow holds every payment it
// still owes. Reads only. Payments are found from the chain itself, never from
// this server's database: cross-VM funding transactions (Diana's EVM log search
// does not return their events) and the EVM log for funding sent on the EVM lane.
import { AbiCoder, Contract, Interface, getAddress, keccak256 } from "ethers";
import { parseAddress } from "@qorechain/qoresign";
import { FEST } from "./common.mjs";

const REST = "https://api-testnet.qore.host";
// The block each escrow was deployed at (submission/diana-deployment-*.json).
export const DEPLOYED_AT = {
  "0x014f92c539d57d36d7f3676a93354eb5670b934b": 10989380,
};
const SPAN = 9000; // Diana refuses log ranges much above 10,000 blocks.
const HISTORY = 48;
const coder = AbiCoder.defaultAbiCoder();
export const paymentId = (sender, salt) => keccak256(coder.encode(["address", "bytes32"], [sender, salt]));

/** Payment ids funded by the cross-VM calls in one native transaction (REST JSON). */
export function fundedIn(tx, escrowAddress, iface) {
  const ok = new Set(
    (tx.events || [])
      .filter((e) => e.type === "crossvm_response" && e.attributes.some((a) => a.key === "status" && a.value === "executed"))
      .map((e) => e.attributes.find((a) => a.key === "msg_index")?.value),
  );
  if (Number(tx.code) !== 0) return [];
  return (tx.tx?.body?.messages || []).flatMap((m, i) => {
    if (m["@type"] !== "/qorechain.crossvm.v1.MsgCrossVMCall" || !ok.has(String(i))) return [];
    if (getAddress(m.target_contract) !== getAddress(escrowAddress)) return [];
    let call;
    try {
      call = iface.parseTransaction({ data: "0x" + Buffer.from(m.payload, "base64").toString("hex") });
    } catch {
      return [];
    }
    const sender = parseAddress(m.sender).hex;
    if (call?.name === "fund") return [paymentId(sender, call.args[0])];
    if (call?.name === "fundMany") return call.args[0].map((d) => paymentId(sender, d[0]));
    return [];
  });
}

async function searchNative(escrowAddress, fetchJson) {
  const query = "crossvm_request.target_contract='" + getAddress(escrowAddress) + "'";
  const all = [];
  for (let page = 1; page <= 40; page++) {
    const url = REST + "/cosmos/tx/v1beta1/txs?query=" + encodeURIComponent(query) + "&pagination.limit=50&page=" + page + "&order_by=ORDER_BY_ASC";
    const j = await fetchJson(url);
    all.push(...(j.tx_responses || []));
    if (all.length >= Number(j.total || j.pagination?.total || 0) || !(j.tx_responses || []).length) break;
  }
  return all;
}

const defaultFetch = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error("Diana search answered " + res.status);
  return res.json();
};

export function createWatch({ escrow, rpc, fromBlock, token, fetchJson = defaultFetch, clock = () => Math.floor(Date.now() / 1000) }) {
  const fest = token || new Contract(FEST, ["function balanceOf(address) view returns (uint256)"], rpc);
  const iface = new Interface(escrow.interface.fragments);
  const ids = new Set();
  const history = [];
  let scanned = fromBlock - 1;
  let running = null;

  async function find(head) {
    const address = await escrow.getAddress();
    for (const tx of await searchNative(address, fetchJson)) for (const id of fundedIn(tx, address, iface)) ids.add(id);
    while (scanned < head) {
      const to = Math.min(scanned + SPAN, head);
      for (const log of await escrow.queryFilter(escrow.filters.Funded(), scanned + 1, to)) ids.add(log.args[0]);
      scanned = to;
    }
    return address;
  }

  async function check() {
    const head = await rpc.getBlockNumber();
    const address = await find(head);
    const counts = { open: 0, collected: 0, refunded: 0 };
    let owed = 0n;
    const list = [...ids];
    for (let i = 0; i < list.length; i += 10) {
      const rows = await Promise.all(list.slice(i, i + 10).map((id) => escrow.payments(id, { blockTag: head })));
      for (const p of rows) {
        const state = Number(p.state);
        if (state === 1) {
          counts.open++;
          owed += BigInt(p.amount);
        } else if (state === 2) counts.collected++;
        else if (state === 3) counts.refunded++;
      }
    }
    const balance = BigInt(await fest.balanceOf(address, { blockTag: head }));
    const result = {
      at: clock(),
      block: head,
      escrow: address,
      payments: list.length,
      ...counts,
      owed: owed.toString(),
      balance: balance.toString(),
      // covered: every open payment can be paid. extra: fUSD sent to the
      // escrow outside fund(), which no payment owns.
      covered: balance >= owed,
      extra: (balance > owed ? balance - owed : 0n).toString(),
    };
    history.unshift(result);
    history.length = Math.min(history.length, HISTORY);
    return result;
  }

  return {
    /** Runs one check; concurrent callers share it. */
    run() {
      running ??= check().finally(() => (running = null));
      return running;
    },
    /** The latest result first, then up to 47 earlier ones. */
    report: () => ({ every: "hour", checks: history }),
  };
}
