/**
 * Placeholder feature set — see MASTER_PROMPT.md "Precursor parameters — deliberately
 * deferred". These indicators, thresholds, and weights are illustrative scaffolding, not a
 * final claim about what predicts a big gainer. Keep this config-driven so refining the
 * actual signal later is an edit here, not an architecture change.
 */
export interface PrecursorFeatures {
  relativeVolume: number; // recent avg volume / 30d baseline avg volume
  volatilityContraction: number; // higher = tighter (contracted) recent range vs longer lookback
  rangeTightening: number; // higher = narrower recent daily ranges (coiling)
  proximityToHighLow: number; // 0-1, how close price is to a prior N-day high (or low, for reversal setups)
  benchmarkCorrelation: number | null; // null when no relevant benchmark exists for this ticker's sector
  /**
   * 0-1, how much sector-relevant macro news is in the air right now (see
   * src/lib/precursor/macro.ts). Always null for historical events — Finnhub's general-news
   * endpoint has no date-range support, so this only exists for "today" (the forward scanner).
   */
  macroActivity: number | null;
  /**
   * 0-1, normalized from Finnhub's monthly insider-sentiment MSPR score (real SEC Form 4 data,
   * see src/lib/company/insider.ts). Unlike macroActivity, this DOES support historical dates,
   * so it's a genuine feature for both retrospective events and the forward scanner. Null only
   * when Finnhub has no insider data for that symbol/month.
   */
  insiderActivity: number | null;
}

export interface PrecursorWeights {
  relativeVolume: number;
  volatilityContraction: number;
  rangeTightening: number;
  proximityToHighLow: number;
  benchmarkCorrelation: number;
  macroActivity: number;
  insiderActivity: number;
}

export interface PrecursorConfig {
  lookbackWindows: {
    short: number; // trading days, e.g. 5
    medium: number; // e.g. 10
    long: number; // e.g. 20
  };
  gainThresholds: {
    notable: number; // e.g. 0.20 for 20%
    big: number; // e.g. 0.50
    monster: number; // e.g. 1.00
  };
  weights: PrecursorWeights;
}

export interface PrecursorScore {
  ticker: string;
  asOfDate: string;
  features: PrecursorFeatures;
  composite: number; // weighted z-scored composite — higher = more resembles historical pre-spike setups
}
