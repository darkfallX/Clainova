// Builds the pilot record from Diana alone: every payment the pilot organiser
// funded, who collected it, whether that wallet was new, how long it took and
// whether it spent. No server data and no phone numbers.
//   ORGANISER=0x… FROM_HEIGHT=<block> node scripts/pilot-report.mjs
//   node scripts/pilot-report.mjs --check   (rebuilds and compares with the file)
// Anonymous tester notes come from PILOT_NOTES (default .data/pilot-notes.json,
// kept off GitHub), keyed by the payment reference on the slip, for example
// { "2187A2DD": { "label": "Tester A", "device": "Android", "unaided": true,
//   "stuckAt": "", "quote": "…", "consent": true } }. Only notes with
// consent: true are published.
import fs from "node:fs";
import { Contract, Interface, JsonRpcProvider, AbiCoder, getAddress, keccak256 } from "ethers";
import { qorAddress } from "../web/native.js";
import { FEST } from "../server/common.mjs";
import { escrowVersion } from "../server/network.mjs";
import { PUBLIC_ENDPOINTS, RestClient, searchTxs } from "@qorechain/sdk";

// Native searches go through the official QoreChain SDK.
const rest = new RestClient(PUBLIC_ENDPOINTS.testnet.rest, { timeoutMs: 30000, retries: 2 });
const RPC = "https://evm-testnet.qore.host";
const OUT = process.env.OUT || "submission/pilot.json";
const check = process.argv.includes("--check");
const saved = check ? JSON.parse(fs.readFileSync(OUT, "utf8")) : null;
const ESCROW = getAddress(process.env.ESCROW_ADDRESS || saved?.escrow || "0xEEc16Da3AD0C4187EBdeF81d91e3b6706159aDd1");
const ORGANISER = getAddress(process.env.ORGANISER || saved?.organiser || "");
const FROM = Number(process.env.FROM_HEIGHT || saved?.fromHeight || 0);
const TO = Number(process.env.TO_HEIGHT || saved?.toHeight || 0) || null;
if (!FROM) throw Error("Set FROM_HEIGHT to the first block of the pilot.");

const rpc = new JsonRpcProvider(RPC, 9800, { staticNetwork: true });
// V4 payments decode with V4's interface (fund and claim gained arguments).
const version = await escrowVersion(rpc, ESCROW);
const { abi } = JSON.parse(fs.readFileSync(version >= 4 ? "dist/contract-v4.json" : "dist/contract.json", "utf8"));
const escrowAbi = new Interface(abi);
const tokenAbi = new Interface(["function transfer(address,uint256)", "function approve(address,uint256)"]);
const escrow = new Contract(ESCROW, abi, rpc);

async function search(query) {
  const all = [];
  for (let page = 1; page < 50; page++) {
    const j = await searchTxs(rest, query, { page, limit: 50, orderBy: "asc" });
    all.push(...(j.tx_responses || []));
    if (all.length >= Number(j.total || 0) || !(j.tx_responses || []).length) break;
  }
  return all.filter((t) => Number(t.code) === 0 && Number(t.height) >= FROM && (!TO || Number(t.height) <= TO));
}
// The EVM calls a native transaction made through MsgCrossVMCall, decoded.
function calls(t) {
  const executed = new Set((t.events || []).filter((e) => e.type === "crossvm_response" && e.attributes.some((a) => a.key === "status" && a.value === "executed")).map((e) => e.attributes.find((a) => a.key === "msg_index")?.value));
  return (t.tx?.body?.messages || []).flatMap((m, i) => {
    if (m["@type"] !== "/qorechain.crossvm.v1.MsgCrossVMCall" || !executed.has(String(i))) return [];
    const target = getAddress(m.target_contract);
    const data = "0x" + Buffer.from(m.payload, "base64").toString("hex");
    const iface = target === ESCROW ? escrowAbi : target === getAddress(FEST) ? tokenAbi : null;
    try {
      const call = iface?.parseTransaction({ data });
      return call ? [{ sender: m.sender, target, name: call.name, args: call.args }] : [];
    } catch {
      return [];
    }
  });
}
const at = (t) => ({ hash: t.txhash, height: Number(t.height), time: t.timestamp });
const crossVm = (target, sender) =>
  search("crossvm_request.target_contract='" + target + "' AND crossvm_request.sender='" + sender + "'");

const org = qorAddress(ORGANISER);
const payments = [];
for (const t of await crossVm(ESCROW, org))
  for (const c of calls(t).filter((c) => c.name === "fund"))
    payments.push({
      reference: null,
      id: keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [ORGANISER, c.args[0]])),
      amountFusd: Number(c.args[1]) / 1e6,
      funded: { ...at(t), how: "cross-VM, hybrid ML-DSA-87" },
    });

for (const p of payments) {
  p.reference = p.id.slice(2, 10).toUpperCase();
  const record = await escrow.payments(p.id);
  p.state = ["missing", "funded", "collected", "refunded"][Number(record.state)];
  // Uncollected money can only go back to the sender, and only after this.
  p.expires = new Date(Number(record.expiry) * 1000).toISOString();
  if (p.state !== "collected") continue;
  const wallet = getAddress(record.recipient);
  const account = qorAddress(wallet);
  p.wallet = { evm: wallet, native: account };
  // A Clainova wallet claims through cross-VM; a QoreX account on the EVM lane.
  const viaCrossVm = (await crossVm(ESCROW, account)).find((t) => calls(t).some((c) => c.name === "claim" && c.args[0] === p.id));
  if (viaCrossVm) p.collected = { ...at(viaCrossVm), how: "cross-VM, hybrid ML-DSA-87, no EVM window" };
  else {
    const [log] = await escrow.queryFilter(escrow.filters.Collected(p.id), FROM);
    const block = log && (await rpc.getBlock(log.blockNumber));
    if (log) p.collected = { hash: log.transactionHash, height: log.blockNumber, time: new Date(block.timestamp * 1000).toISOString(), how: "EVM lane inside a one-transaction window" };
  }
  // New wallet: nothing was ever signed by it before this payment was funded.
  const [first] = await search("message.sender='" + account + "'").catch(() => []);
  const firstHeight = first ? Number(first.height) : p.collected?.height;
  p.newWallet = firstHeight > p.funded.height;
  p.walletFirstTx = first ? at(first) : null;
  if (p.collected)
    p.secondsFundedToCollected = Math.round((Date.parse(p.collected.time) - Date.parse(p.funded.time)) / 1000);
  const spend = (await crossVm(getAddress(FEST), account))
    .filter((t) => Number(t.height) > (p.collected?.height || 0))
    .flatMap((t) => calls(t).filter((c) => c.name === "transfer").map((c) => ({ ...at(t), to: getAddress(c.args[0]), amountFusd: Number(c.args[1]) / 1e6 })))[0];
  p.spent = spend || null;
}

const notesFile = process.env.PILOT_NOTES || ".data/pilot-notes.json";
const notes = fs.existsSync(notesFile) ? JSON.parse(fs.readFileSync(notesFile, "utf8")) : {};
for (const p of payments) {
  const n = notes[p.reference];
  p.tester = n?.consent ? { label: n.label, device: n.device, unaided: n.unaided, stuckAt: n.stuckAt || null, quote: n.quote || null } : null;
}

const collected = payments.filter((p) => p.collected);
const times = collected.map((p) => p.secondsFundedToCollected).sort((a, b) => a - b);
const summary = {
  funded: payments.length,
  collected: collected.length,
  collectedByNewWallets: collected.filter((p) => p.newWallet).length,
  spentAfterwards: payments.filter((p) => p.spent).length,
  notCollected: payments.filter((p) => p.state === "funded").length,
  refunded: payments.filter((p) => p.state === "refunded").length,
  medianSecondsFundedToCollected: times.length
    ? Math.round((times[Math.floor((times.length - 1) / 2)] + times[Math.ceil((times.length - 1) / 2)]) / 2)
    : null,
  unaidedPerTesters: payments.filter((p) => p.tester?.unaided).length,
  withTesterNotes: payments.filter((p) => p.tester).length,
};
const out = {
  network: "qorechain-diana",
  escrow: ESCROW,
  organiser: ORGANISER,
  fromHeight: FROM,
  toHeight: TO || Math.max(FROM, ...payments.flatMap((p) => [p.funded.height, p.collected?.height || 0, p.spent?.height || 0])),
  built: "From Diana's own records by scripts/pilot-report.mjs; re-check with --check. No phone numbers.",
  summary,
  payments,
};
rpc.destroy();
if (check) {
  const strip = (o) => JSON.stringify({ ...o, payments: o.payments.map(({ tester, ...p }) => p), summary: { ...o.summary, unaidedPerTesters: 0, withTesterNotes: 0 } });
  const same = strip({ ...out, toHeight: saved.toHeight }) === strip(saved);
  console.log(same ? "Pilot record matches Diana: " + JSON.stringify(summary) : "MISMATCH: " + OUT + " differs from what Diana shows now.");
  process.exitCode = same ? 0 : 1;
} else {
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log("Wrote " + OUT + ": " + JSON.stringify(summary));
}
