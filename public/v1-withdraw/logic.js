// V1 withdraw page: the pure parts (tested in logic.test.js). No DOM, no network.
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); // the same as the main page's esc()

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // keccak("Transfer(address,address,uint256)")
const pad = (a) => "0x" + "0".repeat(24) + String(a).toLowerCase().replace(/^0x/, "");

/** what a mined withdrawal paid to `wallet`, from the receipt's ERC-20 Transfer logs: {ovl, usdt} in whole tokens (both have 18 decimals) */
export function receivedFrom(receipt, wallet, tokens) {
  const out = { ovl: 0n, usdt: 0n };
  for (const l of (receipt && receipt.logs) || []) {
    if (!l.topics || l.topics[0] !== TRANSFER || l.topics.length < 3) continue;
    if (String(l.topics[2]).toLowerCase() !== pad(wallet)) continue;
    const a = String(l.address).toLowerCase();
    if (a === tokens.ovl.toLowerCase()) out.ovl += BigInt(l.data);
    else if (a === tokens.usdt.toLowerCase()) out.usdt += BigInt(l.data);
  }
  return out;
}
const fmt = (wei) => (Number(wei / 10n ** 12n) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 4 });

/** the sentence shown after the transaction is mined (plain words) */
export function resultText(receipt, wallet, tokens) {
  if (receipt && receipt.status === 0) return { ok: false, text: "The withdrawal failed on chain. Nothing was paid out and the gas was spent. Reload the page: the position may already have been withdrawn." };
  const r = receivedFrom(receipt, wallet, tokens);
  const parts = [];
  if (r.ovl > 0n) parts.push(`${fmt(r.ovl)} OVL`);
  if (r.usdt > 0n) parts.push(`${fmt(r.usdt)} USDT`);
  return { ok: true, text: parts.length ? `Done. ${parts.join(" and ")} ${parts.length > 1 ? "were" : "was"} sent to your wallet.` : "The transaction was mined, but no OVL or USDT came to your wallet. Check the transaction on BscScan before you try again." };
}

/** reads can use a local node only when the page itself is served from this machine (a link cannot point the page at another node) */
export function readRpc(search, hostname, def) {
  const local = hostname === "localhost" || hostname === "127.0.0.1";
  const q = new URLSearchParams(search).get("rpc");
  return local && q && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(q) ? q : def;
}

/** the snapshot rows that are this wallet's now: the live Shiva owner is the wallet (a position whose live owner is another address is not listed, even if the snapshot said so) */
export function mine(snapshot, live, account) {
  const a = String(account || "").toLowerCase();
  return (snapshot.positions || []).map((p, i) => ({ p, c: live[i] })).filter(({ p, c }) => (c && c.owner ? String(c.owner).toLowerCase() === a : p.owner.toLowerCase() === a));
}

/** plain words for whatever went wrong before or while sending. Never raw library text (it can be several KB and means nothing to a holder).
 *  `sent` = the transaction hash when the wallet already broadcast it. Returns { text, link? } */
export function friendlyError(e, sent) {
  const msg = String((e && (e.shortMessage || e.message)) || e || "");
  const data = String((e && (e.data || (e.info && e.info.error && e.info.error.data))) || "");
  if (sent) return { text: "Sent, but this page could not confirm it. Check the transaction on BscScan, then reload the list.", link: `https://bscscan.com/tx/${sent}` };
  if ((e && e.code === "ACTION_REJECTED") || /user rejected|user denied|rejected the request/i.test(msg)) return { text: "You declined the transaction in your wallet. Nothing was sent." };
  if (/70d645e3|NotPositionOwner|CALL_EXCEPTION|missing revert data|Pausable|EnforcedPause|cannot estimate gas/i.test(msg + " " + data + " " + String((e && e.code) || ""))) {
    return { text: "This position can't be withdrawn right now. It may already be withdrawn, or the withdrawal is paused. The list below is read again from the chain." };
  }
  if (/NETWORK_ERROR|TIMEOUT|SERVER_ERROR|could not coalesce|failed to fetch|network|timeout|403|429|5\d\d\b|ECONN/i.test(msg + " " + String((e && e.code) || ""))) return { text: "Network problem, try again." };
  if (/revert|paused/i.test(msg)) return { text: "This position can't be withdrawn right now. It may already be withdrawn, or the withdrawal is paused. The list below is read again from the chain." };
  return { text: "Something went wrong and nothing was sent. Try again." };
}

/** what a row says about the amount. Loan-backed positions (Shiva positions funded by an LBSC loan) are paid in USDT after the OVL repays the loan, so the OVL
 *  figure is NOT what arrives. The exact USDT is only known when the transaction is mined; the page then states it. */
export function amountText(p, c) {
  const ovl = Number(p.collateral);
  const fig = Number.isFinite(ovl) ? ovl.toFixed(4) : "?";
  if (c && c.loan > 0) return { head: "paid in USDT", note: `Recorded collateral ${fig} OVL. This position was funded by a loan: the OVL repays the loan first and you receive its USDT, often much less than the OVL figure. The exact amount is shown once it is paid.` };
  return { head: `${fig} OVL`, note: "" };
}

/** rows whose withdrawal is waiting for the chain (keyed market:id) show a "waiting" state and no button, whatever else re-renders the list */
export const rowKey = (p) => `${String(p.market).toLowerCase()}:${p.id}`;
