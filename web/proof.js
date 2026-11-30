import { Contract, Interface, JsonRpcProvider, Wallet, decodeBase64, getBytes, hexlify, keccak256 } from "ethers";
import { qorAddress } from "./native.js";
import { wasmVerify } from "./wasm-verify.js";
// Asks Diana's post-quantum precompiles about one collected payment, from the
// visitor's own browser. Every call is read-only.
const RPC = "https://evm-testnet.qore.host";
const claimV3 = new Interface(["function claim(bytes32 id,uint64 deadline,bytes signature)"]);
const claimV4 = new Interface(["function claim(bytes32 id,uint64 deadline,bytes32 secret,bytes[] attestations,bytes recipientSignature)"]);
export async function askDiana(cfg, api, hash) {
  const rpc = new JsonRpcProvider(RPC, 9800, { staticNetwork: true });
  const v4 = (cfg.version || 3) >= 4,
    claimAbi = v4 ? claimV4 : claimV3;
  try {
    const escrow = new Contract(
      cfg.contract,
      [
        v4 ? "function verifierKey(uint256) view returns(bytes)" : "function verifierKey() view returns(bytes)",
        "function message(bytes32,address,uint64) view returns(bytes)",
        "function recipientMessage(bytes32,address,uint64) view returns(bytes)",
        v4
          ? "function payments(bytes32) view returns(address,uint64,uint8,uint128,address,bytes32)"
          : "function payments(bytes32) view returns(address,uint64,uint8,uint128,address)",
      ],
      rpc,
    );
    const verify = new Contract(
      "0x0000000000000000000000000000000000000a01",
      ["function pqcVerify(bytes,bytes,bytes) view returns(bool)"],
      rpc,
    );
    const registry = new Contract(
      "0x0000000000000000000000000000000000000a02",
      ["function pqcKeyStatus(address) view returns(bool,uint8,bytes,bool)"],
      rpc,
    );
    // A cross-VM claim is a native transaction (its hash has no 0x); the claim
    // call is the payload of its MsgCrossVMCall, and the payer is the escrow's
    // recorded recipient. An older claim is an EVM transaction.
    let tx;
    if (hash.startsWith("0x")) tx = await rpc.getTransaction(hash);
    else {
      const { tx: signed } = await api("/api/native/receipt/" + hash);
      const call = (signed?.body?.messages || []).find(
        (m) => m["@type"] === "/qorechain.crossvm.v1.MsgCrossVMCall",
      );
      const data = hexlify(decodeBase64(call.payload));
      const [claimId] = claimAbi.decodeFunctionData("claim", data);
      tx = { data, from: (await escrow.payments(claimId))[4] };
    }
    const decoded = claimAbi.decodeFunctionData("claim", tx.data);
    const [id, deadline] = decoded;
    const signature = v4 ? decoded[3][0] : decoded[2];
    const stranger = Wallet.createRandom().address;
    const changed = getBytes(signature);
    changed[changed.length >> 1] ^= 1;
    const [key, mine, other] = await Promise.all([
      v4 ? escrow.verifierKey(0) : escrow.verifierKey(),
      escrow.message(id, tx.from, deadline),
      escrow.message(id, stranger, deadline),
    ]);
    const [valid, tampered, redirected, owner, unknown, window, block] = await Promise.all([
      verify.pqcVerify(key, signature, mine),
      verify.pqcVerify(key, hexlify(changed), mine),
      verify.pqcVerify(key, signature, other),
      registry.pqcKeyStatus(tx.from),
      registry.pqcKeyStatus(stranger),
      api("/api/native/window/" + qorAddress(tx.from)),
      rpc.getBlockNumber(),
    ]);
    const proven = (k) => k[0] && k[1] === 1n && k[3];
    const answer = (value) => (value ? "Accepted" : "Refused");
    // V4 also checks the wallet's own signature and the link secret.
    let extra = [];
    if (v4) {
      const mine4 = decoded[4];
      const bent = getBytes(mine4);
      bent[bent.length >> 1] ^= 1;
      const [sentence, payment] = await Promise.all([escrow.recipientMessage(id, tx.from, deadline), escrow.payments(id)]);
      const [own, ownBent] = await Promise.all([
        verify.pqcVerify(owner[2], mine4, sentence),
        verify.pqcVerify(owner[2], hexlify(bent), sentence),
      ]);
      const secretOk = keccak256(decoded[2]) === payment[5];
      // A second, independent FIPS 204 implementation (Rust, compiled to
      // WebAssembly) checks both signatures again, here in the browser.
      const [ownHere, releaseHere] = await Promise.all([
        wasmVerify(getBytes(owner[2]), getBytes(sentence), getBytes(mine4)),
        wasmVerify(getBytes(key), getBytes(mine), getBytes(signature)),
      ]).catch(() => [null, null]);
      const here = ownHere === null ? "Unavailable in this browser" : ownHere && releaseHere ? "Both signatures valid" : "Refused";
      extra = [
        ["Checked again in your browser (Rust, WebAssembly)", here, ownHere !== false && releaseHere !== false],
        ["The recipient’s own signature", answer(own), own],
        ["The same, one bit changed", answer(ownBent), !ownBent],
        ["The link secret", secretOk ? "Matches the commitment" : "Does not match", secretOk],
      ];
    }
    return {
      block,
      rows: [
        ...extra,
        ["The signature that released this payment", answer(valid), valid],
        ["The same signature, one bit changed", answer(tampered), !tampered],
        ["The same signature, another wallet", answer(redirected), !redirected],
        ["This wallet’s ML-DSA-87 key", proven(owner) ? "Registered and proven" : "Missing", proven(owner)],
        ["A wallet without one", proven(unknown) ? "Accepted" : "Refused", !proven(unknown)],
        [
          "This wallet’s EVM window",
          !window.found ? "Never opened" : window.live ? "Open" : "Closed",
          true,
        ],
      ],
    };
  } finally {
    rpc.destroy();
  }
}
