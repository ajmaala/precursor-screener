import type { Bar } from "@/types/market";
import type { PrecursorConfig, PrecursorFeatures } from "@/types/precursor";

/**
 * Feature functions for the precursor engine. Each takes the bar history up to and including
 * `asOfIndex` (the last day of the precursor window, i.e. the day before a potential spike) and
 * returns one raw signal. Normalization/weighting happens in engine.ts, not here — these stay
 * simple and independently testable.
 *
 * The exact windows/thresholds are placeholders from config.ts — see
 * MASTER_PROMPT.md "Precursor parameters — deliberately deferred".
 */

function avgVolume(bars: Bar[], endIndex: number, window: number): number | null {
  const start = endIndex - window + 1;
  if (start < 0) return null;
  const slice = bars.slice(start, endIndex + 1);
  return slice.reduce((sum, b) => sum + b.volume, 0) / slice.length;
}

function avgTrueRange(bars: Bar[], endIndex: number, window: number): number | null {
  const start = endIndex - window + 1;
  if (start < 1) return null; // need a prior close for true range
  let sum = 0;
  for (let i = start; i <= endIndex; i++) {
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
    sum += tr;
  }
  return sum / (endIndex - start + 1);
}

function avgDailyRangePct(bars: Bar[], endIndex: number, window: number): number | null {
  const start = endIndex - window + 1;
  if (start < 0) return null;
  const slice = bars.slice(start, endIndex + 1);
  const pct = slice.map((b) => (b.close > 0 ? (b.high - b.low) / b.close : 0));
  return pct.reduce((sum, v) => sum + v, 0) / pct.length;
}

/** Recent (short-window) average volume vs. the preceding long-window baseline. >1 = expanding. */
export function relativeVolume(bars: Bar[], asOfIndex: number, config: PrecursorConfig): number | null {
  const { short, long } = config.lookbackWindows;
  const recent = avgVolume(bars, asOfIndex, short);
  const baselineEnd = asOfIndex - short;
  if (baselineEnd < 0) return null;
  const baseline = avgVolume(bars, baselineEnd, long);
  if (recent === null || baseline === null || baseline === 0) return null;
  return recent / baseline;
}

/** Ratio of long-window ATR to short-window ATR. >1 = recent volatility has contracted. */
export function volatilityContraction(bars: Bar[], asOfIndex: number, config: PrecursorConfig): number | null {
  const { short, long } = config.lookbackWindows;
  const shortAtr = avgTrueRange(bars, asOfIndex, short);
  const longAtr = avgTrueRange(bars, asOfIndex, long);
  if (shortAtr === null || longAtr === null || shortAtr === 0) return null;
  return longAtr / shortAtr;
}

/** Ratio of long-window avg daily range% to short-window avg daily range% ("coiling"). */
export function rangeTightening(bars: Bar[], asOfIndex: number, config: PrecursorConfig): number | null {
  const { short, long } = config.lookbackWindows;
  const shortRange = avgDailyRangePct(bars, asOfIndex, short);
  const longRange = avgDailyRangePct(bars, asOfIndex, long);
  if (shortRange === null || longRange === null || shortRange === 0) return null;
  return longRange / shortRange;
}

/** Where the current close sits within the medium-window high/low band. 0 = at the low, 1 = at the high. */
export function proximityToHighLow(bars: Bar[], asOfIndex: number, config: PrecursorConfig): number | null {
  const { medium } = config.lookbackWindows;
  const start = asOfIndex - medium + 1;
  if (start < 0) return null;
  const slice = bars.slice(start, asOfIndex + 1);
  const high = Math.max(...slice.map((b) => b.high));
  const low = Math.min(...slice.map((b) => b.low));
  if (high === low) return 0.5;
  return (bars[asOfIndex].close - low) / (high - low);
}

/**
 * Pearson correlation of daily returns between the ticker and a benchmark series over the
 * medium window. Returns null when no benchmark is supplied — this is a conditional feature,
 * not every ticker has a relevant sector benchmark (see MASTER_PROMPT.md universe scope notes).
 */
export function benchmarkCorrelation(
  bars: Bar[],
  benchmarkBars: Bar[] | null,
  asOfIndex: number,
  config: PrecursorConfig
): number | null {
  if (!benchmarkBars) return null;
  const { medium } = config.lookbackWindows;
  const start = asOfIndex - medium + 1;
  if (start < 1 || start >= benchmarkBars.length) return null;

  const returns = (series: Bar[], from: number, to: number) => {
    const out: number[] = [];
    for (let i = from; i <= to; i++) {
      out.push(series[i].close / series[i - 1].close - 1);
    }
    return out;
  };

  const a = returns(bars, start, asOfIndex);
  const b = returns(benchmarkBars, start, Math.min(asOfIndex, benchmarkBars.length - 1));
  if (a.length !== b.length || a.length < 2) return null;

  const meanA = a.reduce((s, v) => s + v, 0) / a.length;
  const meanB = b.reduce((s, v) => s + v, 0) / b.length;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < a.length; i++) {
    cov += (a[i] - meanA) * (b[i] - meanB);
    varA += (a[i] - meanA) ** 2;
    varB += (b[i] - meanB) ** 2;
  }
  if (varA === 0 || varB === 0) return null;
  return cov / Math.sqrt(varA * varB);
}

export function computeFeatures(
  bars: Bar[],
  asOfIndex: number,
  config: PrecursorConfig,
  benchmarkBars: Bar[] | null = null,
  macroActivity: number | null = null,
  insiderActivity: number | null = null
): PrecursorFeatures | null {
  const rv = relativeVolume(bars, asOfIndex, config);
  const vc = volatilityContraction(bars, asOfIndex, config);
  const rt = rangeTightening(bars, asOfIndex, config);
  const ph = proximityToHighLow(bars, asOfIndex, config);
  if (rv === null || vc === null || rt === null || ph === null) return null;

  return {
    relativeVolume: rv,
    volatilityContraction: vc,
    rangeTightening: rt,
    proximityToHighLow: ph,
    benchmarkCorrelation: benchmarkCorrelation(bars, benchmarkBars, asOfIndex, config),
    macroActivity,
    insiderActivity,
  };
}
