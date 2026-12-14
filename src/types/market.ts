/**
 * Informational only — not passed to the data provider. Twelve Data auto-resolves US symbols
 * to their listing exchange without needing this (confirmed live). Kept for display/context.
 * MVP universe is US-listed only; TSX/TSXV is deferred (see MASTER_PROMPT.md — every free data
 * source tried either blocked, rate-limited, or paywalled TSX access).
 */
export type Exchange = "NASDAQ" | "NYSE" | "AMEX";

export interface Ticker {
  symbol: string; // bare ticker, e.g. "TSLA"
  name: string;
  exchange: Exchange;
  sector: string; // free-form for now (e.g. "Energy", "Biotech") — not used to filter the universe
  benchmarkSymbol?: string; // optional sector benchmark (ETF) used for conditional correlation feature
  marketCap?: number | null; // from the TradingView market scan, when the ticker came from it
}

/** One row of a whole-market TradingView scan (15-min delayed without a login). */
export interface MarketRow {
  symbol: string;
  name: string;
  exchange: Exchange;
  sector: string;
  price: number;
  changePct: number; // today's % change as a fraction (0.12 = +12%)
  volume: number;
  relativeVolume: number | null; // today's volume vs 10-day average
  avgVolume30d: number | null;
  marketCap: number | null;
  premarketChangePct: number | null; // fraction
  floatShares: number | null;
  premarketPrice: number | null; // last pre-market trade (the latest session's pre-market)
  premarketVolume: number | null;
}

/** Latest live quote (Alpaca IEX feed when configured, else delayed TradingView). */
export interface LiveQuote {
  symbol: string;
  price: number;
  changePct: number | null; // vs previous close, fraction
  time: string | null; // ISO timestamp of the last trade
  source: "alpaca-iex" | "tradingview-delayed";
}

export interface Bar {
  date: string; // ISO date, YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type GainerTier = "notable" | "big" | "monster";

export interface GainerEvent {
  ticker: string;
  date: string; // date of the spike (ISO)
  gainPct: number; // close-over-previous-close % gain
  tier: GainerTier;
}
