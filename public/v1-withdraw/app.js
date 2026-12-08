// Overlay V1 withdraw page: one job. Connect a wallet on BNB Chain, list this wallet's open V1 positions (snapshot list + a live check on chain), one button per
// position that calls Shiva.emergencyWithdraw(market, id, wallet), and a plain-word result once the transaction is mined. Nothing is sent before the user signs.
import { ethers } from "ethers"; // ./vendor/ethers.min.js (6.13.4), pinned by the import map in index.html
import { V1, BSC_MAINNET, V1_ABI, status as v1Status, payout as v1Payout, summary as v1Summary } from "./v1.js";
import { discover, choose, legacyProvider, ensureChain } from "./wallet.js";
import { waitSettled } from "./feel.js";
import { esc, resultText, readRpc, mine, friendlyError, amountText, rowKey } from "./logic.js";

const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const key = (id) => ethers.solidityPackedKeccak256(["address", "uint256"], [V1.shiva, id]);
const TOKENS = { ovl: V1.ovl, usdt: "0x55d398326f99059fF775485246999027B3197955" };
const rpc = readRpc(location.search, location.hostname, V1.rpc);
const ro = new ethers.JsonRpcProvider(rpc, ethers.Network.from(V1.chainId), { staticNetwork: true, cacheTimeout: -1 });
let wallet = null, account = null, snap = null;
const pending = new Set(); // rows (market:id) whose withdrawal was sent or is being signed: no button on them until the chain answers

const say = (text, cls = "", link = "") => { // textContent only (no HTML); an optional BscScan link is built as an element
  const r = $("result"); r.textContent = text; r.className = cls;
  if (link) { r.appendChild(document.createTextNode("\n")); const a = document.createElement("a"); a.href = link; a.target = "_blank"; a.rel = "noopener"; a.textContent = link; r.appendChild(a); }
};

async function read(p) { // what the chain says about one snapshot position
  try {
    const m = new ethers.Contract(p.market, V1_ABI.market, ro), sh = new ethers.Contract(V1.shiva, V1_ABI.shiva, ro);
    const [shutdown, pos, owner, loan] = await Promise.all([m.isShutdown(), m.positions(key(p.id)), sh.positionOwners(p.market, p.id), sh.loanIds(p.market, p.id)]);
    return { shutdown, fraction: Number(pos.fractionRemaining), owner, loan: Number(loan) };
  } catch (e) { return null; }
}

async function show() {
  const list = $("list");
  if (!snap) { list.textContent = "The list of V1 positions is not available right now."; return; }
  list.textContent = "Reading the chain…";
  const live = await Promise.all(snap.positions.map(read));
  const rows = mine(snap, live, account).map(({ p, c }) => ({ p, c, st: v1Status(c, account) }));
  if (!rows.length) { list.textContent = `No open V1 positions were recorded for ${short(account)}. If you think you had one, check that you connected the wallet that opened it.`; return; }
  const sm = v1Summary(rows);
  list.innerHTML = `<div><b>${sm.open}</b> open position${sm.open === 1 ? "" : "s"}; <b>${sm.ready}</b> ready to withdraw.</div>
    <div class="tablewrap"><table><thead><tr><th>Market</th><th>Side</th><th>Amount</th><th>Paid back as</th><th>Status</th><th></th></tr></thead><tbody>` +
    rows.map((r, i) => { const am = amountText(r.p, r.c), busy = pending.has(rowKey(r.p)); return `<tr><td><a href="https://bscscan.com/address/${esc(r.p.market)}" target="_blank" rel="noopener">${esc(short(r.p.market))}</a> #${esc(r.p.id)}</td><td>${r.p.isLong ? "Long" : "Short"}</td><td>${esc(am.head)}${am.note ? `<div class="muted small">${esc(am.note)}</div>` : ""}</td><td>${esc(v1Payout(r.c).text)}</td><td>${esc(busy ? "Waiting for the chain…" : r.st.text)}</td><td>${r.st.can && !busy ? `<button data-i="${i}">Withdraw</button>` : ""}</td></tr>`; }).join("") +
    `</tbody></table></div>`;
  list.querySelectorAll("button[data-i]").forEach((b) => (b.onclick = () => withdraw(rows[Number(b.dataset.i)], b)));
}

async function withdraw(r, btn) {
  const k = rowKey(r.p);
  if (pending.has(k)) return; // a second tap on the same row does nothing
  pending.add(k);
  btn.disabled = true;
  let hash = "";
  try {
    const browser = new ethers.BrowserProvider(wallet.provider, "any");
    if ((await browser.getNetwork()).chainId !== BigInt(V1.chainId)) {
      await ensureChain(wallet.provider, BSC_MAINNET);
      say("Your wallet is now on BNB Chain. Press Withdraw again.", "ok");
      return;
    }
    const signer = await browser.getSigner();
    const tx = await new ethers.Contract(V1.shiva, V1_ABI.shiva, signer).emergencyWithdraw(r.p.market, r.p.id, account);
    hash = tx.hash;
    await show(); // this row now shows "Waiting for the chain…" and keeps no button, even if another row's tap re-renders the list
    say(`Sent. Waiting for the block…\n${tx.hash}`);
    const receipt = await waitSettled(tx, 1);
    const res = resultText(receipt, account, TOKENS);
    say(`${res.text}\n${tx.hash}`, res.ok ? "ok" : "err");
  } catch (e) {
    const f = friendlyError(e, hash || (e && e.sentHash) || "");
    say(f.text, "err", f.link || "");
  } finally {
    pending.delete(k);
    btn.disabled = false;
    await show();
  }
}

async function connect() {
  const found = discover(window, () => {});
  await new Promise((r) => setTimeout(r, 150)); // wallets announce right after the request
  const list = [...found.values()];
  wallet = choose(list, null) || list[0] || legacyProvider(window);
  if (!wallet) { say("No wallet found. Open this page in a wallet browser or install one.", "err"); return; }
  const accounts = await wallet.provider.request({ method: "eth_requestAccounts" });
  account = ethers.getAddress(accounts[0]);
  const chain = await wallet.provider.request({ method: "eth_chainId" });
  if (BigInt(chain) !== BigInt(V1.chainId) && !(rpc !== V1.rpc)) await ensureChain(wallet.provider, BSC_MAINNET);
  $("who").innerHTML = `<div class="muted">Wallet <b>${esc(short(account))}</b></div>`;
  say("");
  if (wallet.provider.on) wallet.provider.on("accountsChanged", (a) => { // a switched account must not keep the old wallet's list or text
    if (!a || !a.length) { account = null; $("list").textContent = "Wallet disconnected. Press Connect wallet."; return; }
    account = ethers.getAddress(a[0]);
    $("who").innerHTML = `<div class="muted">Wallet <b>${esc(short(account))}</b></div>`;
    say("");
    show().catch(() => {});
  });
  await show();
}

try {
  const r = await fetch("./v1-snapshot.json", { cache: "no-store" });
  if (!r.ok) throw new Error("http " + r.status);
  snap = await r.json();
  if (!snap || !Array.isArray(snap.positions)) throw new Error("bad file");
} catch (e) {
  snap = null;
  say("The list of V1 positions could not be loaded. Reload the page in a moment; if it keeps failing, ask the team.", "err");
}
$("connect").onclick = () => connect().catch((e) => say(friendlyError(e).text.replace("Nothing was sent.", "Nothing was connected."), "err"));
