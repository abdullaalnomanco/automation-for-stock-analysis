"""Fundamental analysis from Yahoo Finance `info`: ratios, quality score, fair-value estimates."""
from __future__ import annotations

import hashlib
import math

import numpy as np

GROUPS = {
    "Valuation": [("trailingPE", "P/E (trailing)", "x"), ("forwardPE", "P/E (forward)", "x"),
                  ("pegRatio", "PEG ratio", "x"), ("priceToBook", "Price / book", "x"),
                  ("priceToSalesTrailing12Months", "Price / sales", "x"),
                  ("enterpriseToEbitda", "EV / EBITDA", "x")],
    "Profitability": [("profitMargins", "Net margin", "%"), ("operatingMargins", "Operating margin", "%"),
                      ("grossMargins", "Gross margin", "%"), ("returnOnEquity", "Return on equity", "%"),
                      ("returnOnAssets", "Return on assets", "%")],
    "Growth": [("revenueGrowth", "Revenue growth (yoy)", "%"), ("earningsGrowth", "Earnings growth (yoy)", "%")],
    "Financial health": [("debtToEquity", "Debt / equity", "n"), ("currentRatio", "Current ratio", "x"),
                         ("quickRatio", "Quick ratio", "x"), ("totalCash", "Cash", "$"), ("totalDebt", "Debt", "$"),
                         ("freeCashflow", "Free cash flow", "$")],
    "Shareholder": [("trailingAnnualDividendYield", "Dividend yield", "%"), ("payoutRatio", "Payout ratio", "%"),
                    ("beta", "Beta", "n"), ("marketCap", "Market cap", "$"),
                    ("heldPercentInsiders", "Held by insiders", "%"),
                    ("heldPercentInstitutions", "Held by institutions", "%"),
                    ("shortPercentOfFloat", "Short interest (float)", "%")],
}


def _num(info: dict, key: str):
    v = info.get(key)
    return float(v) if isinstance(v, (int, float)) and math.isfinite(v) else None


def fair_values(info: dict, price: float) -> list[dict]:
    """Three rough estimates. All are sensitive to inputs; they are a sanity check, not a target."""
    out = []
    eps, bvps = _num(info, "trailingEps"), _num(info, "bookValue")
    if eps and bvps and eps > 0 and bvps > 0:
        g = math.sqrt(22.5 * eps * bvps)
        out.append({"method": "Graham number", "value": g,
                    "note": "sqrt(22.5 x EPS x book value). Designed for stable, profitable firms."})

    fcf, shares = _num(info, "freeCashflow"), _num(info, "sharesOutstanding")
    if fcf and shares and fcf > 0:
        growth = _num(info, "earningsGrowth") or _num(info, "revenueGrowth") or 0.05
        growth = max(0.0, min(growth, 0.20))  # cap: high growth rarely lasts ten years
        disc, term, years = 0.10, 0.025, 10
        pv, cf = 0.0, fcf
        for y in range(1, years + 1):
            cf *= 1 + growth * (1 - y / (years + 1))  # growth fades to zero
            pv += cf / (1 + disc) ** y
        tv = cf * (1 + term) / (disc - term) / (1 + disc) ** years
        equity = pv + tv + (_num(info, "totalCash") or 0) - (_num(info, "totalDebt") or 0)
        out.append({"method": "Discounted cash flow", "value": equity / shares,
                    "note": f"10-year free-cash-flow model, {growth*100:.0f}% starting growth fading to 0, 10% discount rate."})

    tgt = _num(info, "targetMeanPrice")
    if tgt:
        n = info.get("numberOfAnalystOpinions")
        out.append({"method": "Analyst mean target", "value": tgt,
                    "note": f"Average of {n} analysts' 12-month targets." if n else "Average analyst 12-month target."})
    for o in out:
        o["upside"] = o["value"] / price - 1
    return out


def score(info: dict) -> dict:
    pts, reasons = 0.0, []

    def add(p, t):
        nonlocal pts
        pts += p
        reasons.append({"points": p, "text": t})

    pe, peg = _num(info, "trailingPE"), _num(info, "pegRatio")
    if pe:
        if pe < 15: add(1, f"P/E {pe:.1f} is low.")
        elif pe > 40: add(-1, f"P/E {pe:.1f} is high.")
    if peg:
        if 0 < peg < 1.2: add(1, f"PEG {peg:.2f}: growth is cheap relative to the price.")
        elif peg > 2.5: add(-0.5, f"PEG {peg:.2f}: growth is expensive.")
    pm = _num(info, "profitMargins")
    if pm is not None:
        if pm > 0.15: add(1, f"Net margin {pm*100:.0f}% is strong.")
        elif pm < 0: add(-1.5, "The company is losing money.")
    roe = _num(info, "returnOnEquity")
    if roe is not None:
        if roe > 0.15: add(1, f"Return on equity {roe*100:.0f}% is healthy.")
        elif roe < 0.05: add(-0.5, f"Return on equity {roe*100:.0f}% is weak.")
    rg = _num(info, "revenueGrowth")
    if rg is not None:
        if rg > 0.10: add(1, f"Revenue growing {rg*100:.0f}% a year.")
        elif rg < 0: add(-1, f"Revenue shrinking {abs(rg)*100:.0f}% a year.")
    de = _num(info, "debtToEquity")
    if de is not None:
        if de > 200: add(-1, f"Debt/equity {de:.0f}% is heavy.")
        elif de < 50: add(0.5, f"Debt/equity {de:.0f}% is modest.")
    cr = _num(info, "currentRatio")
    if cr is not None and cr < 1: add(-0.5, f"Current ratio {cr:.2f}: short-term bills exceed short-term assets.")
    fcf = _num(info, "freeCashflow")
    if fcf is not None:
        add(0.5 if fcf > 0 else -0.5, "Free cash flow is " + ("positive." if fcf > 0 else "negative."))

    label = "Strong" if pts >= 3 else "Solid" if pts >= 1.25 else "Mixed" if pts > -1.25 else "Weak"
    return {"label": label, "score": round(pts, 2), "max_score": 6.0, "reasons": reasons}


def analyst(info: dict) -> dict | None:
    rec = info.get("recommendationKey")
    if not rec and not info.get("targetMeanPrice"):
        return None
    return {"consensus": rec, "mean": _num(info, "recommendationMean"),
            "target_mean": _num(info, "targetMeanPrice"), "target_low": _num(info, "targetLowPrice"),
            "target_high": _num(info, "targetHighPrice"), "count": info.get("numberOfAnalystOpinions")}


def build(info: dict, price: float) -> dict:
    if not info or not any(_num(info, k) is not None for k in ("trailingPE", "profitMargins", "marketCap")):
        return {"available": False}
    groups = {}
    for g, rows in GROUPS.items():
        groups[g] = [{"label": lbl, "kind": kind, "value": _num(info, key)}
                     for key, lbl, kind in rows if _num(info, key) is not None]
    return {
        "available": True,
        "sector": info.get("sector"), "industry": info.get("industry"),
        "summary": (info.get("longBusinessSummary") or "")[:420],
        "groups": groups,
        "score": score(info),
        "fair_values": fair_values(info, price),
        "analyst": analyst(info),
    }


def demo_info(ticker: str, price: float) -> dict:
    """Deterministic fake fundamentals so the Fundamentals tab can be tested offline."""
    r = np.random.default_rng(int(hashlib.sha256(("f" + ticker).encode()).hexdigest()[:8], 16))
    eps = price / r.uniform(10, 45)
    shares = r.uniform(5e8, 5e9)
    mcap = price * shares
    return {
        "sector": "Demo sector", "industry": "Demo industry",
        "longBusinessSummary": "Simulated company profile shown because live data is unavailable.",
        "trailingPE": price / eps, "forwardPE": price / eps / r.uniform(1.05, 1.3),
        "pegRatio": r.uniform(0.8, 3), "priceToBook": r.uniform(2, 12),
        "priceToSalesTrailing12Months": r.uniform(2, 10), "enterpriseToEbitda": r.uniform(8, 25),
        "profitMargins": r.uniform(0.04, 0.3), "operatingMargins": r.uniform(0.08, 0.35),
        "grossMargins": r.uniform(0.3, 0.7), "returnOnEquity": r.uniform(0.05, 0.4),
        "returnOnAssets": r.uniform(0.03, 0.15), "revenueGrowth": r.uniform(-0.05, 0.25),
        "earningsGrowth": r.uniform(-0.1, 0.3), "debtToEquity": r.uniform(10, 220),
        "currentRatio": r.uniform(0.8, 2.5), "quickRatio": r.uniform(0.6, 2),
        "totalCash": mcap * r.uniform(0.01, 0.08), "totalDebt": mcap * r.uniform(0.01, 0.12),
        "freeCashflow": mcap * r.uniform(-0.005, 0.05), "trailingAnnualDividendYield": r.uniform(0, 0.035),
        "payoutRatio": r.uniform(0, 0.6), "beta": r.uniform(0.6, 1.8),
        "marketCap": mcap, "heldPercentInsiders": r.uniform(0.001, 0.1),
        "heldPercentInstitutions": r.uniform(0.5, 0.85), "shortPercentOfFloat": r.uniform(0.005, 0.06),
        "trailingEps": eps, "bookValue": price / r.uniform(2, 12), "sharesOutstanding": shares,
        "targetMeanPrice": price * r.uniform(0.9, 1.25), "targetLowPrice": price * 0.7,
        "targetHighPrice": price * 1.5, "numberOfAnalystOpinions": int(r.integers(8, 40)),
        "recommendationKey": ["buy", "hold", "buy", "strong_buy"][int(r.integers(0, 4))],
        "recommendationMean": r.uniform(1.6, 3.2),
    }
