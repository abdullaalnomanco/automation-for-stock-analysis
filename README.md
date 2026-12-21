# Stock analyzer

Type a ticker, get a full analysis page. Runs locally; data from Yahoo Finance.

    pip install -r requirements.txt
    python app.py          # open http://localhost:5000
    DEMO=1 python app.py   # simulated data, works offline

Tickers use Yahoo format: AAPL, TSLA, VOD.L (London), SAP.DE, ^GSPC, BTC-USD.

## Features
- **Live price** (polled every 5 s, flashes green/red; some exchanges are delayed ~15 min)
- **Chart**: candles or line, 3M-5Y, SMA 20/50/200, Bollinger, support/resistance, Fibonacci, forecast fan; panels for volume, RSI, MACD, Stochastic, ADX, OBV; hover tooltip
- **Verdict**: blends technical (55%), fundamental (30%), news (15%), each with its reasons
- **Forecast**: Monte Carlo range, chance of +10% / -10%, walk-forward accuracy check
- **Technical tab**: RSI, Stochastic, Williams %R, CCI, MACD, ADX, ATR, levels, Fibonacci, candlestick patterns, volume
- **Fundamentals tab**: valuation, profitability, growth, health ratios, Graham / DCF / analyst fair value, analyst targets
- **News tab**: headlines with sentiment
- **Compare**: up to 6 stocks vs SPY, beta, Sharpe, correlation heatmap
- **Watchlist & alerts**: live table, price alerts with browser notification (saved in your browser)
- **Portfolio**: live P/L, volatility, diversification, risk share per holding, concentration warnings
- **Screener**: preset or custom lists, filters (oversold, trend, buy signals), sortable
- **Tools**: position-size calculator, CSV and JSON export, shareable links (`/#AAPL`)

## Files
`app.py` API · `analysis.py` indicators, forecast, signal · `fundamentals.py` · `news.py` · `portfolio.py` · `data.py` data and live quotes · `static/` UI

## Limits
Price-based models have little edge on direction; the app shows its own hit rate. Fair-value models swing with inputs. News scoring is a simple word list. Educational tool, not financial advice.

## Next ideas
Server-side email/push alerts, FinBERT news model, earnings calendar, options data, saved portfolios in a database, user login, deploy to a cloud host.

## Deploy on Render (free)
1. Sign in at render.com with GitHub.
2. New > Blueprint (or Web Service) > pick this repo. `render.yaml` sets everything.
3. Deploy. The free plan sleeps when idle, so the first load can take ~30 s.

Start command: `gunicorn app:app --workers 1 --threads 8 --timeout 120 --bind 0.0.0.0:$PORT`

## Data sources and API keys
Prices come from Yahoo first. Cloud hosts like Render are often blocked by Yahoo, so add free keys as environment variables:

| Variable | Where to get it | Used for |
|---|---|---|
| `TWELVEDATA_API_KEY` | twelvedata.com (free: 800 calls/day, 8/min) | price history, backup quotes |
| `FINNHUB_API_KEY` | finnhub.io (free: 60 calls/min) | live US quotes |

Open `/api/health` on your site to see which sources work. If none do, the app shows an error with the reason. It never shows invented prices unless you start it with `DEMO=1` (for offline testing). A mistyped ticker gets a "did you mean" button (for example NVDIA suggests NVDA).
Fundamentals and news come from Yahoo only. The screener scans many stocks, so on the Twelve Data free limit use short lists.
