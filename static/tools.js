/* Tools: compare, watchlist + alerts, portfolio, screener. Depends on app.js helpers. */
"use strict";
const Q = {};            // latest live quote per ticker
const prevQ = {};        // previous price, for flashing
const tk = s => String(s || "").trim().toUpperCase();
const validTk = s => /^[A-Z0-9.\-^=]{1,12}$/.test(s);
const flash = (el, now, before) => { if (before == null || now === before) return; el.classList.remove("flash-up", "flash-down"); void el.offsetWidth; el.classList.add(now > before ? "flash-up" : "flash-down"); setTimeout(() => el.classList.remove("flash-up", "flash-down"), 60); };

/* ================= watchlist ================= */
let WL = store.get("wl", ["AAPL", "MSFT", "NVDA"]);
let WLDATA = {};
let ALERTS = store.get("al", []);

window.addToWatchlist = t => { t = tk(t); if (validTk(t) && !WL.includes(t)) { WL.push(t); store.set("wl", WL); loadWatchlist(); } };

async function loadWatchlist() {
  renderWatchlist();
  if (!WL.length) return;
  try {
    const rows = await api(`/api/watchlist?tickers=${WL.join(",")}`);
    rows.forEach(r => { WLDATA[r.ticker] = r; });
    renderWatchlist();
  } catch (e) { banner(e.message, "err"); }
  pollTools();
}
function renderWatchlist() {
  const rows = WL.map(t => {
    const d = WLDATA[t] || {}, q = Q[t];
    const price = q ? q.price : d.price, day = q ? q.change_pct : d.change_1d;
    return `<tr class="click" data-open="${esc(t)}"><td><b>${esc(t)}</b><div class="sub">${esc(d.name && d.name !== t ? d.name : "")}</div></td>
      <td class="num" data-px="${esc(t)}">${price != null ? fmt(price) : "…"}</td>
      <td class="num ${cls(day)}" data-day="${esc(t)}">${day != null ? sgn(day, 2) : ""}</td>
      <td>${d.signal ? badge(d.signal) : ""}</td><td class="num">${d.rsi != null ? fmt(d.rsi, 0) : ""}</td>
      <td class="num ${cls(d.change_1m)}">${d.change_1m != null ? sgn(d.change_1m) : ""}</td>
      <td class="num ${cls(d.change_1y)}">${d.change_1y != null ? sgn(d.change_1y, 0) : ""}</td>
      <td class="num">${d.prob_up_30d != null ? pct(d.prob_up_30d, 0) : ""}</td>
      <td><button class="btn ghost sm" data-del="${esc(t)}" aria-label="Remove ${esc(t)}">✕</button></td></tr>`;
  }).join("");
  $("wltable").innerHTML = `<thead><tr><th>Stock</th><th>Live price</th><th>Today</th><th>Signal</th><th>RSI</th><th>1M</th><th>1Y</th><th>Up in 30d</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="9" class="sub">Nothing here yet. Add a ticker above.</td></tr>`}</tbody>`;
}
$("wltable").addEventListener("click", e => {
  const del = e.target.closest("[data-del]");
  if (del) { WL = WL.filter(t => t !== del.dataset.del); store.set("wl", WL); renderWatchlist(); return; }
  const r = e.target.closest("[data-open]"); if (r) openTicker(r.dataset.open);
});
$("wlform").addEventListener("submit", e => { e.preventDefault(); const t = tk($("wl-t").value); if (validTk(t)) { window.addToWatchlist(t); $("wl-t").value = ""; } });

/* ---- alerts ---- */
function renderAlerts() {
  $("alerts").innerHTML = ALERTS.length ? `<div class="tablewrap"><table><thead><tr><th>Ticker</th><th>Condition</th><th>Status</th><th></th></tr></thead><tbody>` +
    ALERTS.map(a => `<tr><td><b>${esc(a.t)}</b></td><td>${a.dir === "above" ? "≥" : "≤"} ${fmt(a.price)}</td>
      <td>${a.fired ? `<span class="up">Triggered ${esc(a.firedAt || "")}</span>` : `<span class="sub">Watching${Q[a.t] ? ` (now ${fmt(Q[a.t].price)})` : ""}</span>`}</td>
      <td><button class="btn ghost sm" data-delal="${a.id}" aria-label="Delete alert">✕</button></td></tr>`).join("") + `</tbody></table></div>` : `<span class="sub">No alerts yet.</span>`;
}
$("alerts").addEventListener("click", e => { const b = e.target.closest("[data-delal]"); if (b) { ALERTS = ALERTS.filter(a => String(a.id) !== b.dataset.delal); store.set("al", ALERTS); renderAlerts(); } });
$("alform").addEventListener("submit", e => {
  e.preventDefault();
  const t = tk($("al-t").value), p = parseFloat($("al-p").value);
  if (!validTk(t) || !(p > 0)) return;
  ALERTS.push({id: Date.now(), t, dir: $("al-d").value, price: p, fired: false});
  store.set("al", ALERTS); renderAlerts(); $("al-p").value = "";
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  pollTools();
});
window.checkAlerts = quotes => {
  let changed = false;
  ALERTS.forEach(a => {
    const q = quotes[a.t]; if (!q || q.error || a.fired) return;
    if ((a.dir === "above" && q.price >= a.price) || (a.dir === "below" && q.price <= a.price)) {
      a.fired = true; a.firedAt = new Date().toLocaleTimeString(); changed = true;
      const txt = `${a.t} is ${fmt(q.price)}: ${a.dir === "above" ? "at or above" : "at or below"} your alert of ${fmt(a.price)}.`;
      banner(txt, "ok");
      try { if ("Notification" in window && Notification.permission === "granted") new Notification("Price alert", {body: txt}); } catch {}
    }
  });
  if (changed) { store.set("al", ALERTS); renderAlerts(); }
};

/* ---- shared live polling for watchlist, alerts, portfolio ---- */
function activeTickers() {
  const s = new Set(ALERTS.filter(a => !a.fired).map(a => a.t));
  if (window.currentTab === "watchlist") WL.forEach(t => s.add(t));
  if (window.currentTab === "portfolio") PF.forEach(h => s.add(h.ticker));
  return [...s].slice(0, 30);
}
let toolPolling = false;
async function pollTools() {
  const ts = activeTickers();
  if (toolPolling || document.hidden || !ts.length) return;
  toolPolling = true;
  try {
    const res = await api(`/api/quotes?tickers=${ts.join(",")}`);
    Object.entries(res).forEach(([t, q]) => { if (q.error) return; prevQ[t] = Q[t] ? Q[t].price : null; Q[t] = q; });
    updateLiveCells(res);
    window.checkAlerts(res);
    $("wltime").textContent = "live · updated " + new Date().toLocaleTimeString();
    $("wldot").classList.remove("off");
  } catch { $("wldot").classList.add("off"); $("wltime").textContent = "quotes unavailable, retrying"; }
  finally { toolPolling = false; }
}
setInterval(pollTools, 10000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollTools(); });

function updateLiveCells(res) {
  Object.keys(res).forEach(t => {
    const q = Q[t]; if (!q) return;
    document.querySelectorAll(`[data-px="${CSS.escape(t)}"]`).forEach(el => { el.textContent = fmt(q.price); el.classList.add("px-cell"); flash(el, q.price, prevQ[t]); });
    document.querySelectorAll(`[data-day="${CSS.escape(t)}"]`).forEach(el => { el.textContent = sgn(q.change_pct, 2); el.className = "num " + cls(q.change_pct); });
  });
  if (window.currentTab === "portfolio") renderPortfolioTable();
  renderAlerts();
}
document.addEventListener("tabchange", e => {
  if (e.detail === "watchlist") { loadWatchlist(); renderAlerts(); }
  if (e.detail === "portfolio") { renderPortfolioTable(); pollTools(); }
  if (e.detail === "screener" && !$("sc-u").options.length) initScreener();
  if (e.detail === "analyze") pollLive();
});
setInterval(() => { if (window.currentTab === "watchlist" && !document.hidden) loadWatchlist(); }, 60000);
renderAlerts();

/* ================= compare ================= */
const PALETTE = ["#0b6e6e", "#d9622b", "#7a5cc4", "#2f7fd1", "#c4322b", "#8a8a1f"];
$("cmpform").addEventListener("submit", async e => {
  e.preventDefault();
  const ts = $("cmp-t").value.split(/[\s,]+/).map(tk).filter(validTk), box = $("cmp-out");
  if (ts.length < 2) return banner("Enter at least two tickers.", "err");
  box.hidden = false; box.innerHTML = `<div class="panel sub">Loading…</div>`;
  try { renderCompare(await api(`/api/compare?tickers=${ts.join(",")}&period=${$("cmp-p").value}`)); }
  catch (err) { box.innerHTML = `<div class="banner err">${esc(err.message)}</div>`; }
});
function renderCompare(d) {
  const names = Object.keys(d.series), tickers = d.correlation.labels;
  const colorOf = t => t === d.benchmark && !tickers.includes(t) ? css("--muted") : PALETTE[tickers.indexOf(t) % PALETTE.length];
  $("cmp-out").innerHTML = `${d.demo ? `<div class="banner">Demo data: simulated prices.</div>` : ""}
    <div class="panel"><div class="legend" style="margin:0 0 8px">${names.map(t => `<span><i style="background:${colorOf(t)}"></i>${esc(t)}${t === d.benchmark && !tickers.includes(t) ? " (benchmark)" : ""}</span>`).join("")}</div>
    <canvas id="cmpc" style="width:100%;height:340px;display:block"></canvas><div class="tip" id="cmptip"></div></div>
    <div class="panel"><h2>Side by side</h2><div class="tablewrap"><table><thead><tr><th>Stock</th><th>Total return</th><th>Volatility</th><th>Sharpe</th><th>Beta vs ${esc(d.benchmark)}</th><th>Worst fall</th></tr></thead><tbody>
    ${d.stats.map(s => `<tr class="click" data-open="${esc(s.ticker)}"><td><b>${esc(s.ticker)}</b></td><td class="num ${cls(s.total_return)}">${sgn(s.total_return, 0)}</td><td class="num">${pct(s.annual_volatility, 0)}</td><td class="num">${fmt(s.sharpe)}</td><td class="num">${fmt(s.beta)}</td><td class="num down">${pct(s.max_drawdown, 0)}</td></tr>`).join("")}</tbody></table></div>
    <p class="fine" style="margin-bottom:0">Beta above 1 means the stock tends to move more than the market. Sharpe is return per unit of risk.</p></div>
    <div class="panel"><h2>Correlation (daily returns)</h2><div class="tablewrap"><table class="heat"><thead><tr><th></th>${tickers.map(t => `<th style="text-align:center">${esc(t)}</th>`).join("")}</tr></thead><tbody>
    ${d.correlation.matrix.map((row, i) => `<tr><td><b>${esc(tickers[i])}</b></td>${row.map(v => `<td style="background:color-mix(in srgb,var(--accent) ${Math.max(0, v) * 70}%,transparent)">${v.toFixed(2)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="fine" style="margin-bottom:0">Close to 1 means the two move together, so owning both adds little diversification. Near 0 means they move independently.</p></div>`;
  $("cmp-out").onclick = e => { const r = e.target.closest("[data-open]"); if (r) openTicker(r.dataset.open); };
  drawCompare(d, colorOf);
}
function drawCompare(d, colorOf) {
  const c = $("cmpc"), {g, W, H} = setup(c), L = 8, R = 52, T = 10, B = 24, n = d.dates.length;
  const all = Object.values(d.series).flat(); let lo = Math.min(...all), hi = Math.max(...all); const p = (hi - lo) * .05; lo -= p; hi += p;
  const X = i => L + i / (n - 1) * (W - L - R), Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  g.font = "11px " + css("--mono"); g.lineWidth = 1;
  for (let t = 0; t <= 5; t++) { const v = lo + (hi - lo) * t / 5; g.strokeStyle = css("--line"); g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.fillStyle = css("--muted"); g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(fmt(v, 0), W - R + 6, Y(v)); }
  g.strokeStyle = css("--muted"); g.setLineDash([2, 4]); g.beginPath(); g.moveTo(L, Y(100)); g.lineTo(W - R, Y(100)); g.stroke(); g.setLineDash([]);
  g.textAlign = "center"; g.textBaseline = "top"; g.fillStyle = css("--muted");
  [0, .5, 1].forEach(q => { const i = Math.round(q * (n - 1)); g.fillText(d.dates[i].slice(0, 7), Math.min(Math.max(X(i), 30), W - R - 30), H - B + 6); });
  Object.entries(d.series).forEach(([t, arr]) => {
    const bench = t === d.benchmark && !d.correlation.labels.includes(t);
    g.strokeStyle = colorOf(t); g.lineWidth = bench ? 1.2 : 2; g.setLineDash(bench ? [5, 4] : []); g.beginPath();
    arr.forEach((v, i) => i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))); g.stroke(); g.setLineDash([]);
    g.fillStyle = colorOf(t); g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(fmt(arr.at(-1), 0), W - R + 6, Y(arr.at(-1)) + (bench ? 10 : 0));
  });
  c.onpointermove = e => {
    const rect = c.getBoundingClientRect(), i = Math.round((e.clientX - rect.left - L) / (W - L - R) * (n - 1)), tip = $("cmptip");
    if (i < 0 || i >= n) { tip.style.display = "none"; return; }
    tip.innerHTML = `<b>${d.dates[i]}</b><br>` + Object.entries(d.series).map(([t, a]) => `<span style="color:${colorOf(t)}">●</span> ${esc(t)} ${fmt(a[i], 1)}`).join("<br>");
    tip.style.display = "block"; tip.style.left = Math.min(Math.max(e.clientX - rect.left + 12, 4), rect.width - tip.offsetWidth - 4) + "px"; tip.style.top = "8px";
  };
  c.onpointerleave = () => $("cmptip").style.display = "none";
}

/* ================= portfolio ================= */
let PF = store.get("pf", [{ticker: "AAPL", shares: 10, cost: 150}, {ticker: "MSFT", shares: 5, cost: 300}]);
function renderPortfolioTable() {
  let tv = 0, tc = 0;
  const rows = PF.map((h, i) => {
    const q = Q[h.ticker], px = q ? q.price : null, val = px != null ? px * h.shares : null, cost = h.cost ? h.cost * h.shares : null;
    if (val != null) tv += val; if (cost != null) tc += cost;
    const pl = val != null && cost ? val - cost : null;
    return `<tr><td><b>${esc(h.ticker)}</b></td><td class="num">${fmt(h.shares, h.shares % 1 ? 4 : 0)}</td><td class="num">${h.cost ? fmt(h.cost) : "–"}</td>
      <td class="num" data-px="${esc(h.ticker)}">${px != null ? fmt(px) : "…"}</td><td class="num">${val != null ? fmt(val) : ""}</td>
      <td class="num ${cls(pl)}">${pl != null ? `${pl >= 0 ? "+" : ""}${fmt(pl)} (${sgn(pl / cost, 1)})` : ""}</td>
      <td><button class="btn ghost sm" data-delpf="${i}" aria-label="Remove ${esc(h.ticker)}">✕</button></td></tr>`;
  }).join("");
  const totalPl = tv && tc ? tv - tc : null;
  $("pftable").innerHTML = `<thead><tr><th>Ticker</th><th>Shares</th><th>Avg cost</th><th>Live price</th><th>Value</th><th>Profit / loss</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="7" class="sub">Add your holdings below.</td></tr>`}</tbody>
    ${PF.length ? `<tfoot><tr><td colspan="4"><b>Total</b></td><td class="num"><b>${tv ? fmt(tv) : ""}</b></td><td class="num ${cls(totalPl)}"><b>${totalPl != null ? (totalPl >= 0 ? "+" : "") + fmt(totalPl) : ""}</b></td><td></td></tr></tfoot>` : ""}`;
}
$("pftable").addEventListener("click", e => { const b = e.target.closest("[data-delpf]"); if (b) { PF.splice(+b.dataset.delpf, 1); store.set("pf", PF); renderPortfolioTable(); } });
$("pfform").addEventListener("submit", e => {
  e.preventDefault();
  const t = tk($("pf-t").value), s = parseFloat($("pf-s").value), c = parseFloat($("pf-c").value) || 0;
  if (!validTk(t) || !(s > 0)) return;
  PF.push({ticker: t, shares: s, cost: c}); store.set("pf", PF);
  ["pf-t", "pf-s", "pf-c"].forEach(id => $(id).value = ""); renderPortfolioTable(); pollTools();
});
$("pfrun").addEventListener("click", async () => {
  const box = $("pf-out"); box.hidden = false; box.innerHTML = `<div class="panel sub">Analyzing…</div>`;
  try {
    const d = await api("/api/portfolio", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({holdings: PF})});
    box.innerHTML = `${d.demo ? `<div class="banner">Demo data: simulated prices.</div>` : ""}
      <div class="cols"><section class="panel"><h2>Summary</h2><div class="kv num">
        <span>Total value</span><span>${fmt(d.total_value)}</span>
        ${d.total_pnl != null ? `<span>Profit / loss</span><span class="${cls(d.total_pnl)}">${d.total_pnl >= 0 ? "+" : ""}${fmt(d.total_pnl)}</span>` : ""}
        <span>Annual volatility</span><span>${pct(d.annual_volatility, 0)}</span>
        <span>Risk removed by diversifying</span><span>${pct(d.diversification_benefit, 0)}</span>
        <span>Worst fall (2y)</span><span class="down">${pct(d.max_drawdown, 0)}</span>
        <span>Bad-day loss (1 in 20)</span><span class="down">${fmt(d.var95_1d_value)}</span>
        <span>Average correlation</span><span>${d.avg_correlation != null ? fmt(d.avg_correlation) : "n/a"}</span></div></section>
      <section class="panel"><h2>Observations</h2>${d.warnings.length ? d.warnings.map(w => `<p style="margin:0 0 8px">• ${esc(w)}</p>`).join("") : `<span class="sub">Nothing unusual.</span>`}</section></div>
      <section class="panel"><h2>Weight vs share of risk</h2><div class="tablewrap"><table><thead><tr><th>Stock</th><th>Weight</th><th>Share of portfolio risk</th></tr></thead><tbody>
      ${d.positions.map(p => `<tr><td><b>${esc(p.ticker)}</b></td><td class="num"><span class="wbar" style="width:${p.weight * 120}px"></span>${pct(p.weight, 0)}</td>
        <td class="num"><span class="wbar" style="width:${Math.max(0, p.risk_share) * 120}px;background:var(--warn)"></span>${pct(p.risk_share, 0)}</td></tr>`).join("")}</tbody></table></div>
      <p class="fine" style="margin-bottom:0">When a stock's risk share is much larger than its weight, it is driving most of your ups and downs.</p></section>`;
  } catch (e) { box.innerHTML = `<div class="banner err">${esc(e.message)}</div>`; }
});

/* ================= screener ================= */
let SC = [], scSort = {k: "score", dir: -1};
const SC_FILTERS = [["buy", "Buy signals"], ["oversold", "Oversold (RSI < 30)"], ["overbought", "Overbought (RSI > 70)"], ["trend", "Above 200-day"], ["prob", "≥ 60% chance up (30d)"]];
const scOn = {};
async function initScreener() {
  try {
    const u = await api("/api/universes");
    $("sc-u").innerHTML = Object.entries(u).map(([k, v]) => `<option value="${esc(k)}">${esc(k)} (${v.length})</option>`).join("");
  } catch {}
  $("sc-filters").innerHTML = SC_FILTERS.map(([k, l]) => `<label><input type="checkbox" data-f="${k}">${l}</label>`).join("");
}
$("sc-filters").addEventListener("change", e => { scOn[e.target.dataset.f] = e.target.checked; renderScreener(); });
$("sc-go").addEventListener("click", async () => {
  const custom = $("sc-c").value.split(/[\s,]+/).map(tk).filter(validTk), name = custom.length ? custom.join(",") : $("sc-u").value;
  $("sc-go").disabled = true; $("sc-note").textContent = "Scanning… this can take a little while for a long list.";
  try { SC = await api(`/api/screen?universe=${encodeURIComponent(name)}`); renderScreener(); }
  catch (e) { $("sc-note").textContent = e.message; }
  finally { $("sc-go").disabled = false; }
});
function renderScreener() {
  let rows = SC.filter(r => !r.error);
  if (scOn.buy) rows = rows.filter(r => /buy/i.test(r.signal));
  if (scOn.oversold) rows = rows.filter(r => r.rsi < 30);
  if (scOn.overbought) rows = rows.filter(r => r.rsi > 70);
  if (scOn.trend) rows = rows.filter(r => r.above_sma200);
  if (scOn.prob) rows = rows.filter(r => r.prob_up_30d >= 0.6);
  rows.sort((a, b) => ((a[scSort.k] ?? -1e9) > (b[scSort.k] ?? -1e9) ? 1 : -1) * scSort.dir);
  const demo = SC.some(r => r.demo);
  $("sc-note").textContent = SC.length ? `${rows.length} of ${SC.length} stocks match${demo ? " · demo data: simulated" : ""}. Click a row to analyze it, a header to sort.` : "";
  const th = (k, l) => `<th data-sort="${k}">${l}${scSort.k === k ? (scSort.dir < 0 ? " ▾" : " ▴") : ""}</th>`;
  $("sctable").innerHTML = SC.length ? `<thead><tr>${th("ticker", "Stock")}${th("price", "Price")}${th("change_1d", "Today")}${th("change_1m", "1M")}${th("change_1y", "1Y")}${th("rsi", "RSI")}${th("adx", "ADX")}${th("prob_up_30d", "Up in 30d")}${th("score", "Signal")}</tr></thead><tbody>` +
    rows.map(r => `<tr class="click" data-open="${esc(r.ticker)}"><td><b>${esc(r.ticker)}</b></td><td class="num">${fmt(r.price)}</td><td class="num ${cls(r.change_1d)}">${sgn(r.change_1d, 2)}</td>
      <td class="num ${cls(r.change_1m)}">${sgn(r.change_1m)}</td><td class="num ${cls(r.change_1y)}">${r.change_1y != null ? sgn(r.change_1y, 0) : ""}</td>
      <td class="num">${fmt(r.rsi, 0)}</td><td class="num">${fmt(r.adx, 0)}</td><td class="num">${pct(r.prob_up_30d, 0)}</td><td>${badge(r.signal)}</td></tr>`).join("") + "</tbody>" : "";
}
$("sctable").addEventListener("click", e => {
  const h = e.target.closest("[data-sort]");
  if (h) { scSort = {k: h.dataset.sort, dir: scSort.k === h.dataset.sort ? -scSort.dir : -1}; return renderScreener(); }
  const r = e.target.closest("[data-open]"); if (r) openTicker(r.dataset.open);
});
