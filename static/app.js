/* Core: helpers, tabs, Analyze tab (live price, charts, technical, fundamentals, news). */
"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const fmt = (n, d = 2) => n == null || isNaN(n) ? "n/a" : Number(n).toLocaleString(undefined, {minimumFractionDigits: d, maximumFractionDigits: d});
const pct = (n, d = 1) => n == null || isNaN(n) ? "n/a" : (n * 100).toFixed(d) + "%";
const sgn = (n, d = 1) => n == null ? "n/a" : (n >= 0 ? "+" : "") + pct(n, d);
const compact = n => n == null ? "n/a" : Intl.NumberFormat(undefined, {notation: "compact", maximumFractionDigits: 2}).format(n);
const cls = n => n > 0 ? "up" : n < 0 ? "down" : "";
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || "Request failed"); e.suggestion = j.suggestion; throw e; }
  return j;
}
const kv = (el, rows) => el.innerHTML = rows.map(([k, v, c]) => `<span>${k}</span><span class="${c || ""}">${v}</span>`).join("");
const badge = (label) => {
  const l = String(label).toLowerCase();
  const c = l.includes("buy") || l === "positive" || l === "strong" || l === "solid" || l === "bullish" ? "up" : l.includes("sell") || l === "negative" || l === "weak" || l === "bearish" ? "down" : "neutral";
  return `<span class="badge ${c}">${esc(label)}</span>`;
};
function banner(text, kind = "") { const d = document.createElement("div"); d.className = "banner " + kind; d.textContent = text; $("msg").appendChild(d); return d; }

/* ---------------- tabs ---------------- */
const TABS = ["analyze", "compare", "watchlist", "portfolio", "screener"];
window.currentTab = "analyze";
function showTab(name) {
  TABS.forEach(t => { $("tab-" + t).hidden = t !== name; });
  document.querySelectorAll("#tabs .tab").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === name));
  window.currentTab = name;
  document.dispatchEvent(new CustomEvent("tabchange", {detail: name}));
}
$("tabs").addEventListener("click", e => { const b = e.target.closest(".tab"); if (b) showTab(b.dataset.tab); });
function showSub(name) {
  ["overview", "technical", "fundamentals", "news"].forEach(s => { $("sub-" + s).hidden = s !== name; });
  document.querySelectorAll("#subtabs .tab").forEach(b => b.setAttribute("aria-selected", b.dataset.sub === name));
  if (name === "overview") requestAnimationFrame(buildCharts);
}
$("subtabs").addEventListener("click", e => { const b = e.target.closest(".tab"); if (b) showSub(b.dataset.sub); });

["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "VOD.L", "SPY"].forEach(t => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "chip"; b.textContent = t;
  b.onclick = () => openTicker(t);
  $("chips").appendChild(b);
});
function openTicker(t) { showTab("analyze"); $("ticker").value = t; analyze(); }
$("form").addEventListener("submit", e => { e.preventDefault(); showTab("analyze"); analyze(); });

/* ---------------- state ---------------- */
const S = {
  a: null, live: null, range: 252, type: "candle", hover: null,
  ov: store.get("ov", {sma20: false, sma50: true, sma200: true, bb: false, fc: true, lv: false, fib: false}),
  pn: store.get("pn", {volume: true, rsi: true, macd: true, stoch: false, adx: false, obv: false}),
};
const PANELS = {volume: "Volume", rsi: "RSI", macd: "MACD", stoch: "Stochastic", adx: "ADX", obv: "OBV"};
const OVERLAYS = {sma20: "SMA 20", sma50: "SMA 50", sma200: "SMA 200", bb: "Bollinger", fc: "Forecast", lv: "Support/resist.", fib: "Fibonacci"};

/* ---------------- analyze ---------------- */
async function analyze() {
  const t = $("ticker").value.trim().toUpperCase();
  if (!t) return;
  $("go").disabled = true; $("go").textContent = "Analyzing…"; $("msg").innerHTML = "";
  try {
    S.a = await api(`/api/analyze/${encodeURIComponent(t)}?horizon=${$("horizon").value}`);
    S.live = null; S.hover = null;
    history.replaceState(null, "", "#" + t);
    $("empty").hidden = true; $("out").hidden = false;
    renderAll();
    pollLive();
  } catch (e) {
    const b = banner(e.message, "err");
    if (e.suggestion) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "btn sm"; btn.style.marginLeft = "10px"; btn.textContent = `Analyze ${e.suggestion}`;
      btn.onclick = () => openTicker(e.suggestion); b.appendChild(btn);
    }
  } finally { $("go").disabled = false; $("go").textContent = "Analyze"; }
}

function renderAll() {
  const a = S.a;
  if (a.demo) banner(`Showing simulated data for ${a.ticker}: no market-data source answered. ` +
    Object.entries(a.data_errors || {}).map(([k, v]) => `${k}: ${v}`).join(" | ") +
    ` Fix: set a free TWELVEDATA_API_KEY (and optionally FINNHUB_API_KEY) on your host. Open /api/health to test each source.`);
  else if (a.source && a.source !== "yahoo") banner(`Prices from ${a.source}. Fundamentals and news need Yahoo, so they may be limited.`, "ok");
  $("name").textContent = (a.name && a.name !== a.ticker ? a.name + " · " : "") + `${a.ticker} · daily data to ${a.as_of}`;
  renderHeader();
  renderOverview(); renderTechnical(); renderFundamentals(); renderNews(); renderCalc();
  buildCharts();
}

let lastShown = null;
function renderHeader() {
  const a = S.a, q = S.live;
  const price = q ? q.price : a.price;
  const prev = q ? q.previous_close : a.price / (1 + a.change_1d);
  const el = $("price");
  el.textContent = `${fmt(price)} ${a.currency || ""}`;
  if (lastShown != null && price !== lastShown) {
    el.classList.remove("flash-up", "flash-down"); void el.offsetWidth;
    el.classList.add(price > lastShown ? "flash-up" : "flash-down");
    setTimeout(() => el.classList.remove("flash-up", "flash-down"), 60);
  }
  lastShown = price;
  const ch = price - prev;
  $("chg").innerHTML = `<span class="${cls(ch)}">${ch >= 0 ? "+" : ""}${fmt(ch)} (${sgn(price / prev - 1, 2)})</span> <span class="sub">today</span>` +
    (a.change_1y != null ? ` · <span class="${cls(a.change_1y)}">${sgn(a.change_1y)}</span> <span class="sub">1 year</span>` : "");
  $("livetxt").textContent = q ? `${q.demo ? "simulated ticks" : q.delayed ? "last close (no live feed)" : "live · " + q.source} · ${q.time}` : "connecting…";
  $("dot").classList.toggle("off", !q);
}

let polling = false;
async function pollLive() {
  if (polling || !S.a || document.hidden || window.currentTab !== "analyze") return;
  polling = true;
  try {
    const q = await api(`/api/quote/${encodeURIComponent(S.a.ticker)}`);
    if (S.a && q.ticker === S.a.ticker) { S.live = q; renderHeader(); paintMain(); window.checkAlerts && window.checkAlerts({[q.ticker]: q}); }
  } catch { $("dot").classList.add("off"); $("livetxt").textContent = "quote unavailable, retrying"; }
  finally { polling = false; }
}
setInterval(pollLive, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollLive(); });

/* ---------------- overview panels ---------------- */
function renderOverview() {
  const a = S.a, o = a.overall, s = a.signal;
  $("label").textContent = o.label;
  $("label").className = "label " + (o.value > 0.15 ? "up" : o.value < -0.15 ? "down" : "");
  $("needle").style.left = Math.max(2, Math.min(98, 50 + o.value * 50)) + "%";
  $("parts").innerHTML = o.parts.map(p => {
    const w = Math.abs(p.value) * 50;
    return `<div class="part"><span>${p.name} ${(p.weight * 100).toFixed(0)}%</span>
      <div class="bar"><i style="left:${p.value >= 0 ? 50 : 50 - w}%;width:${w}%;background:var(--${p.value >= 0 ? "up" : "down"})"></i></div>
      <span class="num">${p.value >= 0 ? "+" : ""}${p.value.toFixed(2)}</span></div>`;
  }).join("") + `<div class="fine">Technical label: ${esc(s.label)} (score ${s.score > 0 ? "+" : ""}${s.score})</div>`;

  const weak = a.forecast_backtest.samples && a.forecast_backtest.direction_accuracy < 0.55;
  const lag = a.strategy_backtest.available && a.strategy_backtest.strategy_cagr < a.strategy_backtest.hold_cagr;
  $("caution").hidden = !(weak || lag);
  $("caution").textContent = weak
    ? `Low confidence: on this stock's own history the forecast called direction right only ${pct(a.forecast_backtest.direction_accuracy, 0)} of the time. The range is more useful than the label.`
    : "The trend rule behind the technical score did not beat holding this stock in the past. Treat the label with caution.";

  const f = a.forecast;
  kv($("fc"), [
    [`Median in ${f.horizon_days} days`, fmt(f.expected_price)],
    ["Median change", sgn(f.expected_return), cls(f.expected_return)],
    ["90% range", `${fmt(f.low_5)} – ${fmt(f.high_95)}`],
    ["Chance higher", pct(f.prob_up, 0)],
    ["Chance +10% or more", pct(f.prob_up_10, 0)],
    ["Chance −10% or worse", pct(f.prob_down_10, 0)],
  ]);
  $("reasons").innerHTML = s.reasons.map(r =>
    `<li><span class="pts ${cls(r.points)}">${r.points > 0 ? "+" : ""}${r.points.toFixed(2)}</span><span>${esc(r.text)}</span></li>`).join("");
  const k = a.risk;
  kv($("risk"), [
    ["Annual volatility", pct(k.annual_volatility, 0)], ["Worst fall (5y)", pct(k.max_drawdown, 0), "down"],
    ["Bad-day loss (1 in 20)", pct(k.var95_1d)], ["Return / risk (Sharpe)", fmt(k.sharpe)],
    ["52-week range", `${fmt(a.low_52w)} – ${fmt(a.high_52w)}`],
  ]);
  const fb = a.forecast_backtest, sb = a.strategy_backtest, rows = [];
  if (fb.samples) rows.push(["Forecasts tested", fb.samples], ["Real price inside 90% range", pct(fb.band_coverage, 0)], ["Direction called correctly", pct(fb.direction_accuracy, 0)]);
  if (sb.available) rows.push([`Trend rule, ${sb.years}y`, `${pct(sb.strategy_cagr)}/yr`], ["Buy and hold", `${pct(sb.hold_cagr)}/yr`]);
  kv($("bt"), rows);
  $("btnote").textContent = "A direction hit rate near 50% means little edge on direction. The range is the more useful output.";
  const tips = a.suggestions.slice();
  const lv = a.levels;
  if (lv.support[0]) tips.splice(1, 0, {title: "Nearest support", body: `Price has turned near ${fmt(lv.support[0].price)} on ${lv.support[0].touches} swing${lv.support[0].touches > 1 ? 's' : ''}. A close below it would weaken the case.`});
  if (lv.resistance[0]) tips.splice(1, 0, {title: "Nearest resistance", body: `Price has turned near ${fmt(lv.resistance[0].price)} on ${lv.resistance[0].touches} swing${lv.resistance[0].touches > 1 ? 's' : ''}. A close above it would be a breakout signal.`});
  $("steps").innerHTML = tips.map(s => `<div class="step"><h3>${esc(s.title)}</h3><p>${esc(s.body)}</p></div>`).join("");
}

function renderCalc() {
  const a = S.a;
  $("ps-entry").value = a.price.toFixed(2);
  $("ps-stop").value = (a.price - 2 * a.indicators.ATR).toFixed(2);
  calc();
}
function calc() {
  const a = S.a; if (!a) return;
  const port = +$("ps-port").value, risk = +$("ps-risk").value / 100, entry = +$("ps-entry").value, stop = +$("ps-stop").value;
  if (!(entry > stop) || !port) return kv($("ps-out"), [["Stop must be below entry", "", "down"]]);
  const perShare = entry - stop, shares = Math.floor(port * risk / perShare), value = shares * entry, r = perShare;
  kv($("ps-out"), [
    ["Shares to buy", fmt(shares, 0)], ["Position value", `${fmt(value)} (${pct(value / port, 0)} of portfolio)`],
    ["Money at risk", fmt(shares * perShare), "down"],
    ["Target at 2:1", fmt(entry + 2 * r)], ["Target at 3:1", fmt(entry + 3 * r)],
    ["Forecast 95th pct vs entry", `${fmt(a.forecast.high_95)} (${sgn(a.forecast.high_95 / entry - 1, 0)})`],
  ]);
}
["ps-port", "ps-risk", "ps-entry", "ps-stop"].forEach(id => $(id).addEventListener("input", calc));

/* ---------------- technical tab ---------------- */
function renderTechnical() {
  const a = S.a, i = a.indicators, price = a.price;
  const rsiNote = i.RSI > 70 ? "overbought" : i.RSI < 30 ? "oversold" : "neutral";
  kv($("ind"), [
    ["RSI (14)", `${fmt(i.RSI, 0)} · ${rsiNote}`], ["Stochastic %K / %D", `${fmt(i.STOCH_K, 0)} / ${fmt(i.STOCH_D, 0)}`],
    ["Williams %R", fmt(i.WILLR, 0)], ["CCI (20)", fmt(i.CCI, 0)],
    ["MACD / signal", `${fmt(i.MACD)} / ${fmt(i.MACD_SIGNAL)}`],
    ["ADX (trend strength)", `${fmt(i.ADX, 0)} · ${i.ADX > 25 ? "trending" : "no clear trend"}`],
    ["+DI / −DI", `${fmt(i.PLUS_DI, 0)} / ${fmt(i.MINUS_DI, 0)}`],
    ["SMA 20 / 50 / 200", `${fmt(i.SMA20)} / ${fmt(i.SMA50)} / ${fmt(i.SMA200)}`],
    ["Bollinger band", `${fmt(i.BB_LOW)} – ${fmt(i.BB_UP)}`], ["ATR (daily range)", `${fmt(i.ATR)} (${pct(i.ATR / price)})`],
  ]);
  const lv = a.levels, rows = [];
  lv.resistance.slice().reverse().forEach(l => rows.push([`Resistance (${l.touches} touches)`, fmt(l.price), "down"]));
  rows.push(["Current price", fmt(price)]);
  lv.support.forEach(l => rows.push([`Support (${l.touches} touches)`, fmt(l.price), "up"]));
  kv($("sr"), rows);
  $("srnote").textContent = lv.resistance.length ? "Levels come from swing highs and lows of the past year; more touches means a stronger level." : "No resistance above: the price is at a 1-year high. Support levels are listed below the price.";
  const fb = a.fibonacci;
  kv($("fib"), fb.levels.map(l => [`${(l.ratio * 100).toFixed(1)}%`, fmt(l.price), Math.abs(l.price - price) / price < 0.015 ? "up" : ""]));
  $("fibnote").textContent = `Based on the last 120 days (${fmt(fb.low)} to ${fmt(fb.high)}, ${fb.uptrend ? "uptrend: pullback levels" : "downtrend: bounce levels"}). Highlighted levels are within 1.5% of the price.`;
  $("pat").innerHTML = a.patterns.length ? a.patterns.map(p =>
    `<div style="margin-bottom:8px"><div class="row" style="gap:8px"><b>${esc(p.name)}</b>${badge(p.bias)}<span class="sub">${p.date}</span></div><div class="sub">${esc(p.note)}</div></div>`).join("")
    : `<span class="sub">No notable patterns in the last 5 sessions.</span>`;
  const v = a.volume;
  kv($("vol"), [["Today vs 20-day average", v.vs_avg20 ? `${fmt(v.vs_avg20, 2)}x` : "n/a"], ["On-balance volume trend", v.obv_rising ? "Rising (accumulation)" : "Falling (distribution)", v.obv_rising ? "up" : "down"]]);
}

/* ---------------- fundamentals tab ---------------- */
const unit = (v, kind) => kind === "x" ? fmt(v) + "x" : kind === "%" ? pct(v) : kind === "$" ? compact(v) : fmt(v);
function renderFundamentals() {
  const f = S.a.fundamentals, el = $("sub-fundamentals"), price = S.a.price;
  if (!f.available) { el.innerHTML = `<div class="panel sub">Fundamental data is not available for this symbol (common for ETFs and indices).</div>`; return; }
  let h = `<section class="panel"><div class="row" style="justify-content:space-between"><div><b>${esc(f.sector || "")}</b> <span class="sub">${esc(f.industry || "")}</span></div>${badge(f.score.label + " fundamentals")}</div>
    <p class="sub" style="margin:8px 0 0">${esc(f.summary)}</p></section>`;
  if (f.fair_values.length) {
    h += `<section class="panel"><h2>What might it be worth?</h2><div class="fv">` + f.fair_values.map(v => {
      const lo = Math.min(price, v.value) * 0.85, hi = Math.max(price, v.value) * 1.15;
      const pos = x => ((x - lo) / (hi - lo) * 100).toFixed(1);
      return `<div><div class="sub">${esc(v.method)}</div><div class="big num">${fmt(v.value)}</div>
        <div class="${cls(v.upside)} num">${sgn(v.upside, 0)} vs price</div>
        <div class="rangebar"><i style="left:${pos(price)}%" title="price"></i><b style="left:${pos(v.value)}%" title="value"></b></div>
        <div class="fine">${esc(v.note)}</div></div>`;
    }).join("") + `</div><p class="fine" style="margin-bottom:0">Black marker: current price. Colored marker: estimate. These models swing widely with their inputs, so use them as a sanity check, not a target.</p></section>`;
  }
  const an = f.analyst;
  if (an) {
    const lo = an.target_low, hi = an.target_high;
    h += `<section class="panel"><h2>Analyst view</h2><div class="kv num">
      <span>Consensus</span><span>${esc((an.consensus || "n/a").replace("_", " "))}${an.count ? ` (${an.count} analysts)` : ""}</span>
      <span>Mean target</span><span>${fmt(an.target_mean)} (${sgn(an.target_mean / price - 1, 0)})</span>
      <span>Target range</span><span>${fmt(lo)} – ${fmt(hi)}</span></div></section>`;
  }
  h += `<div class="cols">` + Object.entries(f.groups).filter(([, r]) => r.length).map(([g, rows]) =>
    `<section class="panel"><h2>${g}</h2><div class="kv num">${rows.map(r => `<span>${r.label}</span><span>${unit(r.value, r.kind)}</span>`).join("")}</div></section>`).join("") + `</div>`;
  h += `<section class="panel"><h2>Why the fundamental score says this</h2><ul class="reasons">${f.score.reasons.map(r =>
    `<li><span class="pts ${cls(r.points)}">${r.points > 0 ? "+" : ""}${r.points.toFixed(1)}</span><span>${esc(r.text)}</span></li>`).join("")}</ul></section>`;
  el.innerHTML = h;
}

/* ---------------- news tab ---------------- */
function renderNews() {
  const n = S.a.news, el = $("sub-news");
  if (!n.available) { el.innerHTML = `<div class="panel sub">No recent headlines found for this symbol.</div>`; return; }
  const when = iso => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString(undefined, {month: "short", day: "numeric"}); };
  el.innerHTML = `<section class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Headline sentiment</h2>${badge(n.label)}</div>
    <div class="kv num" style="margin-top:10px"><span>Positive / neutral / negative</span><span>${n.counts.positive} / ${n.counts.neutral} / ${n.counts.negative}</span></div>
    <p class="fine" style="margin-bottom:0">Scored with a finance word list. It misses sarcasm and context, so read the headlines.</p></section>
    <section class="panel news">${n.items.map(i => {
      const safe = /^https?:\/\//.test(i.url || "");
      return `<div class="news-item"><div class="sub num">${when(i.published)}<br>${esc(i.source || "")}</div><div>
        ${safe ? `<a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : `<b>${esc(i.title)}</b>`}
        ${i.summary ? `<div class="sub">${esc(i.summary)}</div>` : ""} ${badge(i.score > 0 ? "Positive" : i.score < 0 ? "Negative" : "Neutral")}</div></div>`;
    }).join("")}</section>`;
}

/* ---------------- charts ---------------- */
const CH = {main: 380, panel: 105, L: 8, R: 58};
let cv = {}, geo = null;

function buildChartBar() {
  const seg = (name, opts, cur, key) => `<span class="seg" role="group" aria-label="${name}">${opts.map(([v, l]) => `<button type="button" data-${key}="${v}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join("")}</span>`;
  $("chartbar").innerHTML =
    seg("Range", [[63, "3M"], [126, "6M"], [252, "1Y"], [504, "2Y"], [1260, "5Y"]], S.range, "range") +
    seg("Type", [["candle", "Candles"], ["line", "Line"]], S.type, "type") +
    `<span class="row" style="gap:4px 12px">${Object.entries(OVERLAYS).map(([k, l]) => `<label><input type="checkbox" data-ov="${k}" ${S.ov[k] ? "checked" : ""}>${l}</label>`).join("")}</span>` +
    `<span class="row" style="gap:4px 12px">${Object.entries(PANELS).map(([k, l]) => `<label><input type="checkbox" data-pn="${k}" ${S.pn[k] ? "checked" : ""}>${l}</label>`).join("")}</span>`;
}
$("chartbar").addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.range) S.range = +b.dataset.range;
  if (b.dataset.type) S.type = b.dataset.type;
  buildChartBar(); buildCharts();
});
$("chartbar").addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.ov) { S.ov[t.dataset.ov] = t.checked; store.set("ov", S.ov); }
  if (t.dataset.pn) { S.pn[t.dataset.pn] = t.checked; store.set("pn", S.pn); }
  buildCharts();
});

function view() {
  const sr = S.a.series, n = sr.close.length, r = Math.min(S.range, n), st = n - r;
  const get = k => sr[k].slice(st);
  const h = S.ov.fc ? S.a.forecast.horizon_days : 0;
  return {r, h, total: r + h, st, get, dates: sr.dates.slice(st)};
}

function buildCharts() {
  if (!S.a || $("sub-overview").hidden) return;
  buildChartBar();
  const box = $("charts"), W = box.clientWidth || 700;
  box.innerHTML = ""; cv = {};
  const kinds = ["main", ...Object.keys(PANELS).filter(k => S.pn[k])];
  let top = 0;
  kinds.forEach(k => {
    const c = document.createElement("canvas"), h = k === "main" ? CH.main : CH.panel;
    c.style.height = h + "px"; box.appendChild(c); cv[k] = c;
    if (k !== "main") {
      const l = document.createElement("div"); l.className = "pane-label"; l.textContent = PANELS[k];
      l.style.top = (top + 4) + "px"; box.appendChild(l);
    }
    top += h;
  });
  const x = document.createElement("div"); x.className = "xhair"; x.id = "xhair"; box.appendChild(x);
  const t = document.createElement("div"); t.className = "tip"; t.id = "tip"; box.appendChild(t);
  buildLegend(); paintAll();
}

function buildLegend() {
  const item = (c, l, h = 3) => `<span><i style="background:${c};height:${h}px"></i>${l}</span>`;
  $("legend").innerHTML = item("var(--c-price)", "Price") +
    (S.ov.sma20 ? item("var(--c-sma20)", "SMA 20") : "") + (S.ov.sma50 ? item("var(--c-sma50)", "SMA 50") : "") +
    (S.ov.sma200 ? item("var(--c-sma200)", "SMA 200") : "") + (S.ov.bb ? item("var(--c-bb)", "Bollinger") : "") +
    (S.ov.fc ? item("var(--fan2)", "Forecast 25–75%", 8) + item("var(--fan1)", "5–95%", 8) : "") +
    item("var(--accent)", "Live price");
}

function setup(canvas) {
  const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  return {g, W, H};
}
const priceFmt = v => fmt(v, Math.abs(v) >= 100 ? 0 : 2);

function paintAll() { if (!S.a) return; paintMain(); Object.keys(cv).filter(k => k !== "main").forEach(paintPanel); }

function paintMain() {
  if (!cv.main || !S.a) return;
  const {g, W, H} = setup(cv.main), V = view(), a = S.a;
  const T = 10, B = 24, L = CH.L, R = CH.R, plotW = W - L - R;
  const X = i => L + (i + 0.5) / V.total * plotW;
  const O = V.get("open"), Hh = V.get("high"), Lw = V.get("low"), C = V.get("close");
  let lo = Math.min(...Lw), hi = Math.max(...Hh);
  const grow = arr => arr.forEach(v => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
  if (S.ov.bb) { grow(V.get("bb_up")); grow(V.get("bb_low")); }
  if (S.ov.fc) { grow(a.forecast.bands["5"]); grow(a.forecast.bands["95"]); }
  const livePx = S.live ? S.live.price : null;
  if (livePx) { lo = Math.min(lo, livePx); hi = Math.max(hi, livePx); }
  const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
  const Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  geo = {X, L, R, W, V, plotW};

  g.font = "11px " + css("--mono"); g.lineWidth = 1;
  for (let t = 0; t <= 5; t++) {
    const v = lo + (hi - lo) * t / 5, yy = Y(v);
    g.strokeStyle = css("--line"); g.beginPath(); g.moveTo(L, yy); g.lineTo(W - R, yy); g.stroke();
    g.fillStyle = css("--muted"); g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(priceFmt(v), W - R + 6, yy);
  }
  g.textAlign = "center"; g.textBaseline = "top"; g.fillStyle = css("--muted");
  [0, .33, .66, 1].forEach(p => { const i = Math.min(V.r - 1, Math.round(p * (V.r - 1))); g.fillText(V.dates[i].slice(0, 7), Math.min(Math.max(X(i), 30), W - R - 30), H - B + 6); });

  if (S.ov.bb) {
    const up = V.get("bb_up"), dn = V.get("bb_low");
    g.fillStyle = "rgba(120,140,140,.08)"; g.beginPath(); let s = false;
    up.forEach((v, i) => { if (v == null) return; s ? g.lineTo(X(i), Y(v)) : (g.moveTo(X(i), Y(v)), s = true); });
    for (let i = dn.length - 1; i >= 0; i--) if (dn[i] != null) g.lineTo(X(i), Y(dn[i]));
    g.closePath(); g.fill();
    line(g, up, X, Y, css("--c-bb"), 1); line(g, dn, X, Y, css("--c-bb"), 1);
  }
  if (S.ov.fib) {
    g.setLineDash([3, 4]); g.lineWidth = 1;
    a.fibonacci.levels.forEach(l => {
      if (l.price < lo || l.price > hi) return;
      g.strokeStyle = "#c58a00"; g.beginPath(); g.moveTo(L, Y(l.price)); g.lineTo(W - R, Y(l.price)); g.stroke();
      g.fillStyle = "#c58a00"; g.textAlign = "left"; g.textBaseline = "bottom"; g.fillText((l.ratio * 100).toFixed(1) + "%", L + 4, Y(l.price) - 1);
    });
    g.setLineDash([]);
  }
  if (S.ov.lv) {
    [...a.levels.support.map(l => [l, "--up"]), ...a.levels.resistance.map(l => [l, "--down"])].forEach(([l, c]) => {
      if (l.price < lo || l.price > hi) return;
      g.strokeStyle = css(c); g.globalAlpha = .55; g.lineWidth = 1 + Math.min(l.touches, 4) * .5;
      g.beginPath(); g.moveTo(L, Y(l.price)); g.lineTo(W - R, Y(l.price)); g.stroke(); g.globalAlpha = 1;
    });
  }
  if (S.ov.fc) {
    const F = a.forecast.bands, i0 = V.r - 1, h = V.h;
    const fan = (p, q, col) => {
      g.fillStyle = col; g.beginPath(); g.moveTo(X(i0), Y(C[i0]));
      F[p].forEach((v, k) => g.lineTo(X(i0 + 1 + k), Y(v)));
      for (let k = h - 1; k >= 0; k--) g.lineTo(X(i0 + 1 + k), Y(F[q][k]));
      g.closePath(); g.fill();
    };
    fan("5", "95", css("--fan1")); fan("25", "75", css("--fan2"));
    g.strokeStyle = css("--accent"); g.setLineDash([5, 4]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(i0), Y(C[i0]));
    F["50"].forEach((v, k) => g.lineTo(X(i0 + 1 + k), Y(v))); g.stroke(); g.setLineDash([]);
    g.strokeStyle = css("--line"); g.beginPath(); g.moveTo(X(i0), T); g.lineTo(X(i0), H - B); g.stroke();
  }
  if (S.ov.sma200) line(g, V.get("sma200"), X, Y, css("--c-sma200"), 1.3);
  if (S.ov.sma50) line(g, V.get("sma50"), X, Y, css("--c-sma50"), 1.3);
  if (S.ov.sma20) line(g, V.get("sma20"), X, Y, css("--c-sma20"), 1.3);

  if (S.type === "candle") {
    const cw = Math.max(1, Math.min(12, plotW / V.total * 0.7));
    for (let i = 0; i < V.r; i++) {
      const up = C[i] >= O[i], col = css(up ? "--up" : "--down");
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.beginPath(); g.moveTo(X(i), Y(Hh[i])); g.lineTo(X(i), Y(Lw[i])); g.stroke();
      const y1 = Y(Math.max(O[i], C[i])), y2 = Y(Math.min(O[i], C[i]));
      g.fillRect(X(i) - cw / 2, y1, cw, Math.max(1, y2 - y1));
    }
  } else line(g, C, X, Y, css("--c-price"), 1.8);

  if (livePx) {
    g.strokeStyle = css("--accent"); g.lineWidth = 1; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(L, Y(livePx)); g.lineTo(W - R, Y(livePx)); g.stroke(); g.setLineDash([]);
    g.fillStyle = css("--accent"); g.fillRect(W - R, Y(livePx) - 9, R - 2, 18);
    g.fillStyle = css("--accent-ink"); g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(priceFmt(livePx), W - R + 5, Y(livePx));
  }
}

function line(g, arr, X, Y, col, w) {
  g.strokeStyle = col; g.lineWidth = w; g.beginPath(); let s = false;
  arr.forEach((v, i) => { if (v == null) return; s ? g.lineTo(X(i), Y(v)) : (g.moveTo(X(i), Y(v)), s = true); });
  g.stroke();
}

function paintPanel(kind) {
  const {g, W, H} = setup(cv[kind]), V = view(), L = CH.L, R = CH.R, T = 16, B = 4, plotW = W - L - R;
  const X = i => L + (i + 0.5) / V.total * plotW;
  const lines = [], bars = [], guides = [];
  let lo, hi;
  if (kind === "volume") {
    const v = V.get("volume"), c = V.get("close"), o = V.get("open"); lo = 0; hi = Math.max(...v) * 1.05;
    bars.push({v, color: i => css(c[i] >= o[i] ? "--up" : "--down"), alpha: .55});
  } else if (kind === "rsi") { lo = 0; hi = 100; lines.push({v: V.get("rsi"), c: css("--c-sma200")}); guides.push(30, 70); }
  else if (kind === "stoch") { lo = 0; hi = 100; lines.push({v: V.get("stoch_k"), c: css("--c-sma20")}, {v: V.get("stoch_d"), c: css("--c-sma50")}); guides.push(20, 80); }
  else if (kind === "adx") { lo = 0; hi = Math.max(50, ...V.get("adx").filter(v => v != null), ...V.get("plus_di").filter(v => v != null)) * 1.05;
    lines.push({v: V.get("adx"), c: css("--c-price"), w: 1.8}, {v: V.get("plus_di"), c: css("--up")}, {v: V.get("minus_di"), c: css("--down")}); guides.push(25); }
  else if (kind === "obv") { const v = V.get("obv"); lo = Math.min(...v); hi = Math.max(...v); const p = (hi - lo) * .08 || 1; lo -= p; hi += p; lines.push({v, c: css("--c-sma20"), w: 1.5}); }
  else if (kind === "macd") {
    const m = V.get("macd"), s = V.get("macd_signal"), hs = V.get("macd_hist"), all = [...m, ...s, ...hs].filter(v => v != null);
    hi = Math.max(...all) * 1.1; lo = Math.min(...all) * 1.1; if (hi === lo) { hi += 1; lo -= 1; }
    bars.push({v: hs, color: i => css(hs[i] >= 0 ? "--up" : "--down"), alpha: .5, base: 0});
    lines.push({v: m, c: css("--c-sma20")}, {v: s, c: css("--c-sma50")}); guides.push(0);
  }
  const Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  g.font = "10px " + css("--mono"); g.lineWidth = 1;
  g.strokeStyle = css("--line"); g.beginPath(); g.moveTo(L, 0.5); g.lineTo(W - R, 0.5); g.stroke();
  guides.forEach(v => { g.setLineDash([3, 3]); g.strokeStyle = css("--line"); g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.setLineDash([]);
    g.fillStyle = css("--muted"); g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(String(v), W - R + 6, Y(v)); });
  const bw = Math.max(1, plotW / V.total * 0.7);
  bars.forEach(b => b.v.forEach((v, i) => {
    if (v == null) return; g.globalAlpha = b.alpha; g.fillStyle = b.color(i);
    const y0 = Y(b.base ?? lo), y1 = Y(v); g.fillRect(X(i) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y0 - y1)));
  })); g.globalAlpha = 1;
  lines.forEach(l => line(g, l.v, X, Y, l.c, l.w || 1.3));
  g.fillStyle = css("--muted"); g.textAlign = "left"; g.textBaseline = "top";
  const last = (lines[0] ? lines[0].v : bars[0].v).at(-1);
  if (last != null) g.fillText(kind === "volume" || kind === "obv" ? compact(last) : fmt(last, 1), W - R + 6, T - 12);
}

/* hover */
$("charts").addEventListener("pointermove", e => {
  if (!geo || !S.a) return;
  const box = $("charts"), rect = box.getBoundingClientRect(), px = e.clientX - rect.left;
  const V = geo.V, i = Math.round((px - geo.L) / geo.plotW * V.total - 0.5);
  const tip = $("tip"), xh = $("xhair");
  if (i < 0 || i >= V.total) { tip.style.display = xh.style.display = "none"; return; }
  xh.style.display = "block"; xh.style.left = geo.X(i) + "px";
  let h;
  if (i < V.r) {
    const f = k => V.get(k)[i], chg = i > 0 ? f("close") / V.get("close")[i - 1] - 1 : null;
    h = `<b>${V.dates[i]}</b><br>O ${fmt(f("open"))} &nbsp;H ${fmt(f("high"))}<br>L ${fmt(f("low"))} &nbsp;C ${fmt(f("close"))}${chg != null ? ` <span class="${cls(chg)}">${sgn(chg, 2)}</span>` : ""}<br>Vol ${compact(f("volume"))} · RSI ${fmt(f("rsi"), 0)}`;
  } else {
    const k = i - V.r, b = S.a.forecast.bands;
    h = `<b>Forecast, day +${k + 1}</b><br>Median ${fmt(b["50"][k])}<br>90% range ${fmt(b["5"][k])} – ${fmt(b["95"][k])}`;
  }
  tip.innerHTML = h; tip.style.display = "block";
  const w = tip.offsetWidth; tip.style.left = Math.min(Math.max(geo.X(i) + 12, 4), rect.width - w - 4) + "px"; tip.style.top = "8px";
});
$("charts").addEventListener("pointerleave", () => { $("tip").style.display = "none"; $("xhair").style.display = "none"; });
let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(buildCharts, 120); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintAll);

/* ---------------- export, watchlist button, link ---------------- */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type})), a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("csv").onclick = () => {
  const s = S.a.series, keys = Object.keys(s);
  download(`${S.a.ticker}_analysis.csv`, [keys.join(","), ...s.dates.map((_, i) => keys.map(k => s[k][i] ?? "").join(","))].join("\n"), "text/csv");
};
$("json").onclick = () => { const {series, ...rest} = S.a; download(`${S.a.ticker}_report.json`, JSON.stringify(rest, null, 2), "application/json"); };
$("link").onclick = async () => {
  const url = location.origin + "/#" + S.a.ticker;
  try { await navigator.clipboard.writeText(url); $("link").textContent = "Copied"; } catch { prompt("Copy this link", url); }
  setTimeout(() => $("link").textContent = "Copy link", 1500);
};
$("addwatch").onclick = () => { window.addToWatchlist && window.addToWatchlist(S.a.ticker); $("addwatch").textContent = "Added ✓"; setTimeout(() => $("addwatch").textContent = "+ Watchlist", 1500); };

window.addEventListener("load", () => {
  if (location.hash.length > 1) { $("ticker").value = decodeURIComponent(location.hash.slice(1)); analyze(); }
});
