"""Market data access with caching and an offline demo fallback."""
from __future__ import annotations

import os
import time

import pandas as pd

import analysis as A

FORCE_DEMO = os.environ.get("DEMO") == "1"
_prices: dict[str, tuple[float, tuple]] = {}
_ttl = 600


def load_prices(ticker: str, period: str = "5y"):
    """Return (df, info, is_demo, name, yf_ticker_or_None)."""
    key = f"{ticker}:{period}"
    hit = _prices.get(key)
    if hit and time.time() - hit[0] < _ttl:
        return hit[1]

    result = None
    if not FORCE_DEMO:
        try:
            import yfinance as yf

            t = yf.Ticker(ticker)
            df = t.history(period=period, auto_adjust=True)
            if df is not None and len(df) >= 260:
                try:
                    info = t.info or {}
                except Exception:
                    info = {}
                name = info.get("longName") or info.get("shortName") or ticker
                result = (df[["Open", "High", "Low", "Close", "Volume"]].dropna(), info, False, name, t)
        except Exception:
            result = None
    if result is None:
        result = (A.synthetic_prices(ticker), {}, True, ticker, None)
    _prices[key] = (time.time(), result)
    return result


def closes(tickers: list[str], period: str = "2y") -> tuple[pd.DataFrame, bool]:
    """Aligned close prices for several tickers. Second value is True if any are demo."""
    cols, demo = {}, False
    for t in tickers:
        df, _, d, _, _ = load_prices(t, period)
        s = df["Close"].copy()
        idx = pd.DatetimeIndex(s.index)
        if idx.tz is not None:
            idx = idx.tz_localize(None)
        s.index = idx.normalize()  # align exchanges in different time zones
        cols[t] = s[~s.index.duplicated()]
        demo = demo or d
    out = pd.DataFrame(cols).dropna()
    return out, demo


# ------------------------------------------------------------------ live quotes
_demo_live: dict[str, float] = {}
_quote_cache: dict[str, tuple[float, dict]] = {}


def quote(ticker: str) -> dict:
    """Latest price. Yahoo data is near-real-time (some exchanges are delayed ~15 min).
    Cached for 3 seconds so many browser tabs do not hammer the provider."""
    hit = _quote_cache.get(ticker)
    if hit and time.time() - hit[0] < 3:
        return hit[1]

    out = None
    if not FORCE_DEMO:
        try:
            import yfinance as yf

            fi = yf.Ticker(ticker).fast_info
            price = float(fi["last_price"])
            prev = float(fi["previous_close"])
            out = {"ticker": ticker, "price": price, "previous_close": prev,
                   "change": price - prev, "change_pct": price / prev - 1,
                   "day_high": float(fi["day_high"]) if fi.get("day_high") else None,
                   "day_low": float(fi["day_low"]) if fi.get("day_low") else None,
                   "volume": int(fi["last_volume"]) if fi.get("last_volume") else None,
                   "currency": fi.get("currency"), "demo": False}
        except Exception:
            out = None
    if out is None:  # simulated random-walk ticks so the live view can be tested offline
        import numpy as np

        df, _, _, _, _ = load_prices(ticker)
        prev = float(df["Close"].iloc[-2])
        cur = _demo_live.get(ticker, float(df["Close"].iloc[-1]))
        cur *= 1 + np.random.normal(0, 0.0007)
        _demo_live[ticker] = cur
        out = {"ticker": ticker, "price": cur, "previous_close": prev, "change": cur - prev,
               "change_pct": cur / prev - 1, "day_high": None, "day_low": None, "volume": None,
               "currency": "USD", "demo": True}
    out["time"] = time.strftime("%H:%M:%S", time.gmtime()) + " UTC"
    _quote_cache[ticker] = (time.time(), out)
    return out
