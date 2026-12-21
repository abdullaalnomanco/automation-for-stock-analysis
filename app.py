"""Stock analyzer web app.  Run:  python app.py   then open http://localhost:5000"""
import os
import re
import time

import numpy as np
from flask import Flask, jsonify, request, send_from_directory

import analysis as A
import data
import fundamentals as F
import news as N
import portfolio as P

app = Flask(__name__, static_folder="static")
_cache: dict[str, tuple[float, dict]] = {}
CACHE_SECONDS = 600
TICKER_RE = re.compile(r"[A-Za-z0-9.\-^=]{1,12}")


def clean(x):
    """Make numpy/NaN JSON-safe."""
    if isinstance(x, dict):
        return {k: clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v) for v in x]
    if isinstance(x, (np.floating, float)):
        return None if not np.isfinite(x) else float(x)
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


ALIASES = {"NVIDIA": "NVDA", "NVDIA": "NVDA", "GOOGLE": "GOOGL", "ALPHABET": "GOOGL", "FACEBOOK": "META",
           "TESLA": "TSLA", "APPLE": "AAPL", "MICROSOFT": "MSFT", "AMAZON": "AMZN", "NETFLIX": "NFLX",
           "AMD": "AMD", "INTEL": "INTC", "DISNEY": "DIS", "COCACOLA": "KO", "PAYPAL": "PYPL", "UBER": "UBER"}


@app.errorhandler(data.DataUnavailable)
def no_data(e):
    hint = ALIASES.get(e.ticker)
    msg = f"No market data found for {e.ticker}."
    msg += (f" Did you mean {hint}?" if hint else
            " Check the spelling: use the ticker symbol (Nvidia is NVDA, Apple is AAPL, Vodafone London is VOD.L).")
    real = {k: v for k, v in e.reasons.items() if "not set" not in v}
    if real:
        msg += " Sources said: " + " | ".join(f"{k}: {v}" for k, v in real.items())
    return jsonify(error=msg, reasons=e.reasons, suggestion=hint), 404


def valid(t: str) -> bool:
    return bool(TICKER_RE.fullmatch(t))


def overall_verdict(tech: dict, fund: dict, nws: dict) -> dict:
    parts = [("Technical", 0.55, max(-1, min(1, tech["score"] / tech["max_score"] * 1.6)))]
    if fund.get("available"):
        s = fund["score"]
        parts.append(("Fundamental", 0.30, max(-1, min(1, s["score"] / s["max_score"] * 1.6))))
    if nws.get("available"):
        parts.append(("News sentiment", 0.15, max(-1, min(1, nws["average"] * 2))))
    wsum = sum(w for _, w, _ in parts)
    comb = sum(w * v for _, w, v in parts) / wsum
    label = ("Strong buy" if comb > 0.45 else "Buy" if comb > 0.15 else "Hold" if comb > -0.15
             else "Sell" if comb > -0.45 else "Strong sell")
    return {"label": label, "value": comb,
            "parts": [{"name": n, "weight": w / wsum, "value": v} for n, w, v in parts]}


@app.get("/api/analyze/<ticker>")
def analyze(ticker: str):
    ticker = ticker.strip().upper()
    if not valid(ticker):
        return jsonify(error="That does not look like a ticker symbol."), 400
    try:
        horizon = max(5, min(int(request.args.get("horizon", 30)), 120))
    except ValueError:
        horizon = 30

    key = f"{ticker}:{horizon}"
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_SECONDS:
        return jsonify(hit[1])

    df, info, demo, name, yft = data.load_prices(ticker, "5y")
    d = A.add_indicators(df)
    last, prev = d.iloc[-1], d.iloc[-2]
    price = float(last["Close"])
    if demo:
        info = F.demo_info(ticker, price)

    fc = A.forecast(d["Close"], horizon)
    risk = A.risk_stats(d["Close"])
    sig = A.score_signal(d, fc, info)
    bt = A.strategy_backtest(d)
    fcbt = A.backtest_forecast(d["Close"], horizon)
    fund = F.build(info, price)
    nws = N.build(yft, ticker, demo)
    overall = overall_verdict(sig, fund, nws)
    tips = A.suggestions(ticker, d, fc, risk, sig, bt, info, demo)

    cols = ["Open", "High", "Low", "Close", "Volume", "SMA20", "SMA50", "SMA200", "BB_UP", "BB_LOW", "RSI",
            "MACD", "MACD_SIGNAL", "MACD_HIST", "STOCH_K", "STOCH_D", "ADX", "PLUS_DI", "MINUS_DI", "OBV"]
    tail = d.iloc[-1260:]
    series = {"dates": [t.strftime("%Y-%m-%d") for t in tail.index]}
    for c in cols:
        series[c.lower()] = tail[c].round(4).tolist()

    year = d.iloc[-260:]
    payload = {
        "ticker": ticker, "name": name, "demo": demo, "currency": info.get("currency", "USD"),
        "as_of": d.index[-1].strftime("%Y-%m-%d"), "price": price,
        "change_1d": float(last["Close"] / prev["Close"] - 1),
        "change_1y": float(last["Close"] / d["Close"].iloc[-253] - 1) if len(d) > 253 else None,
        "high_52w": float(year["High"].max()), "low_52w": float(year["Low"].min()),
        "indicators": {k: float(last[k]) for k in
                       ("RSI", "MACD", "MACD_SIGNAL", "SMA20", "SMA50", "SMA200", "ATR", "BB_UP", "BB_LOW",
                        "STOCH_K", "STOCH_D", "ADX", "PLUS_DI", "MINUS_DI", "WILLR", "CCI")},
        "series": series, "forecast": fc, "risk": risk, "signal": sig, "overall": overall,
        "levels": A.support_resistance(d), "fibonacci": A.fibonacci(d), "patterns": A.candle_patterns(d),
        "volume": A.volume_state(d), "fundamentals": fund, "news": nws,
        "strategy_backtest": bt, "forecast_backtest": fcbt, "suggestions": tips,
        "source": data.SOURCE.get(ticker), "data_errors": {},
    }
    payload = clean(payload)
    _cache[key] = (time.time(), payload)
    return jsonify(payload)


@app.get("/api/health")
def health():
    """Open this URL on your deployed site to see which data providers work."""
    return jsonify(data.diagnose(request.args.get("ticker", "AAPL").upper()))


@app.get("/api/quote/<ticker>")
def quote(ticker: str):
    ticker = ticker.strip().upper()
    if not valid(ticker):
        return jsonify(error="Bad ticker"), 400
    try:
        return jsonify(clean(data.quote(ticker)))
    except Exception as exc:
        return jsonify(error=str(exc)), 502


@app.get("/api/quotes")
def quotes():
    ts = [t.strip().upper() for t in request.args.get("tickers", "").split(",") if valid(t.strip())][:30]
    out = {}
    for t in ts:
        try:
            out[t] = clean(data.quote(t))
        except Exception:
            out[t] = {"ticker": t, "error": True}
    return jsonify(out)


@app.get("/api/watchlist")
def watchlist():
    ts = [t.strip().upper() for t in request.args.get("tickers", "").split(",") if valid(t.strip())][:30]
    return jsonify(clean(P.batch(ts)))


@app.get("/api/compare")
def compare():
    ts = [t.strip().upper() for t in request.args.get("tickers", "").split(",") if valid(t.strip())]
    if len(ts) < 2:
        return jsonify(error="Enter at least two tickers."), 400
    return jsonify(clean(P.compare(ts, request.args.get("period", "2y"))))


@app.post("/api/portfolio")
def portfolio():
    body = request.get_json(silent=True) or {}
    holdings = [h for h in body.get("holdings", []) if valid(str(h.get("ticker", "")))]
    res = P.portfolio(holdings)
    return (jsonify(clean(res)), 400) if "error" in res else jsonify(clean(res))


@app.get("/api/universes")
def universes():
    return jsonify(P.UNIVERSES)


@app.get("/api/screen")
def screen():
    name = request.args.get("universe", "US mega caps")
    ts = P.UNIVERSES.get(name)
    if not ts:
        custom = [t.strip().upper() for t in name.split(",") if valid(t.strip())]
        ts = custom[:40]
    return jsonify(clean(P.batch(ts)))


@app.get("/")
def index():
    return send_from_directory("static", "index.html")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 5000)), debug=False, threaded=True)
