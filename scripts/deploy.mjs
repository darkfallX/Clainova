import fs from "node:fs";
import { ContractFactory, Wallet, JsonRpcProvider } from "ethers";
import { authority, TEST_RPC } from "../server/network.mjs";
import { FEST } from "../server/common.mjs";
// Deploys ClainovaClaimsV4 with one verifier (threshold 1); the guardian can
// later install up to three with a higher threshold. The guardian's public key
// comes from the seed file that scripts/guardian.mjs keeps on the operator's
// machine, never from the host. Diana's RPC refuses estimates above 5,000,000
// gas, so the limit is set by hand (GAS_LIMIT, default 8,000,000).
import { guardianKey } from "./guardian.mjs";
const { VERIFIER_SEED, DEPLOYER_PRIVATE_KEY } = process.env;
if (!/^[0-9a-f]{64}$/i.test(VERIFIER_SEED || "") || !DEPLOYER_PRIVATE_KEY)
  throw Error("Set VERIFIER_SEED and DEPLOYER_PRIVATE_KEY for Diana first.");
const guardian = guardianKey().publicKey;
const rpc = new JsonRpcProvider(process.env.RPC_URL || TEST_RPC);
if ((await rpc.getNetwork()).chainId !== 9800n)
  throw Error("Diana chain 9800 required.");
const { abi, bytecode } = JSON.parse(fs.readFileSync("dist/contract-v4.json"));
const factory = new ContractFactory(
  abi,
  bytecode,
  new Wallet(DEPLOYER_PRIVATE_KEY, rpc),
);
const instance = await factory.deploy(
  FEST,
  [authority(Buffer.from(VERIFIER_SEED, "hex")).publicKey],
  1,
  guardian,
  { gasLimit: BigInt(process.env.GAS_LIMIT || 8000000) },
);
await instance.waitForDeployment();
console.log("ESCROW_ADDRESS=" + (await instance.getAddress()));
console.log("Deployment transaction", instance.deploymentTransaction().hash);
