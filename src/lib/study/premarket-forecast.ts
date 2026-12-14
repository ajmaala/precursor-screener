/**
 * k-nearest-neighbour intraday forecast for a pre-market gapper, built on the study's
 * historical gapper-days. Pure functions (no I/O): pass the history in. It summarizes what
 * similar past gappers did. That is a description of a historical sample, not a guarantee;
 * the walk-forward backtest below measures how well it held out of sample.
 */
import { PATH_MARKS, TIME_BUCKETS, type GapperRow } from "./premarket-types";
import { OPENING_MARKS, type OpeningMark, type OpeningRead } from "./premarket-opening";

/** Pre-open inputs. All percentages are fractions (0.25 = +25%). */
export interface GapFeatures {
  pmLastPct: number; // last pre-market price vs prior close
  pmHighPct: number; // pre-market high vs prior close
  pmVolume: number; // shares traded in the pre-market (so far)
  avgDailyVolume: number | null; // recent average daily volume (history uses 20 sessions)
  prevClose: number; // prior regular-session close, $
  sector: string | null; // TradingView sector
  tags: string[]; // catalyst tags (tagHeadline categories); [] = untagged / no news
  hasNews?: boolean; // an overnight headline names the company (optional; ignored if unknown)
}

export interface MarkBand {
  label: string; // "09:35" … "16:00"
  minutes: number; // minutes after midnight ET
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  hodP50: number; // median running high-of-day vs open by this mark
}

export interface RestOfDay {
  mark: OpeningMark; // entry at 09:30 + mark minutes
  pRestHigh20: number; // P(high after entry >= +20% from entry)
  pRestHigh50: number;
  pCloseAboveEntry: number;
  restHigh: { p25: number; p50: number; p75: number };
  restLow: { p25: number; p50: number; p75: number };
  restClose: { p10: number; p25: number; p50: number; p75: number; p90: number };
}

export interface IntradayForecast {
  k: number; // neighbours used
  nHistory: number; // gapper-days available
  neighborWeight: number; // share of the weight on the neighbours (rest = whole sample)
  usedOpening: OpeningMark | null; // opening features included (minutes after 09:30)
  marks: MarkBand[]; // % from the 09:30 open at each mark (last = close)
  hodFromOpen: { p25: number; p50: number; p75: number };
  lowFromOpen: { p25: number; p50: number; p75: number };
  pHodAtLeast: { threshold: number; p: number }[]; // HOD from open >= threshold
  timeOfHod: { label: string; share: number }[];
  pCloseAboveOpen: number;
  pHodFirst15: number; // regular-session HOD within 15 min and above the PM high
  rest: RestOfDay | null; // after an entry at the opening mark (when one is given)
  neighbors: { date: string; symbol: string; distance: number }[]; // closest 10
}

export const DEFAULT_K = 50;
/** Shrinkage prior: neighbour weight = k / (k + SHRINK_K). */
export const SHRINK_K = 25;
const CATEGORY_PENALTY = 0.5;
export const HOD_THRESHOLDS = [0.1, 0.2, 0.3, 0.5, 1];

// ---------- features ----------

export function featuresFromRow(r: GapperRow): GapFeatures {
  return {
    pmLastPct: r.pmLastPct,
    pmHighPct: r.pmHighPct,
    pmVolume: r.pmVolume,
    avgDailyVolume: r.avgDailyVolume20,
    prevClose: r.prevClose,
    sector: r.sector,
    tags: r.tags,
    hasNews: r.hasNews,
  };
}

const lg = (x: number) => Math.log(Math.max(x, 1e-9));

/** Pre-open vector: gap, PM high, PM volume, PM volume / avg volume, price, PM close location. */
function preVector(f: GapFeatures): (number | null)[] {
  const pmHigh = Math.max(f.pmHighPct, f.pmLastPct);
  return [
    Math.log1p(f.pmLastPct),
    Math.log1p(pmHigh),
    lg(f.pmVolume),
    f.avgDailyVolume ? lg(f.pmVolume / f.avgDailyVolume) : null,
    lg(f.prevClose),
    (1 + f.pmLastPct) / (1 + pmHigh),
  ];
}

/**
 * Opening vector. Uses only ratios that are consistent between SIP history and live IEX bars
 * (window volume per minute vs pre-market volume per minute, both from the same feed), not
 * volume vs the SIP daily average.
 */
function openingVector(o: OpeningRead | null): (number | null)[] {
  if (!o) return [null, null, null, null, null, null, null, null];
  return [
    Math.log1p(o.retPct),
    Math.log1p(o.orHighPct),
    o.orCloseLocation,
    o.aboveVwap ? 1 : 0,
    o.brokePmHigh ? 1 : 0,
    o.volRateVsPm !== null ? lg(o.volRateVsPm) : null,
    o.maxPullbackPct,
    o.lastNewHighMin / o.mark,
  ];
}

interface Scaler {
  center: number[];
  scale: number[];
}

function quantileSorted(v: number[], q: number): number {
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/** Robust standardization: median and IQR/1.349 per feature (std for binary features). */
function fitScaler(vectors: (number | null)[][]): Scaler {
  const dims = vectors[0]?.length ?? 0;
  const center: number[] = [];
  const scale: number[] = [];
  for (let d = 0; d < dims; d++) {
    const col = vectors
      .map((v) => v[d])
      .filter((x): x is number => x !== null && Number.isFinite(x))
      .sort((a, b) => a - b);
    if (col.length === 0) {
      center.push(0);
      scale.push(1);
      continue;
    }
    const iqr = quantileSorted(col, 0.75) - quantileSorted(col, 0.25);
    const mean = col.reduce((s, x) => s + x, 0) / col.length;
    const sd = Math.sqrt(col.reduce((s, x) => s + (x - mean) ** 2, 0) / col.length);
    center.push(quantileSorted(col, 0.5));
    scale.push(iqr > 1e-9 ? iqr / 1.349 : sd > 1e-9 ? sd : 1);
  }
  return { center, scale };
}

function zDist(a: (number | null)[], b: (number | null)[], s: Scaler, offset: number): number {
  let sum = 0;
  for (let d = 0; d < a.length; d++) {
    // Missing values sit at the sample median (z = 0).
    const za = a[d] === null ? 0 : ((a[d] as number) - s.center[offset + d]) / s.scale[offset + d];
    const zb = b[d] === null ? 0 : ((b[d] as number) - s.center[offset + d]) / s.scale[offset + d];
    sum += (za - zb) ** 2;
  }
  return sum;
}

function categoryPenalty(fa: GapFeatures, fb: GapFeatures): number {
  let p = 0;
  if ((fa.sector ?? "") !== (fb.sector ?? "")) p += CATEGORY_PENALTY;
  const ta = fa.tags.length ? fa.tags : ["Untagged"];
  const tb = fb.tags.length ? fb.tags : ["Untagged"];
  if (!ta.some((t) => tb.includes(t))) p += CATEGORY_PENALTY;
  if (fa.hasNews !== undefined && fb.hasNews !== undefined && fa.hasNews !== fb.hasNews) p += CATEGORY_PENALTY;
  return p;
}

// ---------- weighted summaries ----------

/** Values with their ascending sort order, computed once per fitted forecaster. */
interface Series {
  values: number[];
  order: number[];
}

function series(values: number[]): Series {
  return { values, order: values.map((_, i) => i).sort((a, b) => values[a] - values[b]) };
}

/** Weighted quantiles (several at once, qs ascending) in one pass over the sorted order. */
function weightedQuantiles(s: Series, weights: number[], qs: number[]): number[] {
  let total = 0;
  for (const i of s.order) total += weights[i];
  const out: number[] = [];
  let acc = 0;
  let qi = 0;
  for (const i of s.order) {
    acc += weights[i];
    while (qi < qs.length && acc >= qs[qi] * total - 1e-12) {
      out.push(s.values[i]);
      qi++;
    }
    if (qi === qs.length) break;
  }
  while (out.length < qs.length) out.push(s.values[s.order[s.order.length - 1]]);
  return out;
}

function weightedShare<T>(rows: T[], weights: number[], pred: (r: T) => boolean): number {
  let num = 0;
  let den = 0;
  rows.forEach((r, i) => {
    den += weights[i];
    if (pred(r)) num += weights[i];
  });
  return den > 0 ? num / den : 0;
}

const isUsable = (r: GapperRow) =>
  Array.isArray(r.pathPct) && r.pathPct.length === PATH_MARKS.length && Array.isArray(r.opening);

export interface ForecastOptions {
  k?: number;
  /** Opening read at 09:35 / 09:45 / 10:00 / 10:15; adds opening features and rest-of-day stats. */
  opening?: OpeningRead | null;
  /** Rest-of-day stats at this mark without using opening features (for the backtest baseline). */
  restMark?: OpeningMark;
  /** Skip the full-day bands (backtest speed-up when only `rest` is needed). */
  restOnly?: boolean;
}

/** A forecaster fitted once on a history (reused across many queries, e.g. in the backtest). */
export function fitForecaster(history: GapperRow[]) {
  const usable = history.filter(isUsable);
  const feats = usable.map(featuresFromRow);
  const pre = feats.map(preVector);
  const preScaler = fitScaler(pre);
  const openScalers = new Map<OpeningMark, Scaler>();
  const openVecs = new Map<OpeningMark, (number | null)[][]>();
  OPENING_MARKS.forEach((mark, mi) => {
    const vecs = usable.map((r) => openingVector(r.opening[mi] ?? null));
    openVecs.set(mark, vecs);
    openScalers.set(mark, fitScaler(vecs));
  });
  const markSeries = PATH_MARKS.map((_, mi) => series(usable.map((r) => r.pathPct[mi])));
  const markHodSeries = PATH_MARKS.map((_, mi) => series(usable.map((r) => r.pathHodPct[mi])));
  const hodSeries = series(usable.map((r) => r.hodFromOpenPct));
  const lowSeries = series(usable.map((r) => r.lowFromOpenPct));
  // Rest-of-day outcomes per opening mark (rows without an opening read are left out).
  const restData = OPENING_MARKS.map((_, mi) => {
    const idx = usable.map((r, i) => (r.opening[mi]?.restHighPct != null ? i : -1)).filter((i) => i >= 0);
    const reads = idx.map((i) => usable[i].opening[mi]!);
    return {
      idx,
      reads,
      hi: series(reads.map((o) => o.restHighPct!)),
      lo: series(reads.map((o) => o.restLowPct!)),
      cl: series(reads.map((o) => o.restClosePct!)),
    };
  });

  return function forecast(features: GapFeatures, options: ForecastOptions = {}): IntradayForecast {
    const k = options.k ?? DEFAULT_K;
    const n = usable.length;
    if (n === 0) throw new Error("No history to forecast from.");
    const opening = options.opening ?? null;
    const v = preVector(features);
    const ov = opening ? openingVector(opening) : null;
    const ranked = pre
      .map((hv, i) => {
        let sq = zDist(v, hv, preScaler, 0);
        if (opening && ov) sq += zDist(ov, openVecs.get(opening.mark)![i], openScalers.get(opening.mark)!, 0);
        return { i, d: Math.sqrt(sq) + categoryPenalty(features, feats[i]) };
      })
      .sort((a, b) => a.d - b.d);
    const kEff = Math.min(k, n);
    const neighborWeight = kEff / (kEff + SHRINK_K);
    // Mixture: neighbours share `neighborWeight`, the whole sample shares the rest.
    const weights = new Array<number>(n).fill((1 - neighborWeight) / n);
    for (const { i } of ranked.slice(0, kEff)) weights[i] += neighborWeight / kEff;
    const wq = (sr: Series, qs: number[]) => weightedQuantiles(sr, weights, qs);

    let rest: RestOfDay | null = null;
    const restMark = opening?.mark ?? options.restMark;
    if (restMark !== undefined) {
      const rd = restData[OPENING_MARKS.indexOf(restMark)];
      if (rd.reads.length > 0) {
        const w = rd.idx.map((i) => weights[i]);
        const [h25, h50, h75] = weightedQuantiles(rd.hi, w, [0.25, 0.5, 0.75]);
        const [l25, l50, l75] = weightedQuantiles(rd.lo, w, [0.25, 0.5, 0.75]);
        const [c10, c25, c50, c75, c90] = weightedQuantiles(rd.cl, w, [0.1, 0.25, 0.5, 0.75, 0.9]);
        rest = {
          mark: restMark,
          pRestHigh20: weightedShare(rd.reads, w, (o) => o.restHighPct! >= 0.2),
          pRestHigh50: weightedShare(rd.reads, w, (o) => o.restHighPct! >= 0.5),
          pCloseAboveEntry: weightedShare(rd.reads, w, (o) => o.restClosePct! > 0),
          restHigh: { p25: h25, p50: h50, p75: h75 },
          restLow: { p25: l25, p50: l50, p75: l75 },
          restClose: { p10: c10, p25: c25, p50: c50, p75: c75, p90: c90 },
        };
      }
    }

    const marks: MarkBand[] = options.restOnly
      ? []
      : PATH_MARKS.map((m, mi) => {
          const [p10, p25, p50, p75, p90] = wq(markSeries[mi], [0.1, 0.25, 0.5, 0.75, 0.9]);
          return { label: m.label, minutes: m.minutes, p10, p25, p50, p75, p90, hodP50: wq(markHodSeries[mi], [0.5])[0] };
        });
    const [hod25, hod50, hod75] = wq(hodSeries, [0.25, 0.5, 0.75]);
    const [low25, low50, low75] = wq(lowSeries, [0.25, 0.5, 0.75]);

    return {
      k: kEff,
      nHistory: n,
      neighborWeight,
      usedOpening: opening?.mark ?? null,
      marks,
      hodFromOpen: { p25: hod25, p50: hod50, p75: hod75 },
      lowFromOpen: { p25: low25, p50: low50, p75: low75 },
      pHodAtLeast: HOD_THRESHOLDS.map((t) => ({
        threshold: t,
        p: weightedShare(usable, weights, (r) => r.hodFromOpenPct >= t),
      })),
      timeOfHod: TIME_BUCKETS.map((b) => ({ label: b.label, share: weightedShare(usable, weights, b.test) })),
      pCloseAboveOpen: weightedShare(usable, weights, (r) => r.closedAboveOpen),
      pHodFirst15: weightedShare(usable, weights, (r) => !r.hodInPremarket && r.minutesToHod < 15),
      rest,
      neighbors: ranked
        .slice(0, 10)
        .map(({ i, d }) => ({ date: usable[i].date, symbol: usable[i].symbol, distance: d })),
    };
  };
}

/**
 * One-off forecast: the k nearest historical gappers (standardized pre-open features, plus
 * opening features when `options.opening` is given), shrunk toward the whole sample.
 * The third argument is either k (default 50) or a ForecastOptions object.
 */
export function forecastIntraday(
  history: GapperRow[],
  features: GapFeatures,
  kOrOptions: number | ForecastOptions = DEFAULT_K
): IntradayForecast {
  const options = typeof kOrOptions === "number" ? { k: kOrOptions } : kOrOptions;
  return fitForecaster(history)(features, options);
}

// ---------- walk-forward backtest ----------

/** Mann–Whitney AUC with tie handling. */
export function auc(scores: number[], labels: boolean[]): number | null {
  const pos = labels.filter(Boolean).length;
  const neg = labels.length - pos;
  if (pos === 0 || neg === 0) return null;
  const idx = scores.map((s, i) => ({ s, y: labels[i] })).sort((a, b) => a.s - b.s);
  let rankSumPos = 0;
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j < idx.length && idx[j].s === idx[i].s) j++;
    const avgRank = (i + 1 + j) / 2;
    for (let t = i; t < j; t++) if (idx[t].y) rankSumPos += avgRank;
    i = j;
  }
  return (rankSumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

const mean = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
const medianOf = (v: number[]) => (v.length ? quantileSorted([...v].sort((a, b) => a - b), 0.5) : null);

export interface CalibrationBin {
  label: string;
  n: number;
  meanPredicted: number | null;
  observed: number | null;
}

export interface ProbabilityScore {
  target: string;
  n: number;
  baseRate: number | null; // observed share in the test rows
  auc: number | null; // 0.5 = no ranking skill
  brier: number | null;
  brierBase: number | null; // always predicting the training base rate
  calibration: CalibrationBin[];
}

const CAL_BINS: [number, number][] = [
  [0, 0.05],
  [0.05, 0.1],
  [0.1, 0.2],
  [0.2, 0.3],
  [0.3, 0.5],
  [0.5, 0.7],
  [0.7, 1.01],
];

function scoreProbabilities(target: string, p: number[], base: number[], y: boolean[]): ProbabilityScore {
  const yy = y.map((v) => (v ? 1 : 0));
  return {
    target,
    n: y.length,
    baseRate: mean(yy),
    auc: auc(p, y),
    brier: mean(p.map((x, i) => (x - yy[i]) ** 2)),
    brierBase: mean(base.map((x, i) => (x - yy[i]) ** 2)),
    calibration: CAL_BINS.map(([lo, hi]) => {
      const idx = p.map((x, i) => (x >= lo && x < hi ? i : -1)).filter((i) => i >= 0);
      return {
        label: `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`,
        n: idx.length,
        meanPredicted: mean(idx.map((i) => p[i])),
        observed: mean(idx.map((i) => yy[i])),
      };
    }),
  };
}

export interface StageComparison {
  mark: OpeningMark;
  label: string; // "09:35" …
  preOnly: ProbabilityScore[]; // rest-of-day targets predicted from pre-open features only
  withOpening: ProbabilityScore[]; // same targets with opening features added
}

export interface BacktestReport {
  k: number;
  trainDaysMin: number;
  firstTestDay: string | null;
  lastTestDay: string | null;
  testDays: number;
  nTest: number;
  preOpen: ProbabilityScore[]; // close > open, HOD >= +20%, HOD >= +50% from the open
  coverage50: number | null; // actual close inside forecast p25–p75 (target 50%)
  coverage80: number | null; // inside p10–p90 (target 80%)
  coverage50Base: number | null; // same, using the whole training sample's bands
  coverage80Base: number | null;
  maeHod: number | null; // median |forecast median HOD vs open − actual|
  maeHodBase: number | null; // using the training sample's overall median HOD
  stages: StageComparison[];
}

/**
 * Expanding-window walk-forward: for every test day, fit on gapper-days strictly before it and
 * forecast that day's gappers. The first `trainDaysMin` days (default: half the sample, at
 * least 20) are training only. Yields to the event loop between test days, since it runs inside
 * the dev server.
 */
export async function buildBacktestReport(
  rows: GapperRow[],
  k = DEFAULT_K,
  trainDaysMin?: number
): Promise<BacktestReport> {
  const usable = rows.filter(isUsable);
  const days = [...new Set(usable.map((r) => r.date))].sort();
  const minDays = trainDaysMin ?? Math.max(20, Math.floor(days.length / 2));
  const testDays = days.slice(minDays);
  const closeIdx = PATH_MARKS.length - 1;

  const pre = { up: [] as number[], h20: [] as number[], h50: [] as number[] };
  const preBase = { up: [] as number[], h20: [] as number[], h50: [] as number[] };
  const preY = { up: [] as boolean[], h20: [] as boolean[], h50: [] as boolean[] };
  const in50: boolean[] = [];
  const in80: boolean[] = [];
  const in50b: boolean[] = [];
  const in80b: boolean[] = [];
  const errHod: number[] = [];
  const errHodBase: number[] = [];
  type StageAcc = { p: number[][]; q: number[][]; base: number[][]; y: boolean[][] };
  const stageAcc: StageAcc[] = OPENING_MARKS.map(() => ({
    p: [[], [], []],
    q: [[], [], []],
    base: [[], [], []],
    y: [[], [], []],
  }));

  for (const day of testDays) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const train = usable.filter((r) => r.date < day);
    const test = usable.filter((r) => r.date === day);
    if (train.length < 30 || test.length === 0) continue;
    const forecast = fitForecaster(train);
    const closes = train.map((r) => r.pathPct[closeIdx]).sort((a, b) => a - b);
    const b10 = quantileSorted(closes, 0.1);
    const b25 = quantileSorted(closes, 0.25);
    const b75 = quantileSorted(closes, 0.75);
    const b90 = quantileSorted(closes, 0.9);
    const hodBase = medianOf(train.map((r) => r.hodFromOpenPct))!;
    const rate = (pred: (r: GapperRow) => boolean) => train.filter(pred).length / train.length;
    const baseUp = rate((r) => r.closedAboveOpen);
    const base20 = rate((r) => r.hodFromOpenPct >= 0.2);
    const base50 = rate((r) => r.hodFromOpenPct >= 0.5);
    const stageBase = OPENING_MARKS.map((_, mi) => {
      const reads = train.map((r) => r.opening[mi]).filter((o): o is OpeningRead => !!o && o.restHighPct !== null);
      const sh = (pred: (o: OpeningRead) => boolean) => (reads.length ? reads.filter(pred).length / reads.length : 0);
      return [sh((o) => o.restClosePct! > 0), sh((o) => o.restHighPct! >= 0.2), sh((o) => o.restHighPct! >= 0.5)];
    });

    for (const r of test) {
      const feats = featuresFromRow(r);
      const f = forecast(feats, { k });
      const c = f.marks[closeIdx];
      const actual = r.pathPct[closeIdx];
      const h20 = f.pHodAtLeast.find((x) => x.threshold === 0.2)!.p;
      const h50 = f.pHodAtLeast.find((x) => x.threshold === 0.5)!.p;
      pre.up.push(f.pCloseAboveOpen);
      pre.h20.push(h20);
      pre.h50.push(h50);
      preBase.up.push(baseUp);
      preBase.h20.push(base20);
      preBase.h50.push(base50);
      preY.up.push(r.closedAboveOpen);
      preY.h20.push(r.hodFromOpenPct >= 0.2);
      preY.h50.push(r.hodFromOpenPct >= 0.5);
      in50.push(actual >= c.p25 && actual <= c.p75);
      in80.push(actual >= c.p10 && actual <= c.p90);
      in50b.push(actual >= b25 && actual <= b75);
      in80b.push(actual >= b10 && actual <= b90);
      errHod.push(Math.abs(f.hodFromOpen.p50 - r.hodFromOpenPct));
      errHodBase.push(Math.abs(hodBase - r.hodFromOpenPct));

      OPENING_MARKS.forEach((mark, mi) => {
        const o = r.opening[mi];
        if (!o || o.restHighPct === null || o.restClosePct === null) return;
        const a = forecast(feats, { k, restMark: mark, restOnly: true }).rest;
        const b = forecast(feats, { k, opening: o, restOnly: true }).rest;
        if (!a || !b) return;
        const acc = stageAcc[mi];
        const ys = [o.restClosePct > 0, o.restHighPct >= 0.2, o.restHighPct >= 0.5];
        const pa = [a.pCloseAboveEntry, a.pRestHigh20, a.pRestHigh50];
        const pb = [b.pCloseAboveEntry, b.pRestHigh20, b.pRestHigh50];
        for (let t = 0; t < 3; t++) {
          acc.p[t].push(pa[t]);
          acc.q[t].push(pb[t]);
          acc.base[t].push(stageBase[mi][t]);
          acc.y[t].push(ys[t]);
        }
      });
    }
  }

  const share = (v: boolean[]) => (v.length ? v.filter(Boolean).length / v.length : null);
  const targetNames = ["Close > entry", "High after entry ≥ +20%", "High after entry ≥ +50%"];
  return {
    k,
    trainDaysMin: minDays,
    firstTestDay: testDays[0] ?? null,
    lastTestDay: testDays[testDays.length - 1] ?? null,
    testDays: testDays.length,
    nTest: preY.up.length,
    preOpen: [
      scoreProbabilities("Close > open", pre.up, preBase.up, preY.up),
      scoreProbabilities("HOD ≥ +20% from open", pre.h20, preBase.h20, preY.h20),
      scoreProbabilities("HOD ≥ +50% from open", pre.h50, preBase.h50, preY.h50),
    ],
    coverage50: share(in50),
    coverage80: share(in80),
    coverage50Base: share(in50b),
    coverage80Base: share(in80b),
    maeHod: medianOf(errHod),
    maeHodBase: medianOf(errHodBase),
    stages: OPENING_MARKS.map((mark, mi) => ({
      mark,
      label: `${String(Math.floor((570 + mark) / 60)).padStart(2, "0")}:${String((570 + mark) % 60).padStart(2, "0")}`,
      preOnly: targetNames.map((t, ti) =>
        scoreProbabilities(t, stageAcc[mi].p[ti], stageAcc[mi].base[ti], stageAcc[mi].y[ti])
      ),
      withOpening: targetNames.map((t, ti) =>
        scoreProbabilities(t, stageAcc[mi].q[ti], stageAcc[mi].base[ti], stageAcc[mi].y[ti])
      ),
    })),
  };
}
