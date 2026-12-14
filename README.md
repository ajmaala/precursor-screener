# Precursor: US Equity Volatility Screener

**Live site: [precursor-screener.vercel.app](https://precursor-screener.vercel.app/)**

Precursor studies what US-listed stocks looked like *before* their biggest one-day gains (volume,
price range, insider activity, news catalysts, pre-market gaps), then scans today's market for
names showing similar setups.

It is built for volatile, momentum-style trading research. It reports historical statistics and
resemblances, never buy/sell signals or price targets.

## What's in it

| Page | What it does |
| --- | --- |
| **Historical Gainer Explorer** (`/events`) | Real big single-day gainers, with the chart, volume and news from the days leading up to the spike. |
| **Forward Precursor Scanner** (`/scanner`) | Scores today's stocks on how closely their recent price and volume resemble past pre-spike windows. |
| **Pre-market Gapper Study** (`/premarket-study`) | 60 trading days of stocks gapping 10%+ pre-market (2,429 gapper-days): how far they ran after the open, when the high came, drawdowns, and what simple exits returned. Includes today's gappers with historical odds, pre-market doubles, and intraday "shape of the day" paths. |
| **Health Catalyst Study** (`/catalyst-study`) | Which news catalysts (FDA decisions, trial readouts, offerings…) preceded big moves in health-care stocks. |
| **Ticker pages** (`/ticker/AAPL`) | Live price, chart, company profile, insider transactions and headlines with AI-rated sentiment. |

AI explanations (Claude) narrate setups the statistical engine already computed. They are told to
ground every claim in the data provided and never to make price predictions.

## Tech

- **Next.js 16** (App Router, server components) + TypeScript + Tailwind CSS
- **Market data:** Alpaca (SIP minute bars, news), Twelve Data, Finnhub, TradingView screener, Yahoo
- **Filings:** SEC EDGAR (insider roles)
- **AI:** Anthropic Claude API for setup explanations and headline sentiment
- **Studies** are built offline by scripts in `scripts/` and shipped as precomputed JSON in `data/`
- Deployed on **Vercel**

## Run it locally

```bash
npm install
cp .env.example .env.local   # then add your API keys
npm run dev
```

On Windows you can double-click `start.bat` instead. It installs packages if needed and opens
http://localhost:3001.

Keys used (all have free tiers): `ANTHROPIC_API_KEY`, `TWELVEDATA_API_KEY`, `FINNHUB_API_KEY`,
`ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY`, and `SEC_EDGAR_USER_AGENT` (SEC asks for an app
name and contact email).

### Rebuilding the studies

The pre-market study is rebuilt from the **Rebuild** button on `/premarket-study` when running
locally (about 30 minutes of Alpaca requests). A finished build refreshes
`data/premarket-study-v3.json.gz`; commit and push it to update the live site. The other studies
are rebuilt by the scripts in `scripts/`.

## Disclaimer

For research and education only. Not investment advice. Most flagged setups do not lead to a
large gain, and thinly traded stocks carry a high risk of loss.
