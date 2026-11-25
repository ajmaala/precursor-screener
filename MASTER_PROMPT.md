# Master Prompt: US Equity Volatility / Big-Gainer Precursor Screener

## What this document is
Build spec for the project, written so it can be handed to an AI coding agent (or a human)
cold and produce a coherent MVP. Captures product intent, scope boundaries, data strategy, and
architecture — not just a feature list.

> **Status: direction confirmed, parameters open.** This spec was pivoted three times:
> (1) fundamentals value-screener → big-gainer precursor-detection tool, (2) commodities-only
> universe → all of TSX/TSXV, (3) TSX/TSXV → **US-listed equities**, after Stooq, Yahoo's
> unofficial API, and Twelve Data's free tier were each tried against real TSX tickers and each
> failed for a different reason (bot-challenge, rate-limiting, paywall — see Data Strategy).
> Twelve Data's free tier does work reliably for US-listed names, confirmed live, which is why
> the universe moved rather than the data source. Both retrospective analyzer + forward scanner
> in MVP, and a bounded liquid-name subset to start, are confirmed. What's still explicitly
> open: the **exact precursor parameters** — which indicators matter, what thresholds/weights
> define "big gainer" and "precursor setup," how the composite score is built. That's
> deliberately deferred to a later, dedicated pass rather than guessed now — see "Precursor
> parameters" below. TSX/TSXV is deferred, not abandoned — see Universe scope.

## One-line pitch
A precursor-pattern detection tool for US-listed equities: it studies real historical big
single-day gainers to find what their price/volume behavior looked like *before* they spiked,
then flags today's names showing similar setups. Built for volatile/momentum traders chasing
asymmetric moves, not for steady compounders.

## Core differentiator (this is the pivot — read this section first)
Original plan was a fundamentals-driven value/quality screener with LLM narration. **That is
not the product anymore.** The user's direction:

> "we are going to train and work on volatile data recognizing and creating a pattern on why
> certain stocks become big gainers before they are big gainers... this screener [is] geared
> towards volatile traders, not looking to create an app just for people to make 3% a month,
> this is for people who wanna turn 100 into 10k."

Concretely, this means two linked capabilities:

1. **Retrospective analyzer** — pick a known big-gainer day (e.g. "stock X was up 120% today"),
   show the price/volume chart with the spike marked, and surface what the days *before* the
   spike looked like: was volume already expanding? was the range tightening (coiling)? was
   price basing near a prior high/low? did the underlying commodity/sector ETF move first? An
   LLM narrates the finding, grounded in the actual computed precursor features — it explains
   numbers the pipeline already found, it doesn't invent a story. It's also given real
   headlines from around the spike (see "News & catalyst layer" below) and may cite them as the
   likely catalyst; when no headlines are found for that window, it says the catalyst is
   unknown rather than fabricating one.

2. **Forward precursor scanner** — run the same precursor scoring logic against the current
   universe and surface today's names whose recent price/volume behavior statistically
   resembles the pre-spike window of historical big gainers. This is presented as an **odds/
   setup tool, not a prediction**: most flagged setups will not spike. That has to be visible in
   the UI, not buried in a footnote — see Risk & Framing below.

This reframes the "AI" in the product from *"LLM writes a nice paragraph about a value screen"*
to *"a pattern-detection pipeline finds real historical precursor signal, LLM explains the
specific finding in plain language."* The quant/stats work is the actual product; the LLM layer
is an explainer on top of it, same division of labor as before, different underlying signal.

**Long-term vision, explicitly work-in-progress** — the user's own framing: "there is patterns
for everything and everything has an effect on stuff, the end goal is to understand all these
patterns and make sense of them and have an explanation on why a stock is moving, but not all
rn this is a work in progress." Concretely, that means the precursor engine is meant to keep
absorbing new signal types over time (price/volume, news catalysts, macro backdrop, insider
activity so far) rather than being considered "done" at any of them — each new signal type gets
added honestly (real data, disclosed limitations, no invented coverage) rather than all at once.
This context matters for anyone continuing the build: an incomplete signal set is expected and
fine, a fabricated one isn't.

## Inspiration, not imitation
Godel Terminal (godelterminal.com) remains the UX reference: a dense, command-driven,
keyboard-navigable terminal UI (`EQS`, `QM`, `GLCO`, etc.) for professional users. We borrow
that interaction pattern, not the branding, command syntax, or general-purpose breadth. Godel
screens for anything at a generalist's depth; this tool has one job across the whole market —
find and explain explosive single-day movers.

## Universe scope (confirmed: US-listed equities, TSX/TSXV deferred)
No sector restriction — biotech, mining, cannabis, tech, energy, whatever. Exchange scope
changed from the original TSX/TSXV target to **US-listed (NASDAQ/NYSE)** for one concrete
reason: every free data source tried failed specifically on TSX/TSXV access (see Data
Strategy), while the same sources (Twelve Data, confirmed live) work fine for US names. This is
a data-access decision, not a product-identity one — if a paid plan or a different provider
later makes TSX/TSXV genuinely fetchable, the universe can extend back to it; nothing else in
the architecture assumes US-only.

Sizing still needs to be honest rather than hand-waved:
- The full US-listed universe (NYSE + NASDAQ) is thousands of tickers. Scanning full daily
  history for all of them is not a "curate a dozen names by hand" task — it needs a real ticker
  list and a batch-fetch pipeline with caching, since even a legitimate paid-tier API has a
  request-rate ceiling (Twelve Data's free tier: 8 req/min, 800/day — confirmed live).
- **MVP sizing recommendation**: the current placeholder universe (`src/lib/data/tickers.ts`)
  is ~14 hand-picked names chosen partly for known historical volatility (GME, AMC in
  particular have real, well-documented spike days — useful test material for the precursor
  engine). This is not the "bounded liquid-name subset" (top-N by volume) described for a real
  MVP — it's scaffolding-scale. Design the ingestion pipeline so widening to hundreds of names
  later is a config change (add rows / derive from a real symbol list), not a rewrite.
- Sector-specific context (e.g. "does the underlying commodity/sector ETF move first") still
  applies *when relevant* — a miner gets checked against a metals ETF, a biotech doesn't. This
  is a conditional feature in the precursor engine, not a universe-wide assumption. See
  "Sector context panel" below.

## Data strategy (confirmed: real free historical daily data, not synthetic)
This is the most important change from the original spec. The original plan used fully
synthetic/mocked data, which was fine for a generic screener demo but is **circular for a
pattern-discovery claim** — if we invent the precursor pattern and generate data to match it,
"detecting" it proves nothing. For this product, the historical pattern has to come from real
market history or the core claim is fiction.

Approach:
- Pull **real historical daily OHLCV** from a free source. Three attempts, in order, against
  real TSX tickers:
  1. **Stooq** (simple CSV endpoint, no key) — its endpoint turned out to be gated behind a
     JavaScript proof-of-work bot-challenge that a plain server-side fetch can never pass.
     Dead end, code removed.
  2. **Yahoo Finance's unofficial chart API** (`query1.finance.yahoo.com/v8/finance/chart/`) —
     worked in isolated single-request tests, but 13 sequential requests from the running app
     (one per ticker) reliably triggered a sustained `429` rate-limit lock that then blocked
     *every* request, including retries — reproduced on the actual dev machine, not just a
     sandboxed test. Undocumented/unsanctioned, no SLA. Dead end, code removed.
  3. **Twelve Data** (`api.twelvedata.com/time_series`) — documented REST API, free tier. Tested
     live against real TSX tickers (CNQ, SHOP, RY, ABX, SU) with a real API key: every one
     returned `"This symbol is available starting with the Grow or Venture plan"` — the free
     tier paywalls non-US exchanges entirely. Confirmed the key itself was valid by successfully
     fetching AAPL. **This is what actually moved the universe to US-listed** — not a data-source
     swap, an exchange-scope change, because Twelve Data's free tier genuinely doesn't serve
     TSX/TSXV at any price point below "Grow or Venture."
  - **Current approach: Twelve Data, US-listed names only.** Free tier: 800 requests/day, 8
    requests/minute (confirmed live — a 9th request inside one minute got a `429`).
    `src/lib/data/bars.ts` throttles to one request per 8 seconds to respect that. With the
    caching layer, each symbol/day is fetched at most once, so the daily/per-minute caps are
    generous for the current ~14-ticker placeholder universe (~20 unique symbols including
    sector-ETF benchmarks). Twelve Data auto-resolves US symbols to their listing exchange
    without needing an explicit exchange param (confirmed live for TSLA→NASDAQ, GME→NYSE, etc.).
- Build a labeled event dataset: scan each ticker's history for single-day gains above
  threshold tiers (e.g. ≥20% "notable", ≥50% "big gainer", ≥100% "monster gainer").
- For each labeled event, compute precursor features from the preceding 5/10/20 trading days:
  relative volume (vs. 30d baseline average), volatility contraction/expansion (ATR or
  Bollinger bandwidth), price range tightening ("coiling"), proximity to prior N-day high/low,
  gap frequency, and — conditionally, only where a relevant benchmark exists for that name's
  sector (e.g. a gold-miners ETF for a gold miner) — correlation to that benchmark's move over
  the same window. This is an optional feature per-ticker, not a universe-wide assumption.
- **Known, disclosed limitations** (real constraints, not implementation TODOs to wave away):
  daily bars only, no intraday precursor detection; thinly-traded microcaps will have gaps in
  free-tier coverage that must be dropped rather than papered over; TSX/TSXV is inaccessible on
  this data path (see Universe scope) until a paid plan or different provider is worth the cost.
  The former "no news/catalyst feed" gap is now closed — see "News & catalyst layer" below —
  though it's a real headline feed with real coverage gaps, not a guarantee every spike has a
  findable catalyst.
- Model choice: given a realistically modest labeled-event count from a curated universe, favor
  an **interpretable statistical score** (z-scored composite across the precursor features)
  over a black-box ML classifier for MVP. It's auditable, explainable in the UI, and won't
  silently overfit a small dataset. A trained classifier (logistic regression / small gradient-
  boosted model) is a documented stretch goal once the labeled-event dataset is large enough
  to hold out a real validation set.
- Live/current-day data for the forward scanner: still no real-time feed — real-time equity
  data is licensed and expensive regardless of exchange. Use the most recent available daily
  bars from the same source, refreshed on a schedule, not streamed.

## News & catalyst layer
Added after the user noticed (via Finviz) that most big gainers have an identifiable headline
behind the move, and asked to build on that — both a real news feed and simple keyword tagging
of catalyst type. This directly closes the "no news/catalyst feed" gap flagged earlier.

- **Source: Finnhub** (`finnhub.io/api/v1/company-news`), free tier — ~1 year of historical
  headlines per symbol, 60 req/min (generous relative to Twelve Data's 8/min; throttled to
  ~55/min in `src/lib/news/headlines.ts` for margin). Requires `FINNHUB_API_KEY`. Cached on
  disk per symbol/date-range, same pattern as OHLCV bars, since past headlines don't change.
- **Window**: for a given gainer event, headlines are pulled from 3 calendar days before the
  spike through the spike date itself (`src/app/events/[ticker]/[date]/page.tsx`). This is a
  placeholder window, not a tuned one — wide enough to usually catch the triggering headline,
  narrow enough to stay relevant. Worth revisiting alongside precursor parameter tuning.
- **Catalyst keyword tagger** (`src/lib/news/keywords.ts`) — deterministic substring matching
  against a hand-written keyword list per category (Earnings, Guidance, FDA/Clinical, M&A,
  Analyst Action, Legal/Regulatory, Partnership/Contract, Offering/Dilution, Short
  Squeeze/Social, Product/Launch). Explicitly a placeholder taxonomy in the same spirit as the
  precursor weights — a starting point, not a claim of completeness or accuracy. No ML/LLM
  involved in tagging; it's cheap, deterministic, and auditable.
- **UI**: a Finviz-inspired compact headline list (`src/components/NewsPanel.tsx`) — timestamp,
  source, linked headline, catalyst tag pills — shown on the retrospective analyzer page below
  the precursor breakdown. Gainer Explorer and Forward Scanner tables also picked up
  Finviz-style conventions: green-coded gain percentages, a visual (non-statistical) heatmap
  tint on the composite score column, denser row styling — layered onto the existing dark
  terminal theme, not a re-theme to Finviz's own light/colorful look.
- **LLM integration**: the explainer route now receives real headlines (headline text, source,
  matched tags) alongside the precursor score, and its system prompt permits citing them as the
  likely catalyst — but still forbids inventing one when none are found for the window (see AI
  layer below and Risk & framing).
- **Known limitation, confirmed live**: Finnhub's free tier only covers roughly the **trailing
  12 months** of headlines — binary-searched against real GME data: 0 headlines before
  ~2025-07-11, real results after. This means older events in the Gainer Explorer (e.g. GME/AMC's
  real May 2024 spike) will show "no headlines found" — not a bug, a real coverage boundary. It
  also means the GME/AMC May 2024 catalyst (Keith Gill's return to social media, not a
  traditional company press release) likely wouldn't have surfaced as a clean company-news
  headline even within range. Verified-working example: PLUG's real 2025-10-03 spike (+34.6%),
  which returns genuine catalyst headlines ("Plug Power Rockets 25.7% on Electrolyzer Delivery
  for Portugal's Largest Energy Firm").

## Company profile & fundamentals
Added after the user asked for "what is the stock, what do they do, how do they make money"
plus real fundamentals (P/E, etc.) — the retrospective analyzer showed precursor math but no
plain context on the company or its market cap/valuation.

- **Business description: Wikipedia's free, keyless REST summary API**
  (`en.wikipedia.org/api/rest_v1/page/summary/`), not the LLM — deliberately avoids the
  hallucination risk of asking Claude to describe a company from training data, especially as
  the universe grows past well-known large caps. Matching is best-effort by company name; a
  miss returns null and the UI says "description unavailable" rather than guessing.
- **Structured profile + fundamentals: Finnhub** (`stock/profile2` and `stock/metric`
  endpoints, same free tier as news) — industry classification, market cap, IPO date, website,
  P/E (TTM), EPS (TTM), 52-week high/low, beta, dividend yield, 10-day/3-month average volume.
  Confirmed live: P/E is legitimately `null` for loss-making companies (tested PLUG, negative
  earnings) and populates correctly for profitable ones (tested JPM: 15.22) — that distinction
  is called out in the UI so `null` doesn't read as a data-fetch failure.
- **Sector market cap**: sums `marketCapitalization` across tickers sharing a `sector` tag in
  the placeholder universe (`getPeersInSector` in `tickers.ts`). Honestly caveated in the UI —
  most sectors in the current ~14-ticker universe have exactly one member, so this is usually
  just that company's own market cap, not a real sector total. Meaningful once the universe
  grows past scaffolding scale.
- **Price/volume timeframe explorer** (`src/components/VolumeExplorer.tsx`, client component):
  a dropdown (1M/3M/6M/1Y/5Y/Max) over the *full* real bar history (not just the spike window),
  showing actual volume numbers — average daily volume and latest-day volume in real share
  counts, not just the precursor engine's relative-volume ratio. This was a direct response to
  "a volatility screener doesn't make sense if there isn't volume numbers." The existing
  spike-focused chart (with the precursor window highlighted) stayed as a separate "Spike
  detail" section — the two serve different purposes: one is general context, the other is the
  specific retrospective analysis.
- **Feature/score explanations**: every precursor feature row and the composite score now carry
  a plain-language sentence of what the number means and what a high/low value implies (in
  `src/app/events/[ticker]/[date]/page.tsx`, `featureExplanations`/`compositeExplanation`) —
  makes the score legible without reading the source, and reinforces that composite is a
  resemblance score, not a probability.

## Sentiment, macro, and insider signals
Added after the user asked for a "rating [on] if it's gonna go up or not" based on news, plus
scraping macro/world news since "everything has an effect on stuff." Both land in the product,
but reshaped to fit the existing risk stance rather than override it.

- **News sentiment, not price prediction — a deliberate line.** A flat "will it go up" rating is
  a directional price call, which conflicts with the existing "no buy signals/predictions"
  policy (Risk & framing), itself driven by the high-risk target audience. Resolved by rating
  the *news itself*: `/api/news-sentiment` classifies each headline positive/negative/neutral
  for the company's business (an FDA approval is positive, a lawsuit is negative), with a
  system prompt that explicitly forbids predicting stock direction or giving a probability of a
  price move. This is a real, defensible claim ("this news is favorable") distinct from a fake
  one ("this stock will rise") — the UI labels it "news sentiment," never "stock rating."
- **Headline filtering**: `NewsPanel` now defaults to showing only headlines that matched a
  catalyst tag (see keyword tagger), hiding generic roundup/listicle noise ("12 Industrials
  Stocks Moving Today"). A "show all" toggle reveals the untagged ones — filtering isn't silent
  deletion.
- **Macro news — confirmed forward-only.** Finnhub's general-news endpoint (Fed, inflation,
  geopolitical, broad market) ignores `from`/`to` params entirely — tested live, it always
  returns only the last few days, no historical range. This means macro context can only ever
  describe "today," never a past date, so it's wired into the **forward scanner only**
  (`computeMacroActivity` in `src/lib/precursor/macro.ts`), mapped per-sector (Financials cares
  about Fed/Rates, Energy/Mining care about Geopolitical/Global Markets, etc.) so it's not a
  flat constant that would leave every ticker's ranking unchanged. Historical events show
  macro as "n/a" — honestly, not backfilled.
- **Insider activity — a genuine upgrade, not just a feed.** Unlike general news, Finnhub's
  insider-transactions and insider-sentiment (MSPR) endpoints DO support real historical date
  ranges — confirmed live against PLUG: CEO Andy Marsh bought 18,324 shares on 2025-10-03, the
  actual spike day, and September 2025's MSPR (Finnhub's monthly net-insider-buying score) was
  99.65 — near-maximum net insider buying the month before the spike. This is real SEC Form 4
  data, legally disclosed within 2 business days, free. Because it has historical range
  support, `insiderActivity` is a genuine precursor feature for **both** retrospective events
  and the forward scanner (`src/lib/company/insider.ts`, `normalizeMspr`) — the one new signal
  in this batch that isn't limited to "today only." Real transactions (name, date, code, shares,
  price) are also shown directly (`InsiderActivityPanel`), with a note that "Award/grant"
  transactions are often routine compensation vesting, not a discretionary buy — only
  "open-market buy" (code P) is the strongest signal.
- **Institutional (13F) and real-time order-flow, explicitly out of scope for now**: 13F
  filings are real and free but lag up to 45 days — not useful for "who was buying right
  before" a specific spike. Real-time anonymous order flow / dark-pool prints are proprietary
  data sold by services like Unusual Whales; not available on any free tier, and even those
  don't reveal identity, just volume.

## AI layer (updated)
Three uses now, all following the same rule — narrate/classify already-computed or
already-fetched data, never invent facts or predict price direction:

1. **Precursor scoring engine** (deterministic, no LLM, real historical data) — computes the
   composite precursor score for any ticker/date window. Fully testable independent of any API.
2. **LLM explainer** (Claude API, server-side route) — given a specific flagged setup or a past
   spike event plus its *already-computed* precursor features and any real headlines found for
   that window, writes the plain-language explanation. Does not compute scores, does not invent
   catalysts it has no headline data for.
3. **LLM news sentiment classifier** (`/api/news-sentiment`) — rates already-fetched real
   headlines positive/negative/neutral for the company's business. Explicitly not a price
   prediction — see "Sentiment, macro, and insider signals" above.

## Risk & framing (non-negotiable, given the stated audience)
The user explicitly wants this for traders trying to turn $100 into $10k — i.e., a high-risk,
high-volatility audience, often drawn to thinly-traded microcaps that are also where real
pump-and-dump activity happens. The product has to be built so it reads as a **research/pattern
tool**, not hype:
- Every scanner/precursor view carries a visible, non-dismissable disclaimer: most flagged
  setups do not result in a large gain; this identifies historical statistical resemblance, not
  a prediction; thinly-traded microcaps carry high risk of loss including manipulation risk.
- No "buy signal" language anywhere in the UI or LLM prompts. Frame outputs as "resembles
  historical pre-spike pattern," never "will spike" or "should buy."
- The LLM system prompt must explicitly forbid generating price targets, timing calls, or
  anything readable as financial advice — it explains a pattern match, full stop.
- News sentiment ratings (see above) are rated as news, not stock direction — the "gonna go up
  or not" framing the user originally asked for was deliberately reshaped to stay inside this
  rule, not exempted from it.

## Tech stack (unchanged)
- Next.js 14+ (App Router), TypeScript, React, Tailwind CSS.
- Recharts (or lightweight-charts) for price/volume charts with spike/precursor-window
  highlighting.
- `@anthropic-ai/sdk` for the LLM explainer route (server-side only, key never exposed client-side).
- No database required for MVP — historical data pulled/cached to local JSON/SQLite at build or
  fetch time; precursor scores computed in-process.
- Deployable to Vercel for a shareable demo link.

## Feature set (MVP)
1. **Dashboard homepage** — Finviz-style Big Gainers / Big Losers computed from today's real
   data across the placeholder universe (honestly small — ~14 tickers, not the whole market).
2. **Historical gainer explorer** — browse/search real labeled big-gainer events in the curated
   universe, see the spike chart with the precursor window highlighted.
3. **Company profile & fundamentals** — real Wikipedia business description, Finnhub sector/
   industry/market-cap/P/E/52-week-range/beta/dividend-yield/avg-volume, and a (heavily
   caveated) sector market cap aggregate.
4. **Precursor breakdown view** — for any selected event (or any ticker/date), show the
   sub-scores (relative volume, volatility contraction, range tightening, proximity to
   highs/lows, benchmark correlation, macro activity, insider activity) that feed the composite
   precursor score, each with a plain-language explanation — inspectable, not a black box.
5. **Price/volume timeframe explorer** — 1M/3M/6M/1Y/5Y/Max dropdown over full real bar
   history, with actual volume numbers, separate from the spike-focused chart.
6. **News & insider panels** — real headlines (filtered to catalyst-tagged by default, with an
   LLM sentiment rating on request) and real SEC Form 4 insider transactions around the event.
7. **LLM explainer** — plain-language narration of a specific precursor breakdown, grounded
   only in computed features and any real headlines found, with mandatory risk disclaimer and
   no catalyst invention.
8. **Forward scanner** — today's universe ranked by current precursor score, including live
   macro and insider-activity features, same disclaimers, refreshed on a schedule (not streamed).
9. **Watchlist** — pin tickers/setups across sessions (localStorage, no auth/backend for MVP).

## Explicit non-goals for MVP
- No real-time streaming feed.
- No brokerage integration/order placement.
- No user accounts/auth, no multi-user persistence.
- No trained ML classifier at launch — statistical composite score first, classifier is a
  stretch goal once there's enough labeled data to validate honestly.
- No guarantee/backtest-return marketing claims — the product shows historical resemblance,
  never expected returns.

## Resolved decisions (confirmed by user)
1. **Data source**: Twelve Data (free tier, API key required) as the historical backbone, after
   Stooq (bot-challenge), Yahoo (rate-limited into uselessness under real sequential use), and
   Twelve Data's own free tier on TSX (paywalled — confirmed live) were each ruled out in turn —
   see Data Strategy.
2. **Universe scope**: US-listed equities (NASDAQ/NYSE), not TSX/TSXV — a direct consequence of
   (1). TSX/TSXV is deferred pending a paid plan or different provider, not abandoned.
3. **Deliverable balance**: both retrospective analyzer and forward scanner ship in MVP.
4. **MVP universe size**: build picked ~14 hand-curated US names, several chosen for real,
   well-documented historical volatility (GME, AMC) to give the precursor engine genuine
   material to find. Not the eventual "bounded liquid-name subset" — scaffolding-scale only.

## Precursor parameters — deliberately deferred
The single most important part of this product — *which specific indicators and thresholds
actually define a "precursor setup"* — is explicitly **not** locked in yet. The categories
listed in Data Strategy above (relative volume, volatility contraction, range tightening,
proximity to highs/lows, benchmark correlation) are placeholders to make the pipeline
buildable, not a claim that these are the right or complete set. The user wants a dedicated
follow-up pass to define/refine:
- What gain thresholds actually define "notable" vs. "big" vs. "monster" (the ≥20%/50%/100%
  tiers above are illustrative, not final).
- Which precursor indicators to prioritize, add, or drop (e.g. short interest if a source is
  found, float size, pre-market gap behavior, specific candlestick/chart patterns).
- How the composite score weights each indicator, and whether different indicator sets matter
  more for different move sizes or sectors.
This means the initial build should implement the precursor engine as a **swappable, config-
driven set of feature functions + weights** (not hardcoded logic buried in the UI), so that
follow-up parameter discussion changes a config/feature module, not the architecture.

## Success criteria for the MVP demo
- At least a handful of real, verifiable historical big-gainer events in the curated universe,
  each with a computed precursor breakdown that's inspectable (not asserted).
- The precursor score for those events is visibly higher, on average, in the pre-spike window
  than in a random baseline window for the same tickers — this is the one statistic that
  justifies the whole product; without it, the "pattern" claim isn't demonstrated.
- Forward scanner runs against current data and produces a ranked list with the same
  sub-score transparency.
- LLM explainer produces grounded, risk-disclaimed narration in a few seconds, with zero
  invented facts (nothing not present in the precursor feature data).
- Runs from `npm run dev` with only an `ANTHROPIC_API_KEY` env var required.
