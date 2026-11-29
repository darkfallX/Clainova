// Reproducible-build check: the code at a deployed escrow equals the code this
// repository compiles, except the immutable slots that hold the token address.
//   node scripts/verify-deployment.mjs <address> [V3|V4]
import { JsonRpcProvider, Contract, getAddress, keccak256 } from "ethers";
import { compile } from "./compile.mjs";
import { FEST } from "../server/common.mjs";

const address = getAddress(process.argv[2] || "");
const name = { V3: "ClainovaClaimsV3", V4: "ClainovaClaimsV4" }[(process.argv[3] || "V4").toUpperCase()];
if (!name) throw Error("Give V3 or V4.");
const rpc = new JsonRpcProvider("https://evm-testnet.qore.host", 9800, { staticNetwork: true });
try {
  const built = compile(["contracts/" + name + ".sol"])[name];
  const compiled = built.evm.deployedBytecode.object.toLowerCase();
  const deployed = (await rpc.getCode(address)).slice(2).toLowerCase();
  const token = (await new Contract(address, ["function token() view returns(address)"], rpc).token()).toLowerCase();
  if (token !== FEST.toLowerCase()) throw Error("The escrow holds another token: " + token);
  // Immutables are zero in compiled runtime code and the token address once deployed.
  const word = "0".repeat(24) + token.slice(2);
  const masked = deployed.replaceAll(word, "0".repeat(64));
  const slots = deployed.split(word).length - 1;
  const same = masked === compiled;
  console.log(
    JSON.stringify({
      address,
      contract: name,
      runtimeBytes: deployed.length / 2,
      tokenSlots: slots,
      deployedKeccak256: keccak256("0x" + deployed),
      compiledKeccak256: keccak256("0x" + compiled),
      identicalExceptToken: same,
    }),
  );
  process.exitCode = same && slots > 0 ? 0 : 1;
} finally {
  rpc.destroy();
}
