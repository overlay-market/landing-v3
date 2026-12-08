// The "instant" layer (round 14): what the page does in the first 100 ms after a tap, the toasts, the celebration, the preset sizes, the live ticker and the wake countdown.
// The maths and text are pure (tested with `bun test`); the few DOM helpers at the end touch only the nodes they are given.
// Nothing here talks to the chain: app.js does that, and calls these the moment a button is pressed, BEFORE it awaits anything.

export const PRESETS = [10, 50, 100, "max"];
export const REACTION_BUDGET_MS = 100; // a tap must change the screen within this long; e2e/e2e_feel.mjs measures it

const floor2 = (x) => Math.floor(x * 100 + 1e-9) / 100;

/** the most collateral that fits: what the wallet holds (collateral + the fee on the position) and what the side has room for (collateral x leverage) */
export function maxCollateral({ balance, capLeftUsdt, leverage, feeRate }) {
  const lev = Math.max(1, leverage || 1);
  const byWallet = balance == null ? Infinity : balance / (1 + lev * (feeRate || 0));
  const byRoom = capLeftUsdt == null ? Infinity : capLeftUsdt / lev;
  const m = Math.min(byWallet, byRoom);
  return Number.isFinite(m) ? Math.max(0, floor2(m)) : 0;
}

/** a preset button ($10, $50, $100, Max): the amount to put in the box, and whether it was cut down to what fits */
export function presetAmount(p, ctx) {
  const max = maxCollateral(ctx);
  if (p === "max") return { amount: max, clamped: false };
  return p > max ? { amount: max, clamped: true } : { amount: p, clamped: false };
}

/** the gas limit to send with: the prefetched estimate plus a margin, so that the click only sends (no estimate round trip) */
export function gasWithMargin(est, pct = 25) {
  return (BigInt(est) * BigInt(100 + pct)) / 100n;
}

/** how long a prefetched simulation stays usable (ms): the price moves every block, but the estimate of gas and the pass/fail do not change much in a few seconds */
export const PREFETCH_TTL_MS = 8000;
export function prefetchFresh(entry, key, now) {
  return !!entry && entry.key === key && now - entry.at < PREFETCH_TTL_MS;
}

export function debounce(fn, ms, timers = { set: (f, m) => setTimeout(f, m), clear: (t) => clearTimeout(t) }) {
  let t = null;
  return (...a) => { if (t) timers.clear(t); t = timers.set(() => { t = null; fn(...a); }, ms); };
}

// ---------------------------------------------------------------- receipts: the fill
const word = (data, i) => BigInt("0x" + data.slice(2 + i * 64, 2 + (i + 1) * 64));
const signed = (x) => (x >= 1n << 255n ? x - (1n << 256n) : x);
const E18 = 1e18;

/** What a mined transaction did, from the market's own logs: { kind: "open"|"close", positionId, price (shown units), isLong?, notional?, pnl? }.
 *  `topics` = { build, unwind } (keccak of the event signatures, computed by the caller); `scale` turns the feed price into the price shown. */
export function parseFill(receipt, market, topics, scale = 1) {
  for (const l of (receipt && receipt.logs) || []) {
    if (!l.address || l.address.toLowerCase() !== String(market).toLowerCase() || !l.topics || !l.data) continue;
    if (l.topics[0] === topics.build && l.data.length >= 2 + 5 * 64) {
      const oi = Number(word(l.data, 1)) / E18, price = Number(word(l.data, 4)) / E18;
      return { kind: "open", positionId: Number(word(l.data, 0)), isLong: word(l.data, 3) === 1n, price: price * scale, notional: oi * price };
    }
    if (l.topics[0] === topics.unwind && l.data.length >= 2 + 4 * 64) {
      return { kind: "close", positionId: Number(word(l.data, 0)), fraction: Number(word(l.data, 1)) / E18, pnl: Number(signed(word(l.data, 2))) / E18, price: (Number(word(l.data, 3)) / E18) * scale };
    }
  }
  return null;
}

// ---------------------------------------------------------------- toast texts
const usd = (x) => "$" + Number(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const px = (x) => (x >= 1 ? Number(x).toLocaleString("en-US", { maximumFractionDigits: 4 }) : Number(x).toPrecision(4));

export function pendingToast({ action, symbol, isLong, collateral, leverage }) {
  if (action === "approve") return { kind: "pending", title: "Approving USDT…", text: "Only the amount for this trade. Confirm in your wallet." };
  if (action === "close") return { kind: "pending", title: `Closing ${symbol}…`, text: "Sending. Confirm in your wallet." };
  return { kind: "pending", title: `${isLong ? "Long" : "Short"} ${symbol} · ${usd(collateral)} at ${leverage}x`, text: "Sending. Confirm in your wallet." };
}
export function sentToast(hash) {
  return { kind: "pending", title: "Sent. Waiting for the block…", text: `~1 second on BNB Chain. ${String(hash).slice(0, 10)}…` };
}
export function filledToast(fill, symbol) {
  if (!fill) return { kind: "ok", title: "Done", text: "" };
  if (fill.kind === "open") return { kind: "ok", title: `${fill.isLong ? "Long" : "Short"} ${symbol} filled`, text: `at ${px(fill.price)} · size ${usd(fill.notional)} · position #${fill.positionId}` };
  const won = fill.pnl >= 0;
  return { kind: won ? "win" : "ok", title: `Closed ${won ? "+" : "-"}${usd(Math.abs(fill.pnl))} on ${symbol}`, text: `at ${px(fill.price)}${fill.fraction && fill.fraction < 0.999 ? " · half closed" : ""}` };
}
export const failedToast = (text, e) => {
  // round 15, F2: the title says what happened. "Not sent" only when no transaction hash exists.
  if (e && e.cancelledInWallet) return { kind: "err", title: "Cancelled in your wallet", text };
  if (e && e.minedRevert) return { kind: "err", title: "Failed (gas paid)", text };
  if (e && e.sentHash) return { kind: "err", title: "Sent, not confirmed", text: `${text} Check your wallet and the positions below before you tap again.` };
  return { kind: "err", title: "Not sent", text };
};
/** round 15, F2: wait for a sent transaction and say what became of it. A wallet "Speed up" replaces the transaction (ethers throws TRANSACTION_REPLACED, reason "repriced"):
 *  when the replacement was mined with status 1 it IS the result (its receipt is returned); a cancel, or a replacement that reverted, throws with a clear flag.
 *  Every error thrown here carries `sentHash` so the page re-reads its positions. */
export async function waitSettled(tx, confirmations = 1) {
  try {
    const r = await tx.wait(confirmations);
    if (r && r.status === 0) { const e = new Error("The transaction was mined but failed; the gas was spent."); e.minedRevert = true; e.sentHash = tx.hash; throw e; }
    return r;
  } catch (e) {
    if (e && e.sentHash) throw e;
    if (e && e.code === "TRANSACTION_REPLACED") {
      if (e.cancelled) { const c = new Error("The transaction was cancelled in your wallet."); c.cancelledInWallet = true; c.sentHash = tx.hash; throw c; }
      if (e.receipt && e.receipt.status === 1) return e.receipt;
      const c = new Error("The replacement transaction was mined but failed; the gas was spent."); c.minedRevert = true; c.sentHash = (e.replacement && e.replacement.hash) || tx.hash; throw c;
    }
    if (e && (e.code === "CALL_EXCEPTION" || e.receipt) && e.receipt) e.minedRevert = true;
    if (e && typeof e === "object") e.sentHash = e.sentHash || tx.hash;
    throw e;
  }
}

// ---------------------------------------------------------------- round 15, F3: slippage the user can see and edit
export const DEFAULT_SLIP_PCT = 1;
/** "1", "0.5", "1,5" -> basis points, clamped to 0.1%..10% (anything else: the default) */
export function slipBpsFrom(text, def = DEFAULT_SLIP_PCT) {
  const n = parseFloat(String(text ?? "").replace(",", "."));
  const pct = Number.isFinite(n) && n > 0 ? n : def;
  return Math.round(Math.min(10, Math.max(0.1, pct)) * 100);
}
/** the worst price the trade accepts, and (above 10x) what that slippage costs at most, as a share of the collateral: slip x leverage */
export function slipPreview({ price, isLong, opening = true, slipBps, leverage }) {
  const f = slipBps / 10000, buy = isLong === opening;
  const worst = price * (buy ? 1 + f : 1 - f);
  const lossPct = f * leverage * 100;
  return { worst, lossPct, warn: leverage > 10 };
}

// ---------------------------------------------------------------- round 15, F5: the cached board is untrusted until validated
const isHexAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const fin = (n) => typeof n === "number" && Number.isFinite(n);
/** a cached row is kept only when every field the page prints has the right shape; `null` otherwise (the row is dropped) */
export function validRow(r) {
  if (!r || typeof r !== "object") return null;
  if (![r.addr, r.token, r.creator].every(isHexAddr)) return null;
  if (typeof r.symbol !== "string" || r.symbol.length === 0 || r.symbol.length > 32) return null;
  if (![r.price, r.oiL, r.oiS, r.trades].every(fin)) return null;
  for (const k of ["change", "age", "shown"]) if (r[k] != null && !fin(r[k])) return null;
  if (r.spark != null && !(Array.isArray(r.spark) && r.spark.every(fin))) return null;
  return r;
}
export const validRows = (rows) => (Array.isArray(rows) ? rows.map(validRow).filter(Boolean) : []);
export function cachedAgo(at, now) {
  const m = Math.max(0, Math.round((now - at) / 60000));
  return m < 1 ? "cached, under a minute ago" : `cached, ${m} min ago`;
}

// ---------------------------------------------------------------- round 15, F6: what a wake really costs
/** `parts` = transactions the wake will send, `gas` = the estimate of each (units), gasPrice in wei, bnbUsd; the wallet asks once per part */
export function wakePlan({ gases, gasPrice, bnbUsd = 600, margin = 1.2 }) {
  const n = gases.length;
  const limits = gases.map((g) => Math.ceil(Number(g) * margin));
  const cost = gases.reduce((a, g) => a + Number(g), 0) * Number(gasPrice) / 1e18 * bnbUsd;
  return { n, limits, costUsd: cost, text: n === 0 ? "Nothing to store right now." : `${n} wallet confirmation${n > 1 ? "s" : ""}, about $${cost < 0.01 ? cost.toFixed(3) : cost.toFixed(2)} of gas in total (an estimate).` };
}

// ---------------------------------------------------------------- round 15, F7: look-alike symbols
/** addr -> a note when the symbol is also a configured major's (a different token) or another listed market's; "" otherwise */
export function symbolFlags(rows, majorSymbols = {}) {
  const out = new Map(), by = new Map();
  for (const r of rows) { const k = String(r.symbol).toUpperCase(); (by.get(k) || by.set(k, []).get(k)).push(r); }
  for (const r of rows) {
    const k = String(r.symbol).toUpperCase(), maj = majorSymbols[k];
    const same = (by.get(k) || []).filter((o) => o.token.toLowerCase() !== r.token.toLowerCase());
    if (maj && maj.toLowerCase() !== r.token.toLowerCase()) out.set(r.addr.toLowerCase(), "same symbol as a major");
    else if (same.length) out.set(r.addr.toLowerCase(), "same symbol as another market");
  }
  return out;
}
export const shortAddr = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");


// ---------------------------------------------------------------- wake path: the countdown to full room
/** `count` snapshots in the window out of `minSnaps`, the newest at `lastSnapAt`. The keeper serves a woken market at the engine's 150 min gap (plus its own 5 min tick),
 *  so each missing snapshot takes about gap + slack. state: "full" (nothing to wait for), "stale" (no snapshot: the Wake button), "waking" (counting down). */
export function wakeCountdown({ count, minSnaps, lastSnapAt, now, gap = 150 * 60, slack = 5 * 60 + 30, maxAge = 9 * 3600 }) {
  if (!(minSnaps > 0)) return { state: "full", left: 0, text: "" };
  // the engine treats the newest check as old once it is older than SNAP_MAX_AGE (a Registry parameter: 9 h in the "5h" profile, 30 h in "daily"): that is "stale" too
  if (!count || !lastSnapAt || now - lastSnapAt > maxAge) return { state: "stale", left: null, text: `The price checks behind this market are older than ${duration(maxAge)}. If it was measured in the last 14 days it still opens at a quarter of its last limit; wake it to measure it again, and the room is full about ${duration(minSnaps * (gap + slack))} after you start. The page shows how many wallet confirmations it takes and what they cost before it asks.` };
  if (count >= minSnaps) return { state: "full", left: 0, text: "" };
  const eta = lastSnapAt + (minSnaps - count) * (gap + slack);
  const left = Math.max(0, eta - now);
  return { state: "waking", left, eta, text: `Waking: price check ${count} of ${minSnaps}. Full room in ${duration(left)}.` };
}
/** Omar's amendment: a market that was just reopened starts on the thin rule (proven x count / minSnaps), so the page says it plainly:
 *  "limit warming up: 25% now, full in 7 h 46 min". `share` is count/minSnaps unless the engine's current limit and the proven limit are known (then limitNow/proven).
 *  The Long and Short buttons stay usable inside the current limit; this is only the line above them. Returns null when there is nothing to warm up. */
export function warmingText({ count, minSnaps, left, limitNow = null, proven = null }) {
  if (!(minSnaps > 0) || count >= minSnaps || !count) return null;
  const byLimit = limitNow != null && proven > 0 ? Math.min(1, limitNow / proven) : null;
  const share = byLimit != null ? byLimit : count / minSnaps;
  return `limit warming up: ${Math.round(share * 100)}% now, full in ${duration(left)}`;
}
export function duration(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h) return `${h} h ${String(m).padStart(2, "0")} min`;
  if (m) return `${m} min ${String(r).padStart(2, "0")} s`;
  return `${r} s`;
}
/** room by the thin-window rule: the share of the proven limit the market has now (count / minSnaps), for the line under the countdown */
export const roomShare = (count, minSnaps) => (minSnaps > 0 ? Math.min(1, count / minSnaps) : 1);

// ---------------------------------------------------------------- the live feed
/** the 24 h movers first: biggest absolute move on top, markets with no reading last (stable) */
export function moversFirst(rows) {
  return rows.map((r, i) => [r, i]).sort((a, b) => {
    const x = a[0].change, y = b[0].change;
    if (x == null && y == null) return a[1] - b[1];
    if (x == null) return 1;
    if (y == null) return -1;
    return Math.abs(y) - Math.abs(x) || a[1] - b[1];
  }).map((p) => p[0]);
}
/** the new-markets strip: launched within `maxAgeSec`, newest first (age = seconds since launch) */
export function newMarkets(rows, maxAgeSec = 86400) {
  return rows.filter((r) => r.age != null && r.age >= 0 && r.age < maxAgeSec).sort((a, b) => a.age - b.age);
}
/** merge new events into the ticker: no duplicates (tx hash + log index), newest first, at most `max`; the ones not seen before are marked `fresh` (they flash in) */
export function mergeTicker(existing, incoming, max = 30) {
  const seen = new Set(existing.map((e) => e.id));
  const add = incoming.filter((e) => !seen.has(e.id)).map((e) => ({ ...e, fresh: true }));
  const old = existing.map((e) => ({ ...e, fresh: false }));
  return add.concat(old).sort((a, b) => b.block - a.block || b.index - a.index).slice(0, max);
}
/** one ticker row from a Build / Unwind / Launch event: { who, text, side, block, index, id } */
export function tickerEvent(kind, f, symbolOf) {
  const sym = symbolOf(f.market) || "?";
  const base = { id: `${f.tx}:${f.index}`, block: f.block, index: f.index, market: f.market, who: f.who };
  if (kind === "build") return { ...base, side: f.isLong ? "long" : "short", text: `${f.isLong ? "Long" : "Short"} ${sym} ${usd(f.notional)}` };
  if (kind === "unwind") return { ...base, side: f.pnl >= 0 ? "win" : "loss", text: `Closed ${sym} ${f.pnl >= 0 ? "+" : "-"}${usd(Math.abs(f.pnl))}` };
  return { ...base, side: "launch", text: `Launched ${sym}` };
}
/** the open position's profit and loss, recomputed from the latest price every block without reading the position again */
export function livePnl(pos, price, positionValue) {
  return positionValue({ notional: pos.notional, debt: pos.debt, entry: pos.entry, price, isLong: pos.isLong, fraction: pos.fraction });
}

// ---------------------------------------------------------------- DOM helpers (the page's toast area and the celebration)
export function soundOn(storage) { try { return storage.getItem("sound") === "1"; } catch (e) { return false; } } // off by default
export function beep(ctxFactory, kind) {
  try { const c = ctxFactory(); const o = c.createOscillator(), g = c.createGain(); o.frequency.value = kind === "win" ? 880 : 660; g.gain.value = 0.04; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.12); } catch (e) { /* no audio */ }
}

/** show a toast NOW (synchronously) and return a handle to update it as the transaction moves: handle.set(spec) / handle.close() */
export function toast(root, spec, { ms = 6000 } = {}) {
  const el = root.ownerDocument.createElement("div");
  el.className = "toast";
  const paint = (s) => {
    el.className = "toast " + s.kind;
    el.innerHTML = "";
    const b = root.ownerDocument.createElement("b"); b.textContent = s.title;
    const p = root.ownerDocument.createElement("span"); p.textContent = s.text || "";
    el.append(b, p);
  };
  paint(spec);
  root.prepend(el);
  while (root.children.length > 4) root.lastChild.remove();
  let timer = null;
  const arm = (s) => { if (timer) clearTimeout(timer); if (s.kind !== "pending") timer = setTimeout(() => el.remove(), s.kind === "err" ? ms * 2 : ms); };
  arm(spec);
  el.onclick = () => el.remove();
  return { el, set: (s) => { paint(s); arm(s); }, close: () => el.remove() };
}

/** the small celebration: a flash on the trade box and a burst of confetti for a win or a fill. Reduced-motion users get the flash only. */
export function celebrate(host, { big = false, reduced = false } = {}) {
  host.classList.remove("flash"); void host.offsetWidth; host.classList.add("flash");
  setTimeout(() => host.classList.remove("flash"), 700);
  if (reduced) return 0;
  const n = big ? 28 : 14;
  const colors = ["#c8f169", "#6ee7b7", "#fbbf24", "#60a5fa", "#f472b6"];
  const layer = host.ownerDocument.createElement("div");
  layer.className = "confetti";
  for (let i = 0; i < n; i++) {
    const s = host.ownerDocument.createElement("i");
    s.style.setProperty("--x", `${Math.round((Math.random() - 0.5) * 220)}px`);
    s.style.setProperty("--y", `${-60 - Math.round(Math.random() * 120)}px`);
    s.style.setProperty("--r", `${Math.round(Math.random() * 540)}deg`);
    s.style.background = colors[i % colors.length];
    s.style.animationDelay = `${Math.round(Math.random() * 80)}ms`;
    layer.appendChild(s);
  }
  host.appendChild(layer);
  setTimeout(() => layer.remove(), 1200);
  return n;
}
