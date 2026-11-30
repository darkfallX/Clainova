// "Same key, two chains" on /try/steal. Bait wallet 1's published secp256k1
// key is the same account on Ethereum's Sepolia testnet and on QoreChain's
// Diana: one key, one 0x address. Each round signs a transaction with that key
// alone on both chains.
//   On Sepolia it sends 0 ETH from the account to itself. Ethereum accepts it:
//   whoever holds the key is the account, so a thief could have sent anything.
//   Nothing moves; it costs a little test ETH in gas.
//   On Diana the same key is refused (server/bait.mjs does that part): the
//   account's registered ML-DSA-87 key must sign too.
// It does nothing until the Sepolia address holds test ETH for gas.
import { JsonRpcProvider, Wallet, formatEther } from "ethers";

export const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
export const SEPOLIA_TX = "https://sepolia.etherscan.io/tx/";

export function createSameKey({ privateKey, rpcUrl = SEPOLIA_RPC, provider, clock = () => Math.floor(Date.now() / 1000) }) {
  const rpc = provider || new JsonRpcProvider(rpcUrl, 11155111, { staticNetwork: true });
  const wallet = new Wallet(privateKey, rpc);
  return {
    address: wallet.address,
    /** One attempt: { chain, accepted, hash, block, balance } or { skipped } when unfunded. */
    async round() {
      const balance = await rpc.getBalance(wallet.address);
      const fee = await rpc.getFeeData();
      const gasPrice = fee.maxFeePerGas || fee.gasPrice || 0n;
      if (balance < 21000n * gasPrice * 2n) return { chain: "Ethereum Sepolia", skipped: "No test ETH for gas yet", balance: formatEther(balance), at: clock() };
      try {
        const price = fee.maxFeePerGas
          ? { maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas ?? fee.maxFeePerGas }
          : { gasPrice: fee.gasPrice };
        const tx = await wallet.sendTransaction({ to: wallet.address, value: 0n, gasLimit: 21000n, chainId: 11155111n, ...price });
        const receipt = await tx.wait(1, 120000);
        return {
          chain: "Ethereum Sepolia",
          accepted: receipt?.status === 1,
          hash: tx.hash,
          block: receipt?.blockNumber ?? null,
          balance: formatEther(await rpc.getBalance(wallet.address)),
          at: clock(),
        };
      } catch (err) {
        return { chain: "Ethereum Sepolia", accepted: false, reason: String(err.shortMessage || err.message).slice(0, 160), at: clock() };
      }
    },
  };
}
