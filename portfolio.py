"""Multi-stock tools: compare, portfolio risk, screener, watchlist summaries."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd

import analysis as A
import data

BENCHMARK = "SPY"

UNIVERSES = {
    "US mega caps": ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "BRK-B", "JPM",
                     "V", "UNH", "XOM", "LLY", "WMT", "MA", "COST", "HD", "PG", "NFLX"],
    "US dividend": ["KO", "PEP", "JNJ", "PG", "MCD", "VZ", "T", "XOM", "CVX", "IBM", "MMM", "O", "ABBV", "MO"],
    "UK FTSE": ["VOD.L", "HSBA.L", "BP.L", "SHEL.L", "AZN.L", "ULVR.L", "GSK.L", "RIO.L", "BARC.L", "LLOY.L"],
    "ETFs": ["SPY", "QQQ", "IWM", "VTI", "VOO", "GLD", "TLT", "XLK", "XLE", "XLF"],
}


def summary(ticker: str) -> dict:
    """Small card of signals used by watchlist and screener."""
    df, info, demo, name, _ = data.load_prices(ticker, "2y")
    d = A.add_indicators(df)
    last, prev = d.iloc[-1], d.iloc[-2]
    fc = A.forecast(d["Close"], 30, sims=800)
    sig = A.score_signal(d, fc, info)
    return {
        "ticker": ticker, "name": name, "demo": demo, "price": float(last["Close"]),
        "change_1d": float(last["Close"] / prev["Close"] - 1),
        "change_1m": float(last["Close"] / d["Close"].iloc[-22] - 1),
        "change_1y": float(last["Close"] / d["Close"].iloc[-253] - 1) if len(d) > 253 else None,
        "rsi": float(last["RSI"]), "adx": float(last["ADX"]),
        "above_sma200": bool(last["Close"] > last["SMA200"]) if not np.isnan(last["SMA200"]) else None,
        "signal": sig["label"], "score": sig["score"],
        "prob_up_30d": fc["prob_up"],
        "pe": info.get("trailingPE"),
    }


def batch(tickers: list[str]) -> list[dict]:
    def one(t):
        try:
            return summary(t)
        except Exception as exc:
            return {"ticker": t, "error": str(exc)}

    with ThreadPoolExecutor(max_workers=8) as ex:
        return list(ex.map(one, tickers))


def compare(tickers: list[str], period: str = "2y") -> dict:
    tickers = list(dict.fromkeys(tickers))[:6]
    allt = tickers + ([BENCHMARK] if BENCHMARK not in tickers else [])
    px, demo = data.closes(allt, period)
    norm = px / px.iloc[0] * 100
    rets = np.log(px).diff().dropna()
    corr = rets[tickers].corr()
    bench = rets[BENCHMARK]
    rows = []
    for t in tickers:
        r = rets[t]
        beta = float(np.cov(r, bench)[0, 1] / bench.var()) if bench.var() else None
        vol = float(r.std() * np.sqrt(A.TRADING_DAYS))
        ann = float(r.mean() * A.TRADING_DAYS)
        rows.append({"ticker": t, "total_return": float(px[t].iloc[-1] / px[t].iloc[0] - 1),
                     "annual_volatility": vol, "sharpe": ann / vol if vol else 0.0, "beta": beta,
                     "max_drawdown": float((px[t] / px[t].cummax() - 1).min())})
    return {"demo": demo, "benchmark": BENCHMARK, "dates": [d.strftime("%Y-%m-%d") for d in norm.index],
            "series": {t: norm[t].round(3).tolist() for t in allt},
            "correlation": {"labels": tickers, "matrix": corr.round(3).values.tolist()},
            "stats": rows}


def portfolio(holdings: list[dict]) -> dict:
    """holdings: [{ticker, shares, cost}] where cost is the average buy price per share."""
    holdings = [h for h in holdings if h.get("ticker") and float(h.get("shares", 0)) > 0][:25]
    if not holdings:
        return {"error": "Add at least one holding."}
    tickers = [h["ticker"].upper() for h in holdings]
    px, demo = data.closes(tickers, "2y")
    last = px.iloc[-1]
    pos = []
    for h in holdings:
        t = h["ticker"].upper()
        sh, cost = float(h["shares"]), float(h.get("cost") or 0)
        val = sh * float(last[t])
        pos.append({"ticker": t, "shares": sh, "cost": cost, "price": float(last[t]), "value": val,
                    "pnl": val - sh * cost if cost else None,
                    "pnl_pct": float(last[t] / cost - 1) if cost else None})
    total = sum(p["value"] for p in pos)
    for p in pos:
        p["weight"] = p["value"] / total

    w = np.array([p["weight"] for p in pos])
    rets = np.log(px[[p["ticker"] for p in pos]]).diff().dropna()
    cov = rets.cov().values * A.TRADING_DAYS
    port_vol = float(np.sqrt(w @ cov @ w))
    single = float(np.sqrt(np.diag(cov)) @ w)  # vol if nothing diversified
    port_ret = (rets.values @ w)
    curve = np.exp(np.cumsum(port_ret))
    dd = float((curve / np.maximum.accumulate(curve) - 1).min())
    contrib = (cov @ w) * w / (w @ cov @ w) if port_vol else w
    for p, c in zip(pos, contrib):
        p["risk_share"] = float(c)

    corr = rets.corr().values
    avg_corr = float((corr.sum() - len(corr)) / (len(corr) ** 2 - len(corr))) if len(corr) > 1 else None
    cost_total = sum(p["shares"] * p["cost"] for p in pos if p["cost"])
    warnings = []
    top = max(pos, key=lambda p: p["weight"])
    if top["weight"] > 0.35 and len(pos) > 1:
        warnings.append(f"{top['ticker']} is {top['weight']*100:.0f}% of the portfolio. Consider trimming below about 25%.")
    if len(pos) == 1:
        warnings.append("One holding means no diversification. A single bad quarter hits the whole portfolio.")
    if avg_corr is not None and avg_corr > 0.7:
        warnings.append(f"Holdings are highly correlated (average {avg_corr:.2f}): they tend to fall together.")
    if port_vol > 0.35:
        warnings.append(f"Portfolio volatility is {port_vol*100:.0f}% a year, which is high.")
    if len(pos) >= 2 and avg_corr is not None and avg_corr < 0.4:
        warnings.append("Good spread: holdings are fairly uncorrelated, which lowers overall risk.")

    return {"demo": demo, "total_value": total, "total_cost": cost_total or None,
            "total_pnl": total - cost_total if cost_total else None,
            "annual_volatility": port_vol, "diversification_benefit": 1 - port_vol / single if single else 0,
            "max_drawdown": dd, "avg_correlation": avg_corr,
            "var95_1d_value": float(np.percentile(port_ret, 5) * total),
            "positions": sorted(pos, key=lambda p: -p["value"]), "warnings": warnings}
