// Real FIPS-204 ML-DSA-87 for the Foundry suite, called through vm.ffi.
// Keys come from 32-byte seeds, so tests are repeatable. Output is hex for forge.
//   key <seed>                               the public key
//   sign <seed> <message> [<seed> <message>] one or two signatures, ABI-encoded
//   verify <key> <signature> <message>       abi.encode(bool)
import { mldsa87 } from "@qorechain/pqc";

const bytes = (hex) => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ""), "hex"));
const hex = (b) => Buffer.from(b).toString("hex");
const word = (n) => n.toString(16).padStart(64, "0");
const pad = (h) => h + "0".repeat((64 - (h.length % 64)) % 64);
const [command, ...args] = process.argv.slice(2);

if (command === "key") {
  process.stdout.write("0x" + hex(mldsa87.keygen(bytes(args[0])).publicKey));
} else if (command === "sign") {
  const sigs = [];
  for (let i = 0; i < args.length; i += 2) sigs.push(hex(mldsa87.sign(mldsa87.keygen(bytes(args[i])).secretKey, bytes(args[i + 1]))));
  if (sigs.length === 1) {
    process.stdout.write("0x" + sigs[0]);
  } else {
    // abi.encode(bytes, bytes)
    const head = [word(64), word(64 + 32 + pad(sigs[0]).length / 2)];
    const tail = sigs.map((s) => word(s.length / 2) + pad(s));
    process.stdout.write("0x" + head.join("") + tail.join(""));
  }
} else if (command === "verify") {
  const ok = mldsa87.verify(bytes(args[0]), bytes(args[2]), bytes(args[1]));
  process.stdout.write("0x" + word(ok ? 1 : 0));
} else {
  throw Error("Use key, sign or verify.");
}
