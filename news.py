"""Headlines and a simple finance-word sentiment score (no model download needed)."""
from __future__ import annotations

import datetime as dt
import re

POS = {"beat", "beats", "surge", "surges", "soar", "soars", "rally", "rallies", "jump", "jumps", "gain", "gains",
       "record", "growth", "upgrade", "upgraded", "outperform", "bullish", "strong", "profit", "profits",
       "raises", "raised", "boost", "boosts", "expands", "expansion", "wins", "approval", "approved", "buyback",
       "dividend", "breakthrough", "partnership", "tops", "exceeds", "optimism", "rebound", "recovery"}
NEG = {"miss", "misses", "plunge", "plunges", "fall", "falls", "drop", "drops", "slump", "slumps", "loss", "losses",
       "downgrade", "downgraded", "underperform", "bearish", "weak", "lawsuit", "sues", "probe", "investigation",
       "recall", "layoffs", "cuts", "cut", "warns", "warning", "fraud", "default", "bankruptcy", "decline",
       "declines", "fear", "fears", "risk", "risks", "tumble", "tumbles", "crash", "ban", "fine", "fined", "delay"}
NEGATE = {"not", "no", "never", "without", "fails", "failed"}


def sentiment(text: str) -> float:
    words = re.findall(r"[a-z']+", text.lower())
    s = 0
    for i, w in enumerate(words):
        sign = 1 if w in POS else -1 if w in NEG else 0
        if sign and i and words[i - 1] in NEGATE:
            sign = -sign
        s += sign
    return max(-1.0, min(1.0, s / 2))


def _parse(item: dict) -> dict | None:
    c = item.get("content") or item  # newer yfinance nests under "content"
    title = c.get("title")
    if not title:
        return None
    url = ((c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url")
           or c.get("link") or "")
    when = c.get("pubDate") or c.get("providerPublishTime")
    if isinstance(when, (int, float)):
        when = dt.datetime.fromtimestamp(when, dt.timezone.utc).isoformat()
    provider = (c.get("provider") or {}).get("displayName") if isinstance(c.get("provider"), dict) else c.get("publisher")
    summary = c.get("summary") or ""
    return {"title": title, "url": url, "published": when, "source": provider, "summary": summary[:200],
            "score": sentiment(title + " " + summary)}


def build(yf_ticker, ticker: str, demo: bool) -> dict:
    items = []
    if yf_ticker is not None:
        try:
            items = [p for p in (_parse(i) for i in (yf_ticker.news or [])) if p]
        except Exception:
            items = []
    if demo:
        now = dt.datetime.now(dt.timezone.utc)
        samples = [
            (f"{ticker} beats earnings estimates as demand growth accelerates", 1),
            (f"Analyst downgrade weighs on {ticker} amid margin concerns", 5),
            (f"{ticker} announces new partnership and share buyback", 12),
            (f"Regulators open probe into {ticker} business practices", 20),
            (f"{ticker} shares rally as market optimism returns", 30),
        ]
        items = [{"title": t, "url": "", "published": (now - dt.timedelta(hours=h)).isoformat(),
                  "source": "Demo", "summary": "", "score": sentiment(t)} for t, h in samples]
    if not items:
        return {"available": False}
    avg = sum(i["score"] for i in items) / len(items)
    label = "Positive" if avg > 0.15 else "Negative" if avg < -0.15 else "Mixed"
    return {"available": True, "average": avg, "label": label, "items": items[:12],
            "counts": {"positive": sum(i["score"] > 0 for i in items),
                       "negative": sum(i["score"] < 0 for i in items),
                       "neutral": sum(i["score"] == 0 for i in items)}}
