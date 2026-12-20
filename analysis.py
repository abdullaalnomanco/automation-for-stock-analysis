"""Stock analysis engine: indicators, forecast, signal, backtest, suggestions.

Educational tool. Nothing here is financial advice.
"""
from __future__ import annotations

import hashlib
import math

import numpy as np
import pandas as pd

TRADING_DAYS = 252


# ----------------------------------------------------------------- indicators
def add_indicators(df: pd.DataFrame) -> pd.DataFrame:
    d = df.copy()
    c = d["Close"]
    for n in (20, 50, 200):
        d[f"SMA{n}"] = c.rolling(n).mean()
    d["EMA12"] = c.ewm(span=12, adjust=False).mean()
    d["EMA26"] = c.ewm(span=26, adjust=False).mean()
    d["MACD"] = d["EMA12"] - d["EMA26"]
    d["MACD_SIGNAL"] = d["MACD"].ewm(span=9, adjust=False).mean()
    d["MACD_HIST"] = d["MACD"] - d["MACD_SIGNAL"]

    delta = c.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    d["RSI"] = 100 - 100 / (1 + rs)

    mid = c.rolling(20).mean()
    sd = c.rolling(20).std()
    d["BB_UP"], d["BB_LOW"] = mid + 2 * sd, mid - 2 * sd

    tr = pd.concat(
        [d["High"] - d["Low"], (d["High"] - c.shift()).abs(), (d["Low"] - c.shift()).abs()],
        axis=1,
    ).max(axis=1)
    d["ATR"] = tr.ewm(alpha=1 / 14, adjust=False).mean()

    # Stochastic oscillator (14,3), Williams %R, CCI
    lo14, hi14 = d["Low"].rolling(14).min(), d["High"].rolling(14).max()
    rng = (hi14 - lo14).replace(0, np.nan)
    d["STOCH_K"] = 100 * (c - lo14) / rng
    d["STOCH_D"] = d["STOCH_K"].rolling(3).mean()
    d["WILLR"] = -100 * (hi14 - c) / rng
    tp = (d["High"] + d["Low"] + c) / 3
    mad = tp.rolling(20).apply(lambda x: np.abs(x - x.mean()).mean(), raw=True)
    d["CCI"] = (tp - tp.rolling(20).mean()) / (0.015 * mad)

    # ADX (trend strength) with +DI / -DI
    up, down = d["High"].diff(), -d["Low"].diff()
    plus_dm = np.where((up > down) & (up > 0), up, 0.0)
    minus_dm = np.where((down > up) & (down > 0), down, 0.0)
    atr14 = tr.ewm(alpha=1 / 14, adjust=False).mean()
    d["PLUS_DI"] = 100 * pd.Series(plus_dm, index=d.index).ewm(alpha=1 / 14, adjust=False).mean() / atr14
    d["MINUS_DI"] = 100 * pd.Series(minus_dm, index=d.index).ewm(alpha=1 / 14, adjust=False).mean() / atr14
    dx = 100 * (d["PLUS_DI"] - d["MINUS_DI"]).abs() / (d["PLUS_DI"] + d["MINUS_DI"]).replace(0, np.nan)
    d["ADX"] = dx.ewm(alpha=1 / 14, adjust=False).mean()

    # On-balance volume and a 20-day volume average
    d["OBV"] = (np.sign(c.diff()).fillna(0) * d["Volume"]).cumsum()
    d["VOL_AVG20"] = d["Volume"].rolling(20).mean()
    return d


# ---------------------------------------------------- levels and chart patterns
def support_resistance(d: pd.DataFrame, lookback: int = 250, window: int = 8, tol: float = 0.015) -> dict:
    """Swing highs/lows, merged when within `tol` of each other and ranked by touches."""
    x = d.iloc[-lookback:]
    price = float(x["Close"].iloc[-1])
    pts = []
    for i in range(window, len(x) - window):
        seg_h = x["High"].iloc[i - window:i + window + 1]
        seg_l = x["Low"].iloc[i - window:i + window + 1]
        if x["High"].iloc[i] == seg_h.max():
            pts.append(float(x["High"].iloc[i]))
        if x["Low"].iloc[i] == seg_l.min():
            pts.append(float(x["Low"].iloc[i]))
    pts.sort()
    clusters: list[list[float]] = []
    for p in pts:
        if clusters and p / np.mean(clusters[-1]) - 1 < tol:
            clusters[-1].append(p)
        else:
            clusters.append([p])
    levels = [{"price": float(np.mean(c)), "touches": len(c)} for c in clusters]
    below = sorted([l for l in levels if l["price"] < price], key=lambda l: -l["price"])[:3]
    above = sorted([l for l in levels if l["price"] >= price], key=lambda l: l["price"])[:3]
    return {"support": below, "resistance": above}


def fibonacci(d: pd.DataFrame, lookback: int = 120) -> dict:
    x = d.iloc[-lookback:]
    hi, lo = float(x["High"].max()), float(x["Low"].min())
    uptrend = x["High"].idxmax() > x["Low"].idxmin()
    ratios = [0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0]
    span = hi - lo
    levels = [{"ratio": r, "price": hi - span * r if uptrend else lo + span * r} for r in ratios]
    return {"high": hi, "low": lo, "uptrend": bool(uptrend), "levels": levels}


def candle_patterns(d: pd.DataFrame, n: int = 5) -> list[dict]:
    """Classic single and two-candle patterns over the last n sessions."""
    out = []
    x = d.iloc[-(n + 1):]
    for i in range(1, len(x)):
        o, h, l, c = (float(x[k].iloc[i]) for k in ("Open", "High", "Low", "Close"))
        po, pc = float(x["Open"].iloc[i - 1]), float(x["Close"].iloc[i - 1])
        body, rng = abs(c - o), max(h - l, 1e-9)
        upper, lower = h - max(o, c), min(o, c) - l
        date = x.index[i].strftime("%Y-%m-%d")

        def add(name, bias, note):
            out.append({"date": date, "name": name, "bias": bias, "note": note})

        if body / rng < 0.1:
            add("Doji", "neutral", "Open and close nearly equal: indecision.")
        if lower > 2 * body and upper < body and body / rng > 0.05:
            add("Hammer", "bullish", "Long lower wick: buyers rejected lower prices.")
        if upper > 2 * body and lower < body and body / rng > 0.05:
            add("Shooting star", "bearish", "Long upper wick: sellers rejected higher prices.")
        if pc < po and c > o and c >= po and o <= pc:
            add("Bullish engulfing", "bullish", "A green candle fully covers the prior red one.")
        if pc > po and c < o and c <= po and o >= pc:
            add("Bearish engulfing", "bearish", "A red candle fully covers the prior green one.")
    return out[-6:]


def volume_state(d: pd.DataFrame) -> dict:
    last = d.iloc[-1]
    ratio = float(last["Volume"] / last["VOL_AVG20"]) if last["VOL_AVG20"] else None
    obv_slope = float(np.polyfit(np.arange(20), d["OBV"].iloc[-20:].to_numpy(), 1)[0])
    return {"vs_avg20": ratio, "obv_rising": obv_slope > 0}


def risk_stats(close: pd.Series) -> dict:
    r = np.log(close).diff().dropna()
    vol = float(r.std() * math.sqrt(TRADING_DAYS))
    ann_ret = float(r.mean() * TRADING_DAYS)
    sharpe = ann_ret / vol if vol else 0.0
    peak = close.cummax()
    dd = (close / peak - 1).min()
    return {
        "annual_volatility": vol,
        "annual_return": ann_ret,
        "sharpe": float(sharpe),
        "max_drawdown": float(dd),
        "var95_1d": float(np.percentile(r, 5)),
    }


# ------------------------------------------------------------------- forecast
def forecast(close: pd.Series, horizon: int = 30, sims: int = 4000, seed: int = 7) -> dict:
    """Bootstrapped Monte Carlo on recent log returns, with a damped drift.

    Drift is shrunk toward zero because historical mean return is a very
    noisy estimate. The fan chart is the honest output; the median is not a
    promise.
    """
    r = np.log(close).diff().dropna().to_numpy()
    recent = r[-504:] if len(r) > 504 else r
    rng = np.random.default_rng(seed)

    mu = recent.mean() * 0.35  # shrink drift
    centred = recent - recent.mean()
    draws = rng.choice(centred, size=(sims, horizon), replace=True) + mu
    paths = close.iloc[-1] * np.exp(np.cumsum(draws, axis=1))

    pct = {p: np.percentile(paths, p, axis=0) for p in (5, 25, 50, 75, 95)}
    final = paths[:, -1]
    last = float(close.iloc[-1])

    # Simple trend cross-check: regression slope of log price, last 60 days.
    y = np.log(close.iloc[-60:].to_numpy())
    slope = float(np.polyfit(np.arange(len(y)), y, 1)[0])

    return {
        "horizon_days": horizon,
        "bands": {str(p): [round(float(v), 4) for v in arr] for p, arr in pct.items()},
        "expected_price": float(np.median(final)),
        "expected_return": float(np.median(final) / last - 1),
        "low_5": float(np.percentile(final, 5)),
        "high_95": float(np.percentile(final, 95)),
        "prob_up": float((final > last).mean()),
        "prob_down_10": float((final < last * 0.9).mean()),
        "prob_up_10": float((final > last * 1.1).mean()),
        "trend_slope_daily": slope,
    }


def backtest_forecast(close: pd.Series, horizon: int = 30, step: int = 21) -> dict:
    """Walk-forward check: how often did the 5-95 band contain the real price,
    and how often did the median call the direction right?"""
    hits, dir_ok, n = 0, 0, 0
    for end in range(300, len(close) - horizon, step):
        hist = close.iloc[:end]
        f = forecast(hist, horizon, sims=600)
        actual = float(close.iloc[end + horizon - 1])
        last = float(hist.iloc[-1])
        n += 1
        hits += f["low_5"] <= actual <= f["high_95"]
        dir_ok += (f["expected_price"] > last) == (actual > last)
    if n == 0:
        return {"samples": 0}
    return {"samples": n, "band_coverage": hits / n, "direction_accuracy": dir_ok / n}


# --------------------------------------------------------------------- signal
def score_signal(d: pd.DataFrame, fc: dict, info: dict) -> dict:
    last = d.iloc[-1]
    reasons, score = [], 0.0

    def add(points: float, text: str):
        nonlocal score
        score += points
        reasons.append({"points": points, "text": text})

    price = last["Close"]
    if not np.isnan(last["SMA200"]):
        add(1.5 if price > last["SMA200"] else -1.5,
            "Price is " + ("above" if price > last["SMA200"] else "below") + " the 200-day average (long-term trend).")
    if not np.isnan(last["SMA50"]):
        add(1.0 if price > last["SMA50"] else -1.0,
            "Price is " + ("above" if price > last["SMA50"] else "below") + " the 50-day average (medium-term trend).")
        if not np.isnan(last["SMA200"]):
            golden = last["SMA50"] > last["SMA200"]
            add(0.5 if golden else -0.5,
                "50-day average is " + ("above" if golden else "below") + " the 200-day average.")

    rsi = last["RSI"]
    if rsi >= 70:
        add(-1.0, f"RSI {rsi:.0f}: overbought, a pullback is more likely.")
    elif rsi <= 30:
        add(1.0, f"RSI {rsi:.0f}: oversold, a bounce is more likely.")
    else:
        add(0.0, f"RSI {rsi:.0f}: neutral momentum.")

    hist = last["MACD_HIST"]
    add(0.75 if hist > 0 else -0.75,
        "MACD is " + ("above" if hist > 0 else "below") + " its signal line (momentum " + ("rising" if hist > 0 else "falling") + ").")

    k = last["STOCH_K"]
    if not np.isnan(k):
        if k > 80 and last["STOCH_K"] < last["STOCH_D"]:
            add(-0.5, f"Stochastic {k:.0f}: overbought and turning down.")
        elif k < 20 and last["STOCH_K"] > last["STOCH_D"]:
            add(0.5, f"Stochastic {k:.0f}: oversold and turning up.")

    adx = last["ADX"]
    if not np.isnan(adx) and adx > 25:
        strong_up = last["PLUS_DI"] > last["MINUS_DI"]
        add(0.5 if strong_up else -0.5,
            f"ADX {adx:.0f}: a strong {'up' if strong_up else 'down'}trend is in place.")

    vs = volume_state(d)
    if vs["obv_rising"] and price > last["SMA20"]:
        add(0.5, "On-balance volume is rising: volume is flowing into the stock.")
    elif (not vs["obv_rising"]) and price < last["SMA20"]:
        add(-0.5, "On-balance volume is falling: volume is flowing out of the stock.")

    if fc["prob_up"] >= 0.55:
        add(1.0, f"Simulation puts the chance of a higher price in {fc['horizon_days']} days at {fc['prob_up']*100:.0f}%.")
    elif fc["prob_up"] <= 0.45:
        add(-1.0, f"Simulation puts the chance of a higher price in {fc['horizon_days']} days at only {fc['prob_up']*100:.0f}%.")

    pe = info.get("trailingPE")
    if isinstance(pe, (int, float)) and pe > 0:
        if pe > 40:
            add(-0.5, f"P/E of {pe:.1f} is high, so expectations are demanding.")
        elif pe < 15:
            add(0.5, f"P/E of {pe:.1f} is low relative to the broad market.")

    if score >= 3:
        label = "Strong buy"
    elif score >= 1.25:
        label = "Buy"
    elif score > -1.25:
        label = "Hold"
    elif score > -3:
        label = "Sell"
    else:
        label = "Strong sell"

    return {"label": label, "score": round(score, 2), "max_score": 7.75, "reasons": reasons}


def strategy_backtest(d: pd.DataFrame) -> dict:
    """Trend + RSI rule vs buy and hold on the same history (no costs)."""
    x = d.dropna(subset=["SMA50", "SMA200", "RSI"]).copy()
    if len(x) < 100:
        return {"available": False}
    long = (x["Close"] > x["SMA200"]) & (x["SMA50"] > x["SMA200"]) & (x["RSI"] < 75)
    pos = long.shift(1).fillna(False).astype(float)  # act next day
    ret = x["Close"].pct_change().fillna(0)
    strat = (1 + ret * pos).cumprod()
    hold = (1 + ret).cumprod()
    years = len(x) / TRADING_DAYS
    cagr = lambda s: float(s.iloc[-1] ** (1 / years) - 1)
    mdd = lambda s: float((s / s.cummax() - 1).min())
    return {
        "available": True,
        "years": round(years, 1),
        "strategy_cagr": cagr(strat),
        "hold_cagr": cagr(hold),
        "strategy_max_drawdown": mdd(strat),
        "hold_max_drawdown": mdd(hold),
        "time_in_market": float(pos.mean()),
    }


# ---------------------------------------------------------------- suggestions
def suggestions(ticker: str, d: pd.DataFrame, fc: dict, risk: dict, sig: dict,
                bt: dict, info: dict, demo: bool) -> list[dict]:
    last = d.iloc[-1]
    price = float(last["Close"])
    atr = float(last["ATR"])
    out: list[dict] = []

    stop = price - 2 * atr
    out.append({
        "title": "Set a stop-loss before you buy",
        "body": f"A common rule is 2x the average daily range (ATR). That puts a stop near {stop:,.2f}, "
                f"about {2*atr/price*100:.1f}% below the current price.",
    })
    out.append({
        "title": "Size the position by risk, not by hunch",
        "body": f"If you accept losing 1% of your portfolio on this trade, buy "
                f"(1% of portfolio) / {2*atr:,.2f} shares. Example: on a 10,000 portfolio that is "
                f"{100/(2*atr):.0f} shares.",
    })
    if risk["annual_volatility"] > 0.45:
        out.append({"title": "Volatility is very high",
                    "body": f"Annual volatility is {risk['annual_volatility']*100:.0f}%. Consider a smaller position or staging entries over several weeks."})
    if last["RSI"] > 70:
        out.append({"title": "Wait for a pullback",
                    "body": "RSI is overbought. Buying in three tranches over a few weeks reduces the damage if price dips."})
    if last["RSI"] < 30:
        out.append({"title": "Check why it fell",
                    "body": "Oversold can mean opportunity or a broken business. Read the latest earnings and news before acting."})
    if bt.get("available") and bt["strategy_cagr"] < bt["hold_cagr"]:
        out.append({"title": "The trend rule did not beat buy and hold here",
                    "body": f"Over {bt['years']} years the rule returned {bt['strategy_cagr']*100:.1f}%/yr vs "
                            f"{bt['hold_cagr']*100:.1f}%/yr for holding, though with a smaller worst drop "
                            f"({bt['strategy_max_drawdown']*100:.0f}% vs {bt['hold_max_drawdown']*100:.0f}%)."})
    out.append({"title": "Compare against an index fund",
                "body": "Run the same analysis on SPY or VWRL. If this stock cannot beat the index on risk-adjusted return, the index is the simpler choice."})
    out.append({"title": "Read the filings and the latest news yourself",
                "body": "The model scores headlines with a word list and fundamentals with fixed rules. Before buying, read the latest earnings report and the news behind any red flags."})
    out.append({"title": "Diversify",
                "body": "Keep any single stock to a modest share of your portfolio, and avoid holding several that move together (for example, many large US tech names)."})
    out.append({"title": "Set price alerts instead of watching the screen",
                "body": f"Alert at the stop ({stop:,.2f}) and at the simulated upside ({fc['high_95']:,.2f}). Re-run this analysis monthly or after earnings."})
    if demo:
        out.insert(0, {"title": "You are looking at demo data",
                       "body": "Live market data could not be fetched, so prices are simulated. Run the app on a machine with internet access for real quotes."})
    return out


# ------------------------------------------------------------------ demo data
def synthetic_prices(ticker: str, days: int = 1260) -> pd.DataFrame:
    """Deterministic fake OHLCV so the app runs offline. Clearly flagged in UI."""
    seed = int(hashlib.sha256(ticker.upper().encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    drift = rng.uniform(0.00005, 0.0006)
    vol = rng.uniform(0.012, 0.03)
    r = rng.normal(drift, vol, days)
    close = rng.uniform(20, 400) * np.exp(np.cumsum(r))
    idx = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=days)
    spread = np.abs(rng.normal(0, vol / 1.5, days))
    high = close * (1 + spread)
    low = close * (1 - spread)
    open_ = np.r_[close[0], close[:-1]] * (1 + rng.normal(0, vol / 4, days))
    volume = rng.integers(2_000_000, 40_000_000, days)
    return pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx)
