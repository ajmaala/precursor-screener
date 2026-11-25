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
