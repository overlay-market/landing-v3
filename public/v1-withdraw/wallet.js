// Wallet discovery with EIP-6963: several wallet extensions can be installed at once and all of them may
// inject window.ethereum, so the page asks each wallet to announce itself and lets the user pick.
export const BSC_TESTNET = {
  chainId: "0x61",
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: ["https://data-seed-prebsc-1-s1.bnbchain.org:8545"],
  blockExplorerUrls: ["https://testnet.bscscan.com"],
};

/** the private mainnet-fork simulation (?net=sim): chain id 31337, never 56, so a signature made here can never be valid on BNB Chain */
export const simChain = (rpc) => ({ chainId: "0x7a69", chainName: "Overlay simulation", nativeCurrency: { name: "BNB (fake)", symbol: "BNB", decimals: 18 }, rpcUrls: [rpc] });

/** listen for announcements and ask wallets to announce; calls onChange(list) each time the list grows */
export function discover(win, onChange) {
  const found = new Map();
  win.addEventListener("eip6963:announceProvider", (e) => {
    const d = e.detail;
    if (!d || !d.info || !d.provider) return;
    found.set(d.info.uuid || d.info.rdns, d);
    onChange([...found.values()]);
  });
  win.dispatchEvent(new Event("eip6963:requestProvider"));
  return found;
}

/** which discovered wallet to use: the remembered one, then MetaMask, then the only one; null = ask the user */
export function choose(list, rememberedRdns) {
  if (!list.length) return null;
  const by = (r) => list.find((d) => d.info.rdns === r);
  return by(rememberedRdns) || by("io.metamask") || (list.length === 1 ? list[0] : null);
}

/** fall back to window.ethereum only when no wallet announced itself (an old wallet without EIP-6963) */
export function legacyProvider(win) {
  return win.ethereum ? { info: { name: "Browser wallet", rdns: "legacy", uuid: "legacy" }, provider: win.ethereum } : null;
}

/** make the wallet use BSC testnet: switch, or add the chain when it does not know it */
export async function ensureChain(provider, chain = BSC_TESTNET) {
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chain.chainId }] });
  } catch (e) {
    if (e && (e.code === 4902 || /Unrecognized chain|not been added/i.test(e.message || ""))) {
      await provider.request({ method: "wallet_addEthereumChain", params: [chain] });
    } else {
      throw e;
    }
  }
}
