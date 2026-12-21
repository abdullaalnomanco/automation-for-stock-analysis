"""Market data with several providers, in this order:

  history : Yahoo (yfinance) -> Twelve Data (needs TWELVEDATA_API_KEY) -> Stooq -> simulated demo
  quotes  : Yahoo -> Finnhub (needs FINNHUB_API_KEY) -> Twelve Data -> last daily close

Cloud hosts such as Render are often blocked by Yahoo, so a free Twelve Data key
(twelvedata.com) is the reliable fix. Every provider error is kept in ERRORS and
shown in the app, so a failure is never silent.
"""
from __future__ import annotations

import io
import os
import time

import numpy as np
import pandas as pd
import requests

import analysis as A

FORCE_DEMO = os.environ.get("DEMO") == "1"
TD_KEY = os.environ.get("TWELVEDATA_API_KEY", "").strip()
FH_KEY = os.environ.get("FINNHUB_API_KEY", "").strip()
HTTP_TIMEOUT = 10
PERIOD_ROWS = {"6mo": 126, "1y": 252, "2y": 504, "5y": 1260}

class DataUnavailable(Exception):
    """No provider could supply data for this symbol (typo, delisted, or all sources down)."""

    def __init__(self, ticker: str, reasons: dict[str, str]):
        self.ticker, self.reasons = ticker, reasons
        super().__init__(f"No market data found for {ticker}.")


ERRORS: dict[str, str] = {}      # provider -> last error message
SOURCE: dict[str, str] = {}      # ticker -> provider that supplied its history
_prices: dict[str, tuple[float, tuple]] = {}
TTL_OK, TTL_FAIL = 600, 60


def _err(provider: str, exc: Exception | str):
    ERRORS[provider] = (str(exc) or exc.__class__.__name__)[:160]


# ------------------------------------------------------------------- history
def _hist_yahoo(ticker: str, period: str):
    import yfinance as yf

    t = yf.Ticker(ticker)
    df = t.history(period=period, auto_adjust=True)
    if df is None or len(df) < 260:
        raise RuntimeError("Yahoo returned no or too little data")
    try:
        info = t.info or {}
    except Exception:
        info = {}
    return df, info, t


def _hist_twelvedata(ticker: str, period: str):
    if not TD_KEY:
        raise RuntimeError("TWELVEDATA_API_KEY not set")
    r = requests.get("https://api.twelvedata.com/time_series", timeout=HTTP_TIMEOUT,
                     params={"symbol": ticker, "interval": "1day", "outputsize": 1300,
                             "order": "ASC", "apikey": TD_KEY}).json()
    if r.get("status") == "error" or "values" not in r:
        raise RuntimeError(r.get("message", "bad response"))
    df = pd.DataFrame(r["values"])
    df.index = pd.to_datetime(df.pop("datetime"))
    df = df.astype(float).rename(columns=str.capitalize)
    if "Volume" not in df:
        df["Volume"] = 0.0
    meta = r.get("meta", {})
    return df, {"currency": meta.get("currency", "USD")}, None


def _hist_stooq(ticker: str, period: str):
    sym = ticker.lower().replace(".l", ".uk")
    if "." not in sym and not sym.startswith("^"):
        sym += ".us"
    text = requests.get("https://stooq.com/q/d/l/", params={"s": sym, "i": "d"}, timeout=HTTP_TIMEOUT).text
    if not text.startswith("Date"):
        raise RuntimeError((text.strip()[:80]) or "empty response")
    df = pd.read_csv(io.StringIO(text), parse_dates=["Date"], index_col="Date")
    if "Volume" not in df:
        df["Volume"] = 0.0
    if len(df) < 260:
        raise RuntimeError("too little history")
    return df, {}, None


HIST_PROVIDERS = [("yahoo", _hist_yahoo), ("twelvedata", _hist_twelvedata), ("stooq", _hist_stooq)]


def load_prices(ticker: str, period: str = "5y"):
    """Return (df, info, is_demo, name, yfinance_ticker_or_None)."""
    key = f"{ticker}:{period}"
    hit = _prices.get(key)
    if hit and time.time() - hit[0] < (TTL_FAIL if hit[1][2] else TTL_OK):
        return hit[1]

    result, reasons = None, {}
    if not FORCE_DEMO:
        for name, fn in HIST_PROVIDERS:
            try:
                df, info, yft = fn(ticker, period)
                df = df[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Close"]).tail(PERIOD_ROWS.get(period, 1260))
                label = info.get("longName") or info.get("shortName") or ticker
                result = (df, info, False, label, yft)
                SOURCE[ticker] = name
                ERRORS.pop(name, None)
                break
            except Exception as exc:
                _err(name, exc)
                reasons[name] = ERRORS[name]
    if result is None:
        if not FORCE_DEMO:  # never show invented prices unless DEMO=1 was set on purpose
            raise DataUnavailable(ticker, reasons)
        SOURCE[ticker] = "demo"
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
    return pd.DataFrame(cols).dropna(), demo


# -------------------------------------------------------------------- quotes
_demo_live: dict[str, float] = {}
_quote_cache: dict[str, tuple[float, float, dict]] = {}


def _q_yahoo(t: str) -> dict:
    import yfinance as yf

    fi = yf.Ticker(t).fast_info
    price, prev = float(fi["last_price"]), float(fi["previous_close"])
    return {"price": price, "previous_close": prev,
            "day_high": float(fi["day_high"]) if fi.get("day_high") else None,
            "day_low": float(fi["day_low"]) if fi.get("day_low") else None,
            "volume": int(fi["last_volume"]) if fi.get("last_volume") else None,
            "currency": fi.get("currency")}


def _q_finnhub(t: str) -> dict:
    if not FH_KEY:
        raise RuntimeError("FINNHUB_API_KEY not set")
    r = requests.get("https://finnhub.io/api/v1/quote", params={"symbol": t, "token": FH_KEY}, timeout=HTTP_TIMEOUT).json()
    if not r.get("c"):
        raise RuntimeError(r.get("error", "no price for this symbol on the free plan"))
    return {"price": float(r["c"]), "previous_close": float(r["pc"]), "day_high": r.get("h"),
            "day_low": r.get("l"), "volume": None, "currency": "USD"}


def _q_twelvedata(t: str) -> dict:
    if not TD_KEY:
        raise RuntimeError("TWELVEDATA_API_KEY not set")
    r = requests.get("https://api.twelvedata.com/quote", params={"symbol": t, "apikey": TD_KEY}, timeout=HTTP_TIMEOUT).json()
    if r.get("status") == "error" or "close" not in r:
        raise RuntimeError(r.get("message", "bad response"))
    f = lambda k: float(r[k]) if r.get(k) not in (None, "") else None
    return {"price": f("close"), "previous_close": f("previous_close"), "day_high": f("high"),
            "day_low": f("low"), "volume": int(float(r["volume"])) if r.get("volume") else None,
            "currency": r.get("currency")}


QUOTE_PROVIDERS = [("yahoo", _q_yahoo, 3), ("finnhub", _q_finnhub, 5), ("twelvedata", _q_twelvedata, 60)]


def quote(ticker: str) -> dict:
    """Latest price. The first provider that answers wins. Results are cached briefly
    (longer for rate-limited free APIs) so several browser tabs do not exhaust a quota."""
    hit = _quote_cache.get(ticker)
    if hit and time.time() - hit[0] < hit[1]:
        return hit[2]

    out, ttl = None, 3
    df, _, demo, _, _ = load_prices(ticker)
    if not FORCE_DEMO and not demo:
        for name, fn, t_ttl in QUOTE_PROVIDERS:
            try:
                out = fn(ticker)
                out.update(source=name, demo=False, delayed=False)
                ttl = t_ttl
                ERRORS.pop("quote:" + name, None)
                break
            except Exception as exc:
                _err("quote:" + name, exc)
        if out is None:  # real history but no live feed: show the last real close, say so
            last, prev = float(df["Close"].iloc[-1]), float(df["Close"].iloc[-2])
            out = {"price": last, "previous_close": prev, "day_high": None, "day_low": None, "volume": None,
                   "currency": "USD", "source": "last close", "demo": False, "delayed": True}
            ttl = 30
    if out is None:  # whole app is in demo mode: simulated ticks
        prev = float(df["Close"].iloc[-2])
        cur = _demo_live.get(ticker, float(df["Close"].iloc[-1])) * (1 + np.random.normal(0, 0.0007))
        _demo_live[ticker] = cur
        out = {"price": cur, "previous_close": prev, "day_high": None, "day_low": None, "volume": None,
               "currency": "USD", "source": "demo", "demo": True, "delayed": False}
    out.update(ticker=ticker, change=out["price"] - out["previous_close"],
               change_pct=out["price"] / out["previous_close"] - 1,
               time=time.strftime("%H:%M:%S", time.gmtime()) + " UTC")
    _quote_cache[ticker] = (time.time(), ttl, out)
    return out


# --------------------------------------------------------------- diagnostics
def diagnose(ticker: str = "AAPL") -> dict:
    """Try every provider once and report what works. Open /api/health to see it."""
    report = {"keys": {"TWELVEDATA_API_KEY": bool(TD_KEY), "FINNHUB_API_KEY": bool(FH_KEY)},
              "demo_forced": FORCE_DEMO, "history": {}, "quote": {}}
    for name, fn in HIST_PROVIDERS:
        try:
            df = fn(ticker, "5y")[0]
            report["history"][name] = f"ok, {len(df)} rows, last close {float(df['Close'].iloc[-1]):.2f}"
        except Exception as exc:
            report["history"][name] = "FAILED: " + (str(exc) or exc.__class__.__name__)[:200]
    for name, fn, _ in QUOTE_PROVIDERS:
        try:
            report["quote"][name] = f"ok, price {fn(ticker)['price']:.2f}"
        except Exception as exc:
            report["quote"][name] = "FAILED: " + (str(exc) or exc.__class__.__name__)[:200]
    return report
