import type { CandidateDay } from "./market-minutes";

/**
 * Odds for a pre-market gapper bought at the 9:30 open and sold the same day.
 *
 * History: every US stock-day in the shared market dataset (market-minutes.ts) that opened at
 * least +10% above the prior close and traded at least MIN_PM_VOLUME shares pre-market. For
 * each one we keep what was knowable before the open (the features) and what the regular
 * session then did, measured from the 9:30 open (the outcomes). `scripts/gapper-odds.mjs`
 * writes that to data/gapper-history.json; pages read the small file, never the minute bars.
 *
 * Model: k nearest neighbours. A new gapper is compared with every past gapper on a few
 * transformed, standardized features; the k closest are its "similar past gappers". Each
 * probability is the share of those neighbours where the outcome happened, shrunk toward the
 * whole-sample base rate (SHRINK pseudo-observations), so 3 hits out of 40 can't become a wild
 * number. Medians and quartiles come from the same mixture (neighbours + a thin slice of the
 * whole sample), so they agree with the probabilities.
 *
 * These are historical frequencies of a sample, not predictions. `backtest` trains on the
 * sessions before a cutoff and scores the later ones; the result is shown wherever the odds
 * are, including the parts the model is bad at.
 *
 * Pure functions only (no I/O), so the build script, the server and client components can all
 * import this file.
 *
 * Known limits:
 *   - Survivorship: only stocks listed today are in the dataset, which flatters the numbers.
 *   - The dataset also requires 300k+ shares on the day (the daily bar's volume, extended hours
 *     included), which is not knowable at 9:30.
 *   - History is selected on the OFFICIAL open (>= +10%). A stock that is +12% pre-market and
 *     opens at +8% has no counterpart here.
 *   - Float and market cap are today's values, not the values on the day.
 *   - One session can crowd a short window: on a market-wide gap day hundreds of stocks qualify
 *     at once (2026-11-23 supplies 197 of 4,202 rows). `runBacktest` therefore also scores the
 *     test without its busiest session, and each probability is graded on its worse showing.
 */

export const MIN_PM_VOLUME = 50_000;
/** 09:15 ET. A 15-minute-delayed feed read at the 9:30 bell shows the pre-market up to here. */
export const DELAYED_VIEW_M = 555;
const PRE_START_M = 240;

export const HEALTH_SECTORS = ["Health Technology", "Health Services"];
export const HEALTH_FILTER = "Health (all)";

/** True when `sector` passes the page's sector filter (null = everything). */
export function sectorMatches(sector: string | null | undefined, filter: string | null | undefined): boolean {
  if (!filter) return true;
  if (filter === HEALTH_FILTER) return HEALTH_SECTORS.includes(sector ?? "");
  return sector === filter;
}

// ---------------------------------------------------------------------------------------------
// History records

/** One gapper-day. Percentages are fractions (0.25 = +25%). */
export interface GapperDay {
  date: string; // YYYY-MM-DD, Eastern
  symbol: string;
  sector: string; // TradingView sector of today's listing
  prevClose: number; // prior session's close, split-adjusted
  // ---- knowable at 9:30 (full pre-market, 04:00-09:30 ET)
  /** Last pre-market price vs the prior close: the pre-open stand-in for the gap. */
  gapPct: number;
  pmHighPct: number; // pre-market high vs the prior close
  pmLowPct: number; // pre-market low vs the prior close
  pmVolume: number; // shares
  avgVol20: number | null; // mean daily volume of the 20 sessions before the day
  floatShares: number | null; // TODAY's value
  marketCap: number | null; // TODAY's value
  // ---- the same inputs as a 15-minute-delayed feed shows them at the bell (through 09:14)
  gapPctDelayed: number | null; // null when there were no trades before 09:15
  pmHighPctDelayed: number | null;
  pmLowPctDelayed: number | null;
  pmVolumeDelayed: number;
  // ---- not knowable at 9:30
  openGapPct: number; // the actual 9:30 open vs the prior close
  /** How far the actual open was from the last pre-market price (open / pmLast - 1). */
  openVsPmLastPct: number;
  highPct: number; // regular-session high vs the open
  lowPct: number; // regular-session low vs the open
  closePct: number; // close vs the open
  minutesToHigh: number; // minutes from 9:30 to the bar that printed the high
}

const FIELDS: (keyof GapperDay)[] = [
  "date",
  "symbol",
  "sector",
  "prevClose",
  "gapPct",
  "pmHighPct",
  "pmLowPct",
  "pmVolume",
  "avgVol20",
  "floatShares",
  "marketCap",
  "gapPctDelayed",
  "pmHighPctDelayed",
  "pmLowPctDelayed",
  "pmVolumeDelayed",
  "openGapPct",
  "openVsPmLastPct",
  "highPct",
  "lowPct",
  "closePct",
  "minutesToHigh",
];

export interface GapperHistoryFile {
  version: 1;
  builtAt: string;
  /** What the file covers, for the sample line on the page. */
  sample: {
    sessions: number; // sessions with minute data
    sessionsMissing: number; // sessions in the window whose minute data was not there (0 = complete)
    firstDate: string;
    lastDate: string;
    gapRows: number; // gap10 rows with usable minute data
    noPremarket: number; // dropped: no pre-market trades
    thinPremarket: number; // dropped: fewer than MIN_PM_VOLUME pre-market shares
    minPmVolume: number;
    n: number; // rows kept
  };
  fields: string[];
  rows: (string | number | null)[][];
}

const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * The record for one candidate-day, or null when it has no pre-market trades. Callers apply
 * the gap10 and pre-market volume filters.
 */
export function toGapperDay(row: CandidateDay): GapperDay | null {
  const { candidate: c, session: s, bars } = row;
  if (s.pmLast === null || s.pmHigh === null || s.pmLow === null) return null;
  if (!(c.prevClose > 0) || !(s.pmLast > 0)) return null;

  let dHigh: number | null = null;
  let dLow: number | null = null;
  let dLast: number | null = null;
  let dVolume = 0;
  for (const b of bars) {
    if (b.m < PRE_START_M || b.m >= DELAYED_VIEW_M) continue;
    if (dHigh === null || b.h > dHigh) dHigh = b.h;
    if (dLow === null || b.l < dLow) dLow = b.l;
    dLast = b.c;
    dVolume += b.v;
  }
  const vs = (price: number | null) => (price === null ? null : round(price / c.prevClose - 1, 5));

  return {
    date: c.date,
    symbol: c.symbol,
    sector: c.sector,
    prevClose: round(c.prevClose, 4),
    gapPct: round(s.pmLast / c.prevClose - 1, 5),
    pmHighPct: round(s.pmHigh / c.prevClose - 1, 5),
    pmLowPct: round(s.pmLow / c.prevClose - 1, 5),
    pmVolume: Math.round(s.pmVolume),
    avgVol20: c.avgVol20 === null ? null : Math.round(c.avgVol20),
    floatShares: c.floatShares === null ? null : Math.round(c.floatShares),
    marketCap: c.marketCap === null ? null : Math.round(c.marketCap),
    gapPctDelayed: vs(dLast),
    pmHighPctDelayed: vs(dHigh),
    pmLowPctDelayed: vs(dLow),
    pmVolumeDelayed: Math.round(dVolume),
    openGapPct: round(s.gapPct, 5),
    openVsPmLastPct: round(s.open / s.pmLast - 1, 5),
    highPct: round(s.hodFromOpenPct, 5),
    lowPct: round(s.lodFromOpenPct, 5),
    closePct: round(s.closeFromOpenPct, 5),
    minutesToHigh: s.minutesToHod,
  };
}

/** Column-oriented encoding: one array per gapper-day, in FIELDS order (keeps the file small). */
export function encodeHistory(days: GapperDay[]): Pick<GapperHistoryFile, "fields" | "rows"> {
  return { fields: [...FIELDS], rows: days.map((d) => FIELDS.map((f) => d[f])) };
}

export function decodeHistory(file: Pick<GapperHistoryFile, "fields" | "rows">): GapperDay[] {
  const index = FIELDS.map((f) => file.fields.indexOf(f));
  const missing = FIELDS.filter((_, i) => index[i] < 0);
  if (missing.length > 0) throw new Error(`gapper history is missing fields: ${missing.join(", ")}`);
  return file.rows.map((row) => {
    const out: Record<string, string | number | null> = {};
    FIELDS.forEach((f, i) => {
      out[f] = row[index[i]];
    });
    return out as unknown as GapperDay;
  });
}

// ---------------------------------------------------------------------------------------------
// Outcomes and descriptive statistics

export type TargetKey = "high20" | "high50" | "closeUp" | "low20";

export const TARGETS: { key: TargetKey; label: string; short: string; hit: (d: GapperDay) => boolean }[] = [
  { key: "high20", label: "High reached +20% or more above the open", short: "High ≥ +20%", hit: (d) => d.highPct >= 0.2 },
  { key: "high50", label: "High reached +50% or more above the open", short: "High ≥ +50%", hit: (d) => d.highPct >= 0.5 },
  { key: "closeUp", label: "Closed above the open", short: "Close > open", hit: (d) => d.closePct > 0 },
  { key: "low20", label: "Low reached −20% or worse below the open", short: "Low ≤ −20%", hit: (d) => d.lowPct <= -0.2 },
];

export interface Quartiles {
  p25: number;
  p50: number;
  p75: number;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function quartiles(values: number[]): Quartiles {
  const s = [...values].sort((a, b) => a - b);
  return { p25: quantileSorted(s, 0.25), p50: quantileSorted(s, 0.5), p75: quantileSorted(s, 0.75) };
}

function rate(days: GapperDay[], pred: (d: GapperDay) => boolean): number {
  return days.length ? days.filter(pred).length / days.length : NaN;
}

export const HIGH_THRESHOLDS = [0.1, 0.2, 0.3, 0.5, 1];
export const LOW_THRESHOLDS = [-0.1, -0.2, -0.3, -0.5];

export interface BaseRates {
  n: number;
  sessions: number;
  firstDate: string | null;
  lastDate: string | null;
  /** Share whose regular-session HIGH reached each threshold above the open. */
  highAtLeast: { threshold: number; share: number }[];
  /** Share whose CLOSE was at least each threshold above the open. */
  closeAtLeast: { threshold: number; share: number }[];
  /** Share whose LOW reached each threshold below the open. */
  lowAtMost: { threshold: number; share: number }[];
  targets: Record<TargetKey, number>;
  high: Quartiles;
  low: Quartiles;
  close: Quartiles;
  meanHigh: number;
  meanClose: number;
  minutesToHigh: Quartiles;
  highInFirst30: number; // share whose high came within 30 minutes of the open
}

function targetRates(days: GapperDay[]): Record<TargetKey, number> {
  const out = {} as Record<TargetKey, number>;
  for (const t of TARGETS) out[t.key] = rate(days, t.hit);
  return out;
}

export function baseRates(days: GapperDay[]): BaseRates {
  const dates = [...new Set(days.map((d) => d.date))].sort();
  return {
    n: days.length,
    sessions: dates.length,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
    highAtLeast: HIGH_THRESHOLDS.map((threshold) => ({ threshold, share: rate(days, (d) => d.highPct >= threshold) })),
    closeAtLeast: HIGH_THRESHOLDS.map((threshold) => ({ threshold, share: rate(days, (d) => d.closePct >= threshold) })),
    lowAtMost: LOW_THRESHOLDS.map((threshold) => ({ threshold, share: rate(days, (d) => d.lowPct <= threshold) })),
    targets: targetRates(days),
    high: quartiles(days.map((d) => d.highPct)),
    low: quartiles(days.map((d) => d.lowPct)),
    close: quartiles(days.map((d) => d.closePct)),
    meanHigh: mean(days.map((d) => d.highPct)),
    meanClose: mean(days.map((d) => d.closePct)),
    minutesToHigh: quartiles(days.map((d) => d.minutesToHigh)),
    highInFirst30: rate(days, (d) => d.minutesToHigh < 30),
  };
}

// ---------------------------------------------------------------------------------------------
// Features

/** What the model needs to know about a gapper before the open. */
export interface GapperFeatures {
  gapPct: number; // last pre-market price vs the prior close
  pmHighPct: number; // pre-market high vs the prior close
  pmLowPct: number | null;
  pmVolume: number; // shares
  avgVolume: number | null; // average daily volume (20 sessions in the history)
  prevClose: number;
  floatShares: number | null;
  marketCap: number | null;
  sector: string | null;
}

/**
 * Features of a past gapper-day. `delayed` gives them as a 15-minute-delayed feed showed them
 * at the bell (null when the stock had not traded by 09:15).
 */
export function featuresOf(d: GapperDay, delayed = false): GapperFeatures | null {
  const shared = {
    avgVolume: d.avgVol20,
    prevClose: d.prevClose,
    floatShares: d.floatShares,
    marketCap: d.marketCap,
    sector: d.sector,
  };
  if (!delayed) {
    return { gapPct: d.gapPct, pmHighPct: d.pmHighPct, pmLowPct: d.pmLowPct, pmVolume: d.pmVolume, ...shared };
  }
  if (d.gapPctDelayed === null || d.pmHighPctDelayed === null || d.pmVolumeDelayed <= 0) return null;
  return {
    gapPct: d.gapPctDelayed,
    pmHighPct: d.pmHighPctDelayed,
    pmLowPct: d.pmLowPctDelayed,
    pmVolume: d.pmVolumeDelayed,
    ...shared,
  };
}

const lg = (x: number) => Math.log10(Math.max(x, 1e-9));
const pmPrice = (f: GapperFeatures) => f.prevClose * (1 + f.gapPct);

export type DimKey = "gap" | "fade" | "range" | "pmVol" | "relVol" | "price" | "float" | "rotation" | "mktCap" | "health";

/** Every feature the model can use: a label for the page and the transform applied before standardizing. */
export const DIMS: Record<DimKey, { label: string; tf: (f: GapperFeatures) => number | null }> = {
  gap: {
    label: "Size of the gap (last pre-market price vs prior close)",
    tf: (f) => Math.log1p(Math.max(-0.5, f.gapPct)),
  },
  fade: {
    label: "Last pre-market price vs the pre-market high",
    tf: (f) => Math.log((1 + f.gapPct) / (1 + Math.max(f.pmHighPct, f.gapPct))),
  },
  range: {
    label: "Where the last price sits in the pre-market range",
    tf: (f) =>
      f.pmLowPct !== null && f.pmHighPct - f.pmLowPct > 1e-9
        ? Math.min(1, Math.max(0, (f.gapPct - f.pmLowPct) / (f.pmHighPct - f.pmLowPct)))
        : null,
  },
  pmVol: { label: "Pre-market volume (shares)", tf: (f) => lg(f.pmVolume) },
  relVol: {
    label: "Pre-market volume vs average daily volume",
    tf: (f) => (f.avgVolume && f.avgVolume > 0 ? lg(f.pmVolume / f.avgVolume) : null),
  },
  price: { label: "Share price", tf: (f) => lg(pmPrice(f)) },
  float: {
    label: "Float (today's value)",
    tf: (f) => (f.floatShares && f.floatShares > 0 ? lg(f.floatShares) : null),
  },
  rotation: {
    label: "Pre-market volume vs float (today's float)",
    tf: (f) => (f.floatShares && f.floatShares > 0 ? lg(f.pmVolume / f.floatShares) : null),
  },
  mktCap: {
    label: "Market cap (today's value)",
    tf: (f) => (f.marketCap && f.marketCap > 0 ? lg(f.marketCap) : null),
  },
  health: { label: "Health sector (yes/no)", tf: (f) => (HEALTH_SECTORS.includes(f.sector ?? "") ? 1 : 0) },
};

export interface ModelConfig {
  name: string;
  k: number; // neighbours
  shrink: number; // pseudo-observations of the base rate added to the neighbour counts
  dims: { key: DimKey; weight: number }[];
}

const dimsOf = (...keys: DimKey[]) => keys.map((key) => ({ key, weight: 1 }));

/** Used only when no backtest file exists yet; the build script picks the real one. */
export const FALLBACK_CONFIG: ModelConfig = {
  name: "Pre-market tape",
  k: 100,
  shrink: 20,
  dims: dimsOf("gap", "fade", "pmVol", "relVol", "price"),
};

/**
 * The candidates tried on the training period. Fixed before any test-period result was
 * looked at: four feature sets x three values of k x two strengths of shrinkage.
 */
export function candidateConfigs(): ModelConfig[] {
  const sets: { name: string; dims: DimKey[] }[] = [
    { name: "Gap, price, relative volume", dims: ["gap", "price", "relVol"] },
    { name: "Pre-market tape", dims: ["gap", "fade", "pmVol", "relVol", "price"] },
    { name: "Pre-market tape + float", dims: ["gap", "fade", "pmVol", "relVol", "price", "float"] },
    { name: "Pre-market tape + float + health flag", dims: ["gap", "fade", "pmVol", "relVol", "price", "float", "health"] },
  ];
  const out: ModelConfig[] = [];
  for (const set of sets) {
    for (const k of [50, 100, 200]) {
      for (const shrink of [10, 20]) out.push({ name: set.name, k, shrink, dims: dimsOf(...set.dims) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The model

export interface Neighbour {
  date: string;
  symbol: string;
  distance: number;
  gapPct: number;
  price: number;
  highPct: number;
  lowPct: number;
  closePct: number;
  minutesToHigh: number;
}

export interface Odds {
  k: number; // neighbours used
  n: number; // gapper-days the neighbours were drawn from
  shrink: number;
  /** Shrunk probabilities: (hits + shrink x base rate) / (k + shrink). */
  p: Record<TargetKey, number>;
  /** Neighbours where the outcome happened (the raw count behind `p`). */
  hits: Record<TargetKey, number>;
  /** From the open, as fractions. Quartiles of the same neighbours-plus-base mixture. */
  high: Quartiles;
  low: Quartiles;
  close: Quartiles;
  minutesToHigh: Quartiles;
  highInFirst30: number;
  /** Mean distance to the neighbours, and where that sits among past gappers (0-1; high = unusual). */
  meanDistance: number;
  distancePercentile: number;
  /**
   * The session that supplies the most neighbours, and how many. Gappers on one day share that
   * day's market, so many neighbours from one session are fewer independent cases than they look.
   */
  topSession: { date: string; count: number } | null;
  neighbours: Neighbour[]; // closest first
}

export interface GapperModel {
  config: ModelConfig;
  n: number;
  base: Record<TargetKey, number>;
  predict(features: GapperFeatures, options?: { keepNeighbours?: number }): Odds;
}

const Z_CLAMP = 3.5;
const DISTANCE_SAMPLE = 400;

interface Series {
  values: number[];
  order: number[]; // row indices, ascending by value
}

function series(values: number[]): Series {
  return { values, order: values.map((_, i) => i).sort((a, b) => values[a] - values[b]) };
}

/** Quantiles of a weighted sample, walking the pre-sorted order once. `qs` ascending. */
function weightedQuantiles(s: Series, weights: Float64Array, total: number, qs: number[]): number[] {
  const out: number[] = [];
  let acc = 0;
  let qi = 0;
  for (const i of s.order) {
    acc += weights[i];
    while (qi < qs.length && acc >= qs[qi] * total - 1e-9) {
      out.push(s.values[i]);
      qi++;
    }
    if (qi === qs.length) break;
  }
  const last = s.values[s.order[s.order.length - 1]];
  while (out.length < qs.length) out.push(last);
  return out;
}

/**
 * Fits the model on `train`: standardizes each feature on these rows (missing values sit at
 * the mean) and keeps the vectors so many predictions are fast.
 */
export function makeModel(train: GapperDay[], config: ModelConfig): GapperModel {
  const n = train.length;
  const dims = config.dims.map((d) => ({ ...d, tf: DIMS[d.key].tf }));
  const raw = train.map((d) => {
    const f = featuresOf(d)!;
    return dims.map((dim) => dim.tf(f));
  });
  const stats = dims.map((_, j) => {
    const xs = raw.map((v) => v[j]).filter((x): x is number => x !== null && Number.isFinite(x));
    const m = xs.length ? mean(xs) : 0;
    const sd = Math.sqrt(xs.length ? mean(xs.map((x) => (x - m) ** 2)) : 0) || 1;
    return { mean: m, sd };
  });
  const standardize = (v: (number | null)[]) =>
    v.map((x, j) => {
      if (x === null || !Number.isFinite(x)) return 0;
      return Math.max(-Z_CLAMP, Math.min(Z_CLAMP, (x - stats[j].mean) / stats[j].sd));
    });
  const vectors = raw.map(standardize);
  const weights = dims.map((d) => d.weight);

  const base = targetRates(train);
  const hitFlags = TARGETS.map((t) => train.map((d) => (t.hit(d) ? 1 : 0)));
  const highs = series(train.map((d) => d.highPct));
  const lows = series(train.map((d) => d.lowPct));
  const closes = series(train.map((d) => d.closePct));
  const minutes = series(train.map((d) => d.minutesToHigh));
  const first30 = rate(train, (d) => d.minutesToHigh < 30);

  const k = Math.max(1, Math.min(config.k, n));

  /**
   * The k nearest rows to `t` (optionally skipping one row), closest first; ties keep row
   * order. One pass with a small sorted buffer instead of sorting every distance.
   */
  const nearest = (t: number[], skip = -1): { idx: number; dist: number }[] => {
    const topIdx = new Int32Array(k);
    const topDist = new Float64Array(k);
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (i === skip) continue;
      const v = vectors[i];
      let dist = 0;
      for (let j = 0; j < v.length; j++) dist += weights[j] * (v[j] - t[j]) ** 2;
      if (count === k && !(dist < topDist[k - 1])) continue;
      let p = count < k ? count++ : k - 1;
      while (p > 0 && topDist[p - 1] > dist) {
        topDist[p] = topDist[p - 1];
        topIdx[p] = topIdx[p - 1];
        p--;
      }
      topDist[p] = dist;
      topIdx[p] = i;
    }
    const out: { idx: number; dist: number }[] = [];
    for (let p = 0; p < count; p++) out.push({ idx: topIdx[p], dist: topDist[p] });
    return out;
  };
  const meanDist = (nn: { dist: number }[]) => mean(nn.map((x) => Math.sqrt(x.dist)));

  // How far a typical past gapper is from ITS neighbours, to tell when a new one has no close
  // matches. Computed once, on an evenly spaced sample, the first time it is needed.
  let reference: number[] | null = null;
  const distanceReference = () => {
    if (reference) return reference;
    const step = Math.max(1, Math.floor(n / DISTANCE_SAMPLE));
    const out: number[] = [];
    for (let i = 0; i < n; i += step) out.push(meanDist(nearest(vectors[i], i)));
    reference = out.sort((a, b) => a - b);
    return reference;
  };

  return {
    config,
    n,
    base,
    predict(features, options) {
      const t = standardize(dims.map((dim) => dim.tf(features)));
      const nn = nearest(t);
      const hits = {} as Record<TargetKey, number>;
      const p = {} as Record<TargetKey, number>;
      TARGETS.forEach((target, ti) => {
        let h = 0;
        for (const x of nn) h += hitFlags[ti][x.idx];
        hits[target.key] = h;
        p[target.key] = (h + config.shrink * base[target.key]) / (nn.length + config.shrink);
      });

      // Mixture: each neighbour weighs 1, the whole sample together weighs `shrink`.
      const w = new Float64Array(n).fill(n > 0 ? config.shrink / n : 0);
      for (const x of nn) w[x.idx] += 1;
      const total = nn.length + config.shrink;
      const q = (s: Series): Quartiles => {
        const [p25, p50, p75] = weightedQuantiles(s, w, total, [0.25, 0.5, 0.75]);
        return { p25, p50, p75 };
      };
      let nnFirst30 = 0;
      for (const x of nn) if (train[x.idx].minutesToHigh < 30) nnFirst30++;

      const md = meanDist(nn);
      const ref = distanceReference();
      let below = 0;
      while (below < ref.length && ref[below] <= md) below++;

      const perSession = new Map<string, number>();
      let topSession: { date: string; count: number } | null = null;
      for (const x of nn) {
        const date = train[x.idx].date;
        const count = (perSession.get(date) ?? 0) + 1;
        perSession.set(date, count);
        if (!topSession || count > topSession.count) topSession = { date, count };
      }

      const keep = options?.keepNeighbours ?? nn.length;
      return {
        k: nn.length,
        n,
        shrink: config.shrink,
        p,
        hits,
        high: q(highs),
        low: q(lows),
        close: q(closes),
        minutesToHigh: q(minutes),
        highInFirst30: (nnFirst30 + config.shrink * first30) / total,
        meanDistance: md,
        distancePercentile: ref.length ? below / ref.length : 0,
        topSession,
        neighbours: nn.slice(0, keep).map((x) => {
          const d = train[x.idx];
          return {
            date: d.date,
            symbol: d.symbol,
            distance: Math.sqrt(x.dist),
            gapPct: d.gapPct,
            price: d.prevClose * (1 + d.gapPct),
            highPct: d.highPct,
            lowPct: d.lowPct,
            closePct: d.closePct,
            minutesToHigh: d.minutesToHigh,
          };
        }),
      };
    },
  };
}

/**
 * Is a neighbour frequency clearly different from the base rate? True when it is more than
 * two standard errors away (the error a base-rate coin would show over `k` draws) AND at least
 * five percentage points away, so a large k can't make a trivial difference look meaningful.
 * Returns +1 (clearly higher), -1 (clearly lower) or 0.
 */
export function clearlyDifferent(hits: number, k: number, base: number): -1 | 0 | 1 {
  if (k <= 0 || !(base > 0 && base < 1)) return 0;
  const freq = hits / k;
  const se = Math.sqrt((base * (1 - base)) / k);
  if (Math.abs(freq - base) < 2 * se || Math.abs(freq - base) < 0.05) return 0;
  return freq > base ? 1 : -1;
}

// ---------------------------------------------------------------------------------------------
// Honest test: train before a cutoff, score what came after

export interface CalibrationRow {
  bucket: string; // predicted-probability range, e.g. "20–30%"
  n: number;
  predicted: number; // mean predicted probability in the bucket
  actual: number; // how often it happened
}

export interface TargetScore {
  key: TargetKey;
  label: string;
  short: string;
  baseRateTrain: number;
  baseRate: number; // in the scored rows
  positives: number;
  auc: number; // 0.5 = coin flip
  aucLow: number | null; // 95% interval from resampling whole sessions
  aucHigh: number | null;
  brierModel: number;
  brierBase: number; // always predicting the training base rate
  skill: number; // 1 - brierModel / brierBase (> 0 = better than the base rate)
  meanPredicted: number;
  calibrationError: number; // n-weighted mean |predicted - actual| over the buckets
  calibration: CalibrationRow[];
  top: { n: number; predicted: number; actual: number }; // the fifth with the highest predicted probability
  bottom: { n: number; predicted: number; actual: number };
}

export interface GroupOutcome {
  label: string;
  n: number;
  meanHigh: number;
  medianHigh: number;
  meanClose: number;
  medianClose: number;
  medianLow: number;
  closedUp: number; // share that closed above the open
  high20: number;
  high50: number;
  low20: number;
}

export interface BandCheck {
  label: string;
  belowMedian: number; // share of actual values below the predicted median (ideal 50%)
  insideBand: number; // share inside the predicted 25th-75th band (ideal 50%)
}

export interface Scorecard {
  n: number;
  sessions: number;
  firstDate: string | null;
  lastDate: string | null;
  targets: TargetScore[];
  meanSkill: number;
  /** What a trader gets: outcomes of the model's top fifth by P(high >= +20%), vs everyone. */
  trader: GroupOutcome[];
  bands: BandCheck[];
}

interface Prediction {
  day: GapperDay;
  odds: Odds;
}

function aucScore(scores: number[], labels: boolean[]): number {
  const pairs = scores.map((s, i) => ({ s, y: labels[i] })).sort((a, b) => a.s - b.s);
  let rank = 0;
  let sumPos = 0;
  let nPos = 0;
  for (let i = 0; i < pairs.length; ) {
    let j = i;
    while (j < pairs.length && pairs[j].s === pairs[i].s) j++;
    const avgRank = (2 * rank + 1 + (j - i)) / 2;
    for (let t = i; t < j; t++) {
      if (pairs[t].y) {
        sumPos += avgRank;
        nPos++;
      }
    }
    rank += j - i;
    i = j;
  }
  const nNeg = pairs.length - nPos;
  return nPos && nNeg ? (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg) : NaN;
}

/** Small seeded generator so the resampled intervals are reproducible. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95% interval for the AUC, resampling whole sessions (gappers on one day are not independent). */
function aucInterval(scores: number[], labels: boolean[], dates: string[], rounds = 400): [number, number] | null {
  const byDate = new Map<string, number[]>();
  dates.forEach((d, i) => {
    const list = byDate.get(d);
    if (list) list.push(i);
    else byDate.set(d, [i]);
  });
  const groups = [...byDate.values()];
  if (groups.length < 10) return null;
  const rand = mulberry32(20261124);
  const out: number[] = [];
  for (let r = 0; r < rounds; r++) {
    const s: number[] = [];
    const y: boolean[] = [];
    for (let g = 0; g < groups.length; g++) {
      for (const i of groups[Math.floor(rand() * groups.length)]) {
        s.push(scores[i]);
        y.push(labels[i]);
      }
    }
    const a = aucScore(s, y);
    if (Number.isFinite(a)) out.push(a);
  }
  if (out.length < rounds / 2) return null;
  out.sort((a, b) => a - b);
  return [quantileSorted(out, 0.025), quantileSorted(out, 0.975)];
}

const CALIBRATION_EDGES = [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0001];

function groupOutcome(label: string, days: GapperDay[]): GroupOutcome {
  const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
  const rates = targetRates(days);
  return {
    label,
    n: days.length,
    meanHigh: mean(days.map((d) => d.highPct)),
    medianHigh: quantileSorted(sorted(days.map((d) => d.highPct)), 0.5),
    meanClose: mean(days.map((d) => d.closePct)),
    medianClose: quantileSorted(sorted(days.map((d) => d.closePct)), 0.5),
    medianLow: quantileSorted(sorted(days.map((d) => d.lowPct)), 0.5),
    closedUp: rates.closeUp,
    high20: rates.high20,
    high50: rates.high50,
    low20: rates.low20,
  };
}

function scorePredictions(preds: Prediction[], trainBase: Record<TargetKey, number>, intervals: boolean): Scorecard {
  const dates = preds.map((x) => x.day.date);
  const fifth = Math.max(1, Math.floor(preds.length / 5));

  const targets = TARGETS.map((target): TargetScore => {
    const p = preds.map((x) => x.odds.p[target.key]);
    const y = preds.map((x) => target.hit(x.day));
    const y01: number[] = y.map((v) => (v ? 1 : 0));
    const brier = (q: number[]) => mean(q.map((v, i) => (v - y01[i]) ** 2));
    const brierModel = brier(p);
    const brierBase = brier(p.map(() => trainBase[target.key]));
    const calibration: CalibrationRow[] = [];
    for (let b = 0; b < CALIBRATION_EDGES.length - 1; b++) {
      const lo = CALIBRATION_EDGES[b];
      const hi = CALIBRATION_EDGES[b + 1];
      const idx: number[] = [];
      p.forEach((v, i) => {
        if (v >= lo && v < hi) idx.push(i);
      });
      if (idx.length === 0) continue;
      calibration.push({
        bucket: `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`,
        n: idx.length,
        predicted: mean(idx.map((i) => p[i])),
        actual: mean(idx.map((i) => y01[i])),
      });
    }
    const order = p.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v || a.i - b.i);
    const part = (rows: { i: number }[]) => ({
      n: rows.length,
      predicted: mean(rows.map((o) => p[o.i])),
      actual: mean(rows.map((o) => y01[o.i])),
    });
    const interval = intervals ? aucInterval(p, y, dates) : null;
    return {
      key: target.key,
      label: target.label,
      short: target.short,
      baseRateTrain: trainBase[target.key],
      baseRate: mean(y01),
      positives: y01.reduce((a, b) => a + b, 0),
      auc: aucScore(p, y),
      aucLow: interval ? interval[0] : null,
      aucHigh: interval ? interval[1] : null,
      brierModel,
      brierBase,
      skill: 1 - brierModel / brierBase,
      meanPredicted: mean(p),
      calibrationError: calibration.reduce((s, c) => s + c.n * Math.abs(c.predicted - c.actual), 0) / Math.max(1, p.length),
      calibration,
      top: part(order.slice(-fifth)),
      bottom: part(order.slice(0, fifth)),
    };
  });

  const byHigh20 = preds
    .map((x, i) => ({ x, i }))
    .sort((a, b) => a.x.odds.p.high20 - b.x.odds.p.high20 || a.i - b.i)
    .map((o) => o.x.day);
  const trader = [
    groupOutcome("Top fifth by P(high ≥ +20%)", byHigh20.slice(-fifth)),
    groupOutcome("Middle three fifths", byHigh20.slice(fifth, byHigh20.length - fifth)),
    groupOutcome("Bottom fifth by P(high ≥ +20%)", byHigh20.slice(0, fifth)),
    groupOutcome("All scored gappers", byHigh20),
  ];

  const band = (label: string, actual: (d: GapperDay) => number, predicted: (o: Odds) => Quartiles): BandCheck => ({
    label,
    belowMedian: mean(preds.map((x) => (actual(x.day) < predicted(x.odds).p50 ? 1 : 0))),
    insideBand: mean(
      preds.map((x) => {
        const q = predicted(x.odds);
        const v = actual(x.day);
        return v >= q.p25 && v <= q.p75 ? 1 : 0;
      })
    ),
  });

  const sessionDates = [...new Set(dates)].sort();
  return {
    n: preds.length,
    sessions: sessionDates.length,
    firstDate: sessionDates[0] ?? null,
    lastDate: sessionDates[sessionDates.length - 1] ?? null,
    targets,
    meanSkill: mean(targets.map((t) => t.skill)),
    trader,
    bands: [
      band("High from the open", (d) => d.highPct, (o) => o.high),
      band("Low from the open", (d) => d.lowPct, (o) => o.low),
      band("Close from the open", (d) => d.closePct, (o) => o.close),
    ],
  };
}

function predictAll(model: GapperModel, days: GapperDay[], delayed = false): Prediction[] {
  const out: Prediction[] = [];
  for (const day of days) {
    const f = featuresOf(day, delayed);
    if (f) out.push({ day, odds: model.predict(f, { keepNeighbours: 0 }) });
  }
  return out;
}

/**
 * Train strictly before `cutoff`, score the gappers on or after it. `delayed` scores the same
 * rows with the inputs a 15-minute-delayed feed showed at the bell (the model itself is still
 * fitted on full pre-market inputs, as the live table's is). `skipDate` leaves one test session
 * out of the scoring.
 */
export function backtest(days: GapperDay[], cutoff: string, config: ModelConfig, delayed = false, skipDate: string | null = null): Scorecard {
  const train = days.filter((d) => d.date < cutoff);
  const test = days.filter((d) => d.date >= cutoff && d.date !== skipDate);
  const model = makeModel(train, config);
  return scorePredictions(predictAll(model, test, delayed), model.base, true);
}

export interface BusiestSession {
  date: string;
  n: number; // gapper-days on that session
  share: number; // of the rows it was found in
  typical: number; // median gapper-days per session in the same rows, for comparison
  /** How often each outcome happened among that session's gappers. */
  rates: Record<TargetKey, number>;
}

/**
 * The session with the most gapper-days. On a market-wide gap day hundreds of stocks open up
 * 10%+ with the index; they share one day's market and are mostly large, dull names, so one
 * such session can dominate (and flatter) anything computed over a few months.
 */
export function busiestSession(days: GapperDay[]): BusiestSession | null {
  const counts = new Map<string, number>();
  for (const d of days) counts.set(d.date, (counts.get(d.date) ?? 0) + 1);
  let best: string | null = null;
  for (const [date, n] of counts) if (best === null || n > (counts.get(best) ?? 0)) best = date;
  if (best === null) return null;
  const rows = days.filter((d) => d.date === best);
  const perSession = [...counts.values()].sort((a, b) => a - b);
  return {
    date: best,
    n: rows.length,
    share: rows.length / days.length,
    typical: quantileSorted(perSession, 0.5),
    rates: targetRates(rows),
  };
}

/** A test session supplying at least this share of the test rows gets a with/without comparison. */
export const DOMINANT_SHARE = 0.05;

export interface ValidationResult {
  config: ModelConfig;
  n: number; // validation predictions pooled over the folds
  meanSkill: number; // mean Brier skill over the four probabilities (the selection criterion)
  auc: Record<TargetKey, number>;
  skill: Record<TargetKey, number>;
}

/**
 * Walk-forward validation INSIDE the training period: the training sessions are cut into five
 * consecutive blocks; blocks 3, 4 and 5 are each predicted from the blocks before them, and
 * the predictions are pooled. Nothing on or after the test cutoff is touched. `delayed` scores
 * the held-out blocks with the inputs a 15-minute-delayed feed showed at the bell.
 */
export function validate(train: GapperDay[], config: ModelConfig, delayed = false): ValidationResult {
  const dates = [...new Set(train.map((d) => d.date))].sort();
  const edge = (b: number) => dates[Math.min(dates.length - 1, Math.floor((dates.length * b) / 5))];
  const pooled: Prediction[] = [];
  const baseSum = {} as Record<TargetKey, number>;
  for (const t of TARGETS) baseSum[t.key] = 0;
  let baseN = 0;
  for (let b = 2; b < 5; b++) {
    const from = edge(b);
    const to = b === 4 ? null : edge(b + 1);
    const fit = train.filter((d) => d.date < from);
    const held = train.filter((d) => d.date >= from && (to === null || d.date < to));
    if (fit.length < 50 || held.length === 0) continue;
    const model = makeModel(fit, config);
    const preds = predictAll(model, held, delayed);
    for (const x of preds) pooled.push(x);
    for (const t of TARGETS) baseSum[t.key] += model.base[t.key] * preds.length;
    baseN += preds.length;
  }
  const refBase = {} as Record<TargetKey, number>;
  for (const t of TARGETS) refBase[t.key] = baseN ? baseSum[t.key] / baseN : NaN;
  const card = scorePredictions(pooled, refBase, false);
  const auc = {} as Record<TargetKey, number>;
  const skill = {} as Record<TargetKey, number>;
  for (const t of card.targets) {
    auc[t.key] = t.auc;
    skill[t.key] = t.skill;
  }
  return { config, n: pooled.length, meanSkill: card.meanSkill, auc, skill };
}

export interface FeatureEffect {
  key: DimKey;
  label: string;
  /** Validation AUC lost when the feature is removed from the chosen model (per probability). */
  aucDrop: Record<TargetKey, number>;
  /** AUC of the feature alone on the training period; below 0.5 means "lower value, more likely". */
  aloneAuc: Record<TargetKey, number>;
}

/** Which inputs carry the model, measured on the training period only. */
export function featureEffects(train: GapperDay[], config: ModelConfig): FeatureEffect[] {
  const full = validate(train, config);
  return config.dims.map((dim) => {
    const without = validate(train, { ...config, dims: config.dims.filter((d) => d.key !== dim.key) });
    const aucDrop = {} as Record<TargetKey, number>;
    const aloneAuc = {} as Record<TargetKey, number>;
    const values = train.map((d) => DIMS[dim.key].tf(featuresOf(d)!));
    for (const t of TARGETS) {
      aucDrop[t.key] = full.auc[t.key] - without.auc[t.key];
      const rows = train.map((d, i) => ({ v: values[i], y: t.hit(d) })).filter((r) => r.v !== null);
      aloneAuc[t.key] = aucScore(
        rows.map((r) => r.v as number),
        rows.map((r) => r.y)
      );
    }
    return { key: dim.key, label: DIMS[dim.key].label, aucDrop, aloneAuc };
  });
}

export interface GapperBacktestFile {
  version: 1;
  builtAt: string;
  historyBuiltAt: string;
  cutoff: string; // first test session
  train: { n: number; sessions: number; firstDate: string | null; lastDate: string | null };
  /** The model chosen on the training period, used for the test and for the live table. */
  config: ModelConfig;
  /** Every candidate tried, scored by walk-forward validation inside the training period. */
  selection: ValidationResult[];
  features: FeatureEffect[];
  /** The test period, scored once with the chosen model. */
  test: Scorecard;
  /** The same test rows scored with the inputs a 15-minute-delayed feed showed at the bell. */
  testDelayed: Scorecard;
  /**
   * When one session supplies DOMINANT_SHARE or more of the test rows: that session, and the
   * test scored again without it, so the page can show whether the result leans on one day.
   */
  dominant: { session: BusiestSession; without: Scorecard } | null;
}

/** The first test session when the latest `testSessions` sessions are held out. */
export function testCutoff(days: GapperDay[], testSessions: number): string {
  const dates = [...new Set(days.map((d) => d.date))].sort();
  if (dates.length <= testSessions + 20) throw new Error(`not enough sessions (${dates.length}) to hold out ${testSessions}`);
  return dates[dates.length - testSessions];
}

/** Scores every candidate on the training period (rows before `cutoff`) and picks the best. */
export function selectModel(
  days: GapperDay[],
  cutoff: string,
  log: (message: string) => void = () => {}
): { config: ModelConfig; selection: ValidationResult[] } {
  const train = days.filter((d) => d.date < cutoff);
  const selection = candidateConfigs().map((config) => {
    const result = validate(train, config);
    log(
      `validation  ${config.name.padEnd(40)} k=${String(config.k).padEnd(3)} shrink=${config.shrink} skill ${(result.meanSkill * 100).toFixed(2)}%  ` +
        TARGETS.map((t) => `${t.key} AUC ${result.auc[t.key].toFixed(3)}`).join("  ")
    );
    return result;
  });
  const best = selection.reduce((a, b) => (b.meanSkill > a.meanSkill ? b : a));
  log(`chosen on the training period: ${best.config.name}, k=${best.config.k}, shrink=${best.config.shrink}`);
  return { config: best.config, selection };
}

/**
 * The whole procedure: pick the model on the training period, measure what each feature adds
 * there, then score the test period once. `testSessions` = how many of the latest sessions are
 * held out.
 */
export function runBacktest(
  days: GapperDay[],
  testSessions: number,
  log: (message: string) => void = () => {}
): Omit<GapperBacktestFile, "version" | "builtAt" | "historyBuiltAt"> {
  const cutoff = testCutoff(days, testSessions);
  const train = days.filter((d) => d.date < cutoff);
  const trainDates = [...new Set(train.map((d) => d.date))].sort();
  const { config, selection } = selectModel(days, cutoff, log);
  const busiest = busiestSession(days.filter((d) => d.date >= cutoff));
  return {
    cutoff,
    train: { n: train.length, sessions: trainDates.length, firstDate: trainDates[0] ?? null, lastDate: trainDates[trainDates.length - 1] ?? null },
    config,
    selection,
    features: featureEffects(train, config),
    test: backtest(days, cutoff, config),
    testDelayed: backtest(days, cutoff, config, true),
    dominant: busiest && busiest.share >= DOMINANT_SHARE ? { session: busiest, without: backtest(days, cutoff, config, false, busiest.date) } : null,
  };
}

export type Grade = "useful" | "weak" | "none";

/** Plain-language verdict for one probability, from one scorecard's row. */
export function verdict(t: TargetScore): { grade: Grade; text: string } {
  const lowEnd = t.aucLow ?? t.auc;
  if (t.auc >= 0.65 && lowEnd > 0.55) return { grade: "useful", text: "Ranks gappers usefully" };
  if (t.auc >= 0.55 && lowEnd > 0.5) return { grade: "weak", text: "Weak: a small edge over the base rate" };
  return { grade: "none", text: "No skill: no better than quoting the base rate" };
}

const GRADE_ORDER: Grade[] = ["none", "weak", "useful"];

/**
 * How far to trust one probability: the WORSE of its verdict on the whole test period and its
 * verdict with the dominant session left out (when there is one), so a single unusual day can
 * neither make a number look good nor rescue it.
 */
export function gradeOf(backtest: GapperBacktestFile, key: TargetKey): Grade | null {
  const cards = [backtest.test, ...(backtest.dominant ? [backtest.dominant.without] : [])];
  let worst: Grade | null = null;
  for (const card of cards) {
    const score = card.targets.find((t) => t.key === key);
    if (!score) continue;
    const grade = verdict(score).grade;
    if (worst === null || GRADE_ORDER.indexOf(grade) < GRADE_ORDER.indexOf(worst)) worst = grade;
  }
  return worst;
}
