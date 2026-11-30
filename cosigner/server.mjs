// The second V5 verifier key, on its own host. ClainovaClaimsV5 needs two
// ML-DSA-87 attestations for every claim: the main server's (Rust verifier)
// and this one. Run here, a leak or a bug on the main host does not expose
// both keys, and the main host cannot have this key sign whatever it likes:
// before signing, this service reads Diana itself and checks that
//   - the request names the one escrow and chain it serves;
//   - the payment is open, not expired, and its deadline is near and inside it;
//   - the phone commitment in the request is the one stored with the payment;
//   - the wallet has an active, possession-proven ML-DSA-87 key on QoreChain;
//   - the volume stays under its caps (per payment and per hour).
// It builds the signed bytes itself, never taking them from the caller, and
// publishes every signature it makes at GET /log, so anyone can compare its
// attestations with the payments they were for.
//
// What it does not stop: a main host that is fully taken over can still send
// a correct-looking request for an unclaimed payment to a wallet of its own.
// The claim then also needs the link secret and the wallet's own signature,
// which the escrow checks; this service makes such an attack visible in /log.
//
//   COSIGNER_SEED   hex, 32 bytes: the ML-DSA-87 seed (VERIFIER_SEED_2)
//   COSIGNER_TOKEN  the bearer token the main server presents
//   ESCROW_ADDRESS  the V5 escrow on Diana
//   PORT            default 8081
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { Contract, JsonRpcProvider, getAddress, getBytes, hexlify } from "ethers";
import { mldsa87 } from "@qorechain/pqc";
import { message } from "../server/common.mjs";

export const LIMITS = { perHour: 120, perPaymentPerHour: 8, deadlineAhead: 900 };
const PAYMENTS =
  "function payments(bytes32) view returns (address sender,uint64 expiry,uint8 state,uint128 amount,uint128 paid,address recipient,uint64 vestStart,uint32 vestSeconds,address payTo,address asset,bytes32 secretCommit,bytes32 phoneCommit)";

/** The checks and the signing, without HTTP, so tests can drive them. */
export function createCosigner({ seed, escrow: escrowAddress, rpc, chainId = 9800, clock = () => Math.floor(Date.now() / 1000), reads }) {
  const pair = mldsa87.keygen(getBytes(seed));
  const contract = getAddress(escrowAddress);
  const chain =
    reads ||
    (() => {
      const escrow = new Contract(contract, [PAYMENTS], rpc);
      const registry = new Contract("0x0000000000000000000000000000000000000a02", ["function pqcKeyStatus(address) view returns(bool,uint8,bytes,bool)"], rpc);
      return {
        payment: (id) => escrow.payments(id),
        keyStatus: async (a) => {
          const [active, algorithm, , proven] = await registry.pqcKeyStatus(a);
          return { active, algorithm: Number(algorithm), proven };
        },
      };
    })();
  const log = [];
  const recent = [];
  const refuse = (why, status = 409) => {
    throw Object.assign(Error(why), { status });
  };

  return {
    publicKey: hexlify(pair.publicKey),
    log: () => log.slice(0, 200),
    async attest(body) {
      const now = clock();
      if (Number(body.chainId) !== chainId || getAddress(body.contract || "0x0000000000000000000000000000000000000000") !== contract) refuse("Wrong escrow or chain.");
      if (!/^0x[0-9a-f]{64}$/i.test(body.id || "") || !/^0x[0-9a-f]{64}$/i.test(body.phoneCommit || "")) refuse("A payment id and phone commitment are required.", 400);
      const id = body.id.toLowerCase();
      const wallet = getAddress(body.destination);
      const deadline = Number(body.deadline);
      if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > now + LIMITS.deadlineAhead) refuse("The deadline must be within the next 15 minutes.");
      // Volume first, so a flood is refused before it costs Diana reads.
      while (recent.length && recent[0].at < now - 3600) recent.shift();
      if (recent.length >= LIMITS.perHour) refuse("Hourly limit reached.", 429);
      if (recent.filter((r) => r.id === id).length >= LIMITS.perPaymentPerHour) refuse("Too many attestations for this payment this hour.", 429);
      const p = await chain.payment(id);
      if (Number(p.state) !== 1) refuse("The payment is not open on Diana.");
      if (Number(p.expiry) <= now || deadline > Number(p.expiry)) refuse("The payment has expired or the deadline is past it.");
      if (String(p.phoneCommit).toLowerCase() !== body.phoneCommit.toLowerCase()) refuse("The phone commitment differs from the one stored with the payment.");
      const key = await chain.keyStatus(wallet);
      if (!(key.active && key.algorithm === 1 && key.proven)) refuse("The wallet has no possession-proven ML-DSA-87 key on QoreChain.");
      const signed = message(chainId, contract, id, wallet, deadline, 5, p.phoneCommit);
      const signature = hexlify(mldsa87.sign(pair.secretKey, getBytes(signed)));
      recent.push({ at: now, id });
      log.unshift({ at: now, id, wallet, deadline, phoneCommit: p.phoneCommit, amount: String(p.amount), asset: p.asset });
      log.length = Math.min(log.length, 1000);
      return { message: signed, signature };
    },
  };
}

function serve() {
  const env = process.env;
  const seed = env.COSIGNER_SEED || env.VERIFIER_SEED_2;
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(seed || "") || !env.COSIGNER_TOKEN || !env.ESCROW_ADDRESS) throw Error("Set COSIGNER_SEED, COSIGNER_TOKEN and ESCROW_ADDRESS.");
  const rpc = new JsonRpcProvider(env.RPC_URL || "https://evm-testnet.qore.host", 9800, { staticNetwork: true });
  const cosigner = createCosigner({ seed: seed.startsWith("0x") ? seed : "0x" + seed, escrow: env.ESCROW_ADDRESS, rpc });
  delete env.COSIGNER_SEED;
  delete env.VERIFIER_SEED_2;
  const token = Buffer.from(env.COSIGNER_TOKEN);
  const authorised = (req) => {
    const got = Buffer.from(String(req.headers.authorization || "").replace(/^Bearer /, ""));
    return got.length === token.length && timingSafeEqual(got, token);
  };
  const started = new Date().toISOString();
  http
    .createServer(async (req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" });
        res.end(JSON.stringify(body));
      };
      try {
        const path = new URL(req.url, "http://x").pathname;
        if (req.method === "GET" && path === "/health") return send(200, { ok: true, upSince: started, escrow: getAddress(env.ESCROW_ADDRESS), publicKey: cosigner.publicKey.slice(0, 18) + "…" });
        if (req.method === "GET" && path === "/key") return send(200, { publicKey: cosigner.publicKey });
        if (req.method === "GET" && path === "/log") return send(200, { since: started, attestations: cosigner.log(), limits: LIMITS });
        if (req.method === "POST" && path === "/attest") {
          if (!authorised(req)) return send(401, { error: "Unauthorised." });
          let raw = "";
          for await (const chunk of req) if ((raw += chunk).length > 4096) return send(413, { error: "Too large." });
          return send(200, await cosigner.attest(JSON.parse(raw)));
        }
        send(404, { error: "Not found." });
      } catch (err) {
        send(err.status || 500, { error: err.status ? err.message : "The cosigner failed." });
      }
    })
    .listen(Number(env.PORT || 8081), "0.0.0.0", () => console.log("Cosigner for " + env.ESCROW_ADDRESS + " on port " + (env.PORT || 8081) + ", key " + cosigner.publicKey.slice(0, 18) + "…"));
}
if (import.meta.url === "file://" + process.argv[1]?.replace(/\\/g, "/") || process.argv[1]?.endsWith("cosigner/server.mjs") || process.argv[1]?.endsWith("cosigner\\server.mjs")) serve();
