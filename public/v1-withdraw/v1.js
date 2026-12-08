// Overlay V1 collateral withdrawal (BSC mainnet). Pure logic only; the page (app.js) does the chain reads and sends.
// The 12 legacy V1 markets are shut down by the team Safe. After that a holder takes the remaining collateral back with the market's
// emergencyWithdraw (no profit, no loss). Every position in v1-snapshot.json was opened through the Shiva router, so the market sees
// Shiva as the owner and the holder withdraws through Shiva.emergencyWithdraw(market, positionId, rewardsTo).
export const V1 = {
  chainId: 56,
  shiva: "0xeB497c228F130BD91E7F13f81c312243961d894A",
  factory: "0xC35093f76fF3D31Af27A893CDcec585F1899eE54", // the V1 factory: it emits EmergencyShutdown(user, market)
  ovl: "0x1F34c87ded863Fe3A3Cd76FAc8adA9608137C8c3",
  rpc: "https://bsc-dataseed.binance.org",
};
export const BSC_MAINNET = {
  chainId: "0x38",
  chainName: "BNB Smart Chain",
  nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: ["https://bsc-dataseed.binance.org"],
  blockExplorerUrls: ["https://bscscan.com"],
};
export const LBSC = "0xb777ef1b4581677a0c764bFBc33c568d00e97DfC"; // the V1 loan contract (proxy): loans(id).collateral is the USDT the holder deposited
export const V1_ABI = {
  lbsc: ["function loans(uint256) view returns (address borrower, uint48 createdAt, bool settled, uint256 collateral, uint256 debt)"],
  shiva: ["function positionOwners(address market, uint256 positionId) view returns (address)", "function emergencyWithdraw(address market, uint256 positionId, address rewardsTo)", "function loanIds(address market, uint256 positionId) view returns (uint256)"],
  market: ["function isShutdown() view returns (bool)", "function positions(bytes32) view returns (uint96 notionalInitial,uint96 debtInitial,int24 midTick,int24 entryTick,bool isLong,bool liquidated,uint240 oiShares,uint16 fractionRemaining)"],
};

/** the snapshot rows owned by this address (case-insensitive) */
export function forWallet(snapshot, account) {
  const a = String(account || "").toLowerCase();
  return (snapshot.positions || []).filter((p) => p.owner.toLowerCase() === a);
}

/** what the page tells the holder about one position, from what the chain says.
 *  c = { shutdown: bool, fraction: number (market's fractionRemaining, 0 = gone), owner: address that Shiva records }, account = the viewer */
export function status(c, account) {
  if (!c) return { code: "unknown", can: false, text: "Could not read this position. Try again in a moment." };
  if (!(c.fraction > 0)) return { code: "gone", can: false, text: "Nothing left to withdraw: this position is already closed or withdrawn." };
  if (!c.shutdown) return { code: "live", can: false, text: "This market is not shut down yet. You can withdraw once the team shuts it down." };
  if (!account) return { code: "connect", can: false, text: "Connect the wallet that opened this position to withdraw." };
  if (String(c.owner).toLowerCase() !== String(account).toLowerCase()) return { code: "notyours", can: false, text: "This position belongs to another wallet." };
  return { code: "ready", can: true, text: "Ready to withdraw." };
}

/** The landing banner ("Had a position on Overlay V1?") has NO date in any config. It is on while any of the V1 markets is not shut down, and for 7 days after the
 *  LAST one was shut down. `shut` is each market's `isShutdown()`, `times` the unix time of its EmergencyShutdown (null if unknown), `now` in seconds.
 *  Anything unreadable or unknown stays ON: the way to the money is never hidden on a guess. */
export const BANNER_DAYS_AFTER = 7;
export function bannerState(x) {
  if (!x || !Array.isArray(x.shut) || x.shut.length === 0) return true;
  if (x.shut.some((s) => !s)) return true;
  if (x.times.some((t) => t == null)) return true;
  const last = Math.max(...x.times);
  return x.now <= last + BANNER_DAYS_AFTER * 86400;
}

/** the #/v1 page is never switched off by a date: it stays for as long as any snapshot position is still open; this is the one line it shows when none is */
export function v1PageNote(x) {
  return x.openCount > 0 ? "" : "Nothing left to withdraw: all the V1 positions recorded in the snapshot have been withdrawn or closed.";
}

/** how a position pays out. Shiva positions funded by an LBSC loan (loanIds != 0) send the market's OVL back to the loan and pay the
 *  holder the loan's USDT; the others are paid in OVL directly. (Fork run: 18 of the 24 snapshot positions are loan-backed.) */
export function payout(c) {
  if (!c) return { kind: "unknown", text: "" };
  return c.loan > 0 ? { kind: "usdt", text: "USDT" } : { kind: "ovl", text: "OVL" };
}

/** totals for the header: approximate OVL still held in open positions of this wallet, by status */
export function summary(rows) {
  let n = 0, ready = 0, ovl = 0, loans = 0;
  for (const r of rows) {
    if (r.st.code === "gone") continue;
    n++;
    if (r.c && r.c.loan > 0) loans++; else ovl += r.p.collateral; // loan-backed positions are paid in USDT, not OVL
    if (r.st.can) ready++;
  }
  return { open: n, ready, ovl, loans };
}
