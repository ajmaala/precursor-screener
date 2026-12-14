import type { Bar } from "@/types/market";
import { getDailyBarsMany } from "@/lib/data/bars";
import { scanMarket } from "@/lib/data/tradingview";
import { getUniverse } from "@/lib/data/tickers";
import { readCache, writeCache } from "@/lib/data/cache";

/**
 * Spike follow-through study: after a big up day, does the stock keep running or flop?
 *
 * For every daily bar with a close-over-close gain >= SPIKE_MIN across a few hundred volatile
 * US stocks (2016 onward), record what the spike day looked like (features) and what happened
 * next (outcomes, all measured from the spike day's CLOSE, i.e. buying the close):
 *   next-day open gap, next-day high (best exit), next-day low, next-day close, 3-day close.
 * The ticker page then finds the historical spikes most similar to a current one (k-nearest
 * neighbours on standardized features) and shows how those played out.
 *
 * Caveats (shown in the UI too): survivorship bias (universe = stocks listed today), daily bars
 * only (no intraday path), and historical frequencies are not predictions.
 */

export const SPIKE_MIN = 0.2;
const STUDY_SIZE = 600;
const CACHE_KEY = "followthrough_events_v1";
const MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface SpikeFeatures {
  gain: number; // spike day close / prev close - 1
  gapShare: number; // share of the move made at the open: (open-prev)/(close-prev), clamped 0..1.5
  clv: number; // close location in the day's range: 0 = closed at low, 1 = closed at high
  relVol: number; // spike-day volume / 20-day average before it
  price: number; // spike-day close
  prior5: number; // return over the 5 sessions before the spike (already running?)
  runDay: number; // 1 = first +10% day in a row, 2 = second, ...
  fromHigh52: number; // spike close vs prior 52-week high (>0 = new high)
}

export interface SpikeOutcome {
  nextGap: number; // next open / spike close - 1
  nextHigh: number; // next high / spike close - 1 (best possible exit next day)
  nextLow: number; // next low / spike close - 1
  nextClose: number; // next close / spike close - 1
  close3: number | null; // close 3 sessions later / spike close - 1
  high3: number | null; // max high over next 3 sessions / spike close - 1
}

export interface SpikeEvent {
  symbol: string;
  sector: string;
  date: string;
  features: SpikeFeatures;
  outcome: SpikeOutcome;
}

export interface StudyData {
  builtAt: string;
  symbols: number;
  events: SpikeEvent[];
}

// ---------------------------------------------------------------------------------------------
// Feature extraction

function avg(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

/** Features of the spike at bars[i] (needs ~20 bars of history before it). */
export function spikeFeatures(bars: Bar[], i: number): SpikeFeatures | null {
  if (i < 21) return null;
  const b = bars[i];
  const prev = bars[i - 1].close;
  if (prev <= 0 || b.close <= 0) return null;
  const gain = b.close / prev - 1;
  const move = b.close - prev;
  const range = b.high - b.low;
  const vol20 = avg(bars.slice(i - 20, i).map((x) => x.volume));
  const lookback = bars.slice(Math.max(0, i - 252), i);
  const high52 = lookback.length ? Math.max(...lookback.map((x) => x.high)) : b.high;
  let runDay = 1;
  for (let j = i - 1; j > 0 && bars[j].close / bars[j - 1].close - 1 >= 0.1; j--) runDay++;
  return {
    gain,
    gapShare: move > 0 ? Math.min(1.5, Math.max(0, (b.open - prev) / move)) : 0,
    clv: range > 0 ? (b.close - b.low) / range : 1,
    relVol: vol20 > 0 ? b.volume / vol20 : 1,
    price: b.close,
    prior5: bars[i - 6].close > 0 ? prev / bars[i - 6].close - 1 : 0,
    runDay,
    fromHigh52: high52 > 0 ? b.close / high52 - 1 : 0,
  };
}

function spikeOutcome(bars: Bar[], i: number): SpikeOutcome | null {
  const c = bars[i].close;
  const n = bars[i + 1];
  if (!n || c <= 0) return null;
  const next3 = bars.slice(i + 1, i + 4);
  return {
    nextGap: n.open / c - 1,
    nextHigh: n.high / c - 1,
    nextLow: n.low / c - 1,
    nextClose: n.close / c - 1,
    close3: next3.length === 3 ? next3[2].close / c - 1 : null,
    high3: next3.length === 3 ? Math.max(...next3.map((x) => x.high)) / c - 1 : null,
  };
}

/** Sanity filter: drop bad prints / split artifacts that would poison the stats. */
function plausible(f: SpikeFeatures, o: SpikeOutcome): boolean {
  return f.gain < 20 && f.price >= 0.1 && Math.abs(o.nextClose) < 5 && o.nextHigh >= o.nextLow;
}

export function extractEvents(symbol: string, sector: string, bars: Bar[]): SpikeEvent[] {
  const out: SpikeEvent[] = [];
  for (let i = 21; i < bars.length - 1; i++) {
    if (bars[i - 1].close <= 0 || bars[i].close / bars[i - 1].close - 1 < SPIKE_MIN) continue;
    const features = spikeFeatures(bars, i);
    const outcome = spikeOutcome(bars, i);
    if (features && outcome && plausible(features, outcome)) {
      out.push({ symbol, sector, date: bars[i].date, features, outcome });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Build (cached)

async function studyUniverse(): Promise<{ symbol: string; sector: string }[]> {
  const merged = new Map<string, string>();
  try {
    const rows = await scanMarket({
      filters: [
        { left: "close", operation: "egreater", right: 0.5 },
        { left: "average_volume_30d_calc", operation: "egreater", right: 300_000 },
      ],
      sortBy: "Volatility.M",
      sortOrder: "desc",
      limit: STUDY_SIZE,
    });
    for (const r of rows) merged.set(r.symbol, r.sector);
  } catch (err) {
    console.error("[followthrough] TradingView scan failed:", err);
  }
  for (const t of await getUniverse()) if (!merged.has(t.symbol)) merged.set(t.symbol, t.sector);
  return [...merged].map(([symbol, sector]) => ({ symbol, sector }));
}

let building: Promise<StudyData> | null = null;
let memo: StudyData | null = null;

async function build(): Promise<StudyData> {
  const universe = await studyUniverse();
  const bars = await getDailyBarsMany(universe.map((u) => u.symbol));
  const events = universe.flatMap((u) => {
    const b = bars.get(u.symbol);
    return b ? extractEvents(u.symbol, u.sector, b) : [];
  });
  const data: StudyData = { builtAt: new Date().toISOString(), symbols: bars.size, events };
  await writeCache(CACHE_KEY, data);
  return data;
}

/**
 * Study data: memory, then disk, else build. A stale copy is served immediately while a
 * rebuild runs in the background. Returns null only when nothing has ever been built and
 * `wait` is false (the first build fetches bars for ~600 symbols and takes a minute or two).
 */
export async function getFollowThroughStudy(wait = false): Promise<StudyData | null> {
  if (!memo) memo = await readCache<StudyData>(CACHE_KEY);
  const stale = !memo || Date.now() - new Date(memo.builtAt).getTime() > MAX_AGE_MS;
  if (stale && !building) {
    building = build()
      .then((d) => (memo = d))
      .catch((err) => {
        console.error("[followthrough] build failed:", err);
        throw err;
      })
      .finally(() => {
        building = null;
      });
    building.catch(() => {});
  }
  if (memo) return memo;
  return wait && building ? building : null;
}

// ---------------------------------------------------------------------------------------------
// Stats

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface OutcomeStats {
  n: number;
  pNextGreen: number; // share closing above the spike close next day
  pGapUp: number; // share opening above the spike close
  pHigherHigh: number; // share whose next-day high beat the spike close by 5%+
  medNextClose: number;
  medNextHigh: number;
  p75NextHigh: number;
  medNextLow: number;
  medClose3: number;
  pDown20By3: number; // share 20%+ below the spike close 3 sessions later
}

export function outcomeStats(events: SpikeEvent[]): OutcomeStats {
  const o = events.map((e) => e.outcome);
  const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
  const nc = sorted(o.map((x) => x.nextClose));
  const nh = sorted(o.map((x) => x.nextHigh));
  const nl = sorted(o.map((x) => x.nextLow));
  const c3 = sorted(o.filter((x) => x.close3 !== null).map((x) => x.close3!));
  const share = (pred: (x: SpikeOutcome) => boolean) => (o.length ? o.filter(pred).length / o.length : NaN);
  return {
    n: o.length,
    pNextGreen: share((x) => x.nextClose > 0),
    pGapUp: share((x) => x.nextGap > 0),
    pHigherHigh: share((x) => x.nextHigh >= 0.05),
    medNextClose: quantile(nc, 0.5),
    medNextHigh: quantile(nh, 0.5),
    p75NextHigh: quantile(nh, 0.75),
    medNextLow: quantile(nl, 0.5),
    medClose3: quantile(c3, 0.5),
    pDown20By3: c3.length ? c3.filter((x) => x <= -0.2).length / c3.length : NaN,
  };
}

// k-nearest neighbours on standardized, transformed features.
const DIMS: { key: keyof SpikeFeatures; tf: (v: number) => number; weight: number }[] = [
  { key: "gain", tf: (v) => Math.log1p(v), weight: 1.5 },
  { key: "clv", tf: (v) => v, weight: 1.5 },
  { key: "gapShare", tf: (v) => v, weight: 1 },
  { key: "relVol", tf: (v) => Math.log(Math.max(0.1, v)), weight: 1 },
  { key: "price", tf: (v) => Math.log(Math.max(0.05, v)), weight: 1 },
  { key: "prior5", tf: (v) => Math.log1p(Math.max(-0.9, v)), weight: 1 },
  { key: "runDay", tf: (v) => Math.min(v, 4), weight: 1 },
  { key: "fromHigh52", tf: (v) => Math.max(-1, Math.min(1, v)), weight: 0.5 },
];

export function similarEvents(target: SpikeFeatures, events: SpikeEvent[], k = 60, excludeKey?: string): SpikeEvent[] {
  const pool = excludeKey ? events.filter((e) => `${e.symbol}:${e.date}` !== excludeKey) : events;
  if (pool.length === 0) return [];
  const stats = DIMS.map((d) => {
    const xs = pool.map((e) => d.tf(e.features[d.key]));
    const mean = avg(xs);
    const sd = Math.sqrt(avg(xs.map((x) => (x - mean) ** 2))) || 1;
    return { mean, sd };
  });
  const t = DIMS.map((d, j) => (d.tf(target[d.key]) - stats[j].mean) / stats[j].sd);
  return pool
    .map((e) => {
      let dist = 0;
      DIMS.forEach((d, j) => {
        const z = (d.tf(e.features[d.key]) - stats[j].mean) / stats[j].sd;
        dist += d.weight * (z - t[j]) ** 2;
      });
      return { e, dist };
    })
    .sort((a, b) => a.dist - b.dist)
    .slice(0, k)
    .map((x) => x.e);
}

/** Which single features matter most: next-day green rate split by bucket. */
export interface BucketRow {
  label: string;
  stats: OutcomeStats;
}

export function bucketTable(events: SpikeEvent[], by: "clv" | "gain" | "runDay" | "price" | "gapShare" | "relVol"): BucketRow[] {
  const defs: Record<typeof by, { label: string; test: (f: SpikeFeatures) => boolean }[]> = {
    clv: [
      { label: "Closed in bottom third of range (faded)", test: (f) => f.clv < 1 / 3 },
      { label: "Closed mid-range", test: (f) => f.clv >= 1 / 3 && f.clv < 0.8 },
      { label: "Closed near the high (top 20%)", test: (f) => f.clv >= 0.8 },
    ],
    gain: [
      { label: "+20% to +40%", test: (f) => f.gain < 0.4 },
      { label: "+40% to +100%", test: (f) => f.gain >= 0.4 && f.gain < 1 },
      { label: "+100% or more", test: (f) => f.gain >= 1 },
    ],
    runDay: [
      { label: "Day 1 (fresh move)", test: (f) => f.runDay === 1 },
      { label: "Day 2 of a run", test: (f) => f.runDay === 2 },
      { label: "Day 3+ of a run", test: (f) => f.runDay >= 3 },
    ],
    price: [
      { label: "Under $1", test: (f) => f.price < 1 },
      { label: "$1 to $5", test: (f) => f.price >= 1 && f.price < 5 },
      { label: "$5 and up", test: (f) => f.price >= 5 },
    ],
    gapShare: [
      { label: "Mostly intraday move (gap < 30% of it)", test: (f) => f.gapShare < 0.3 },
      { label: "Mixed", test: (f) => f.gapShare >= 0.3 && f.gapShare < 0.8 },
      { label: "Mostly gap (80%+ at the open)", test: (f) => f.gapShare >= 0.8 },
    ],
    relVol: [
      { label: "Volume < 5x normal", test: (f) => f.relVol < 5 },
      { label: "5x to 20x", test: (f) => f.relVol >= 5 && f.relVol < 20 },
      { label: "20x+ normal volume", test: (f) => f.relVol >= 20 },
    ],
  };
  return defs[by].map((d) => ({ label: d.label, stats: outcomeStats(events.filter((e) => d.test(e.features))) }));
}

export const isHealth = (sector: string) => /health|biotech|pharma/i.test(sector);

// ---------------------------------------------------------------------------------------------
// Forecast + honest walk-forward backtest

/** Precomputed standardized vectors so many queries are fast. */
export function makeKnn(train: SpikeEvent[]) {
  const stats = DIMS.map((d) => {
    const xs = train.map((e) => d.tf(e.features[d.key]));
    const mean = avg(xs);
    const sd = Math.sqrt(avg(xs.map((x) => (x - mean) ** 2))) || 1;
    return { mean, sd };
  });
  const vec = (f: SpikeFeatures) => DIMS.map((d, j) => (d.tf(f[d.key]) - stats[j].mean) / stats[j].sd);
  const vectors = train.map((e) => vec(e.features));
  return (target: SpikeFeatures, k = 60): SpikeEvent[] => {
    const t = vec(target);
    const dists = vectors.map((v, idx) => {
      let dist = 0;
      for (let j = 0; j < v.length; j++) dist += DIMS[j].weight * (v[j] - t[j]) ** 2;
      return { idx, dist };
    });
    dists.sort((a, b) => a.dist - b.dist);
    return dists.slice(0, k).map((x) => train[x.idx]);
  };
}

export interface Forecast {
  similar: OutcomeStats;
  base: OutcomeStats;
  /** Smoothed probabilities (neighbours shrunk toward the base rate; small k is noisy). */
  pNextGreen: number;
  pPop10: number; // next-day high >= +10% above spike close
  pFlop20: number; // 3-day close <= -20%
  examples: SpikeEvent[];
}

const SHRINK = 20; // pseudo-observations of the base rate added to the neighbour counts

function shrunk(hits: number, n: number, baseRate: number): number {
  return (hits + SHRINK * baseRate) / (n + SHRINK);
}

const isPop10 = (e: SpikeEvent) => e.outcome.nextHigh >= 0.1;
const isFlop20 = (e: SpikeEvent) => e.outcome.close3 !== null && e.outcome.close3 <= -0.2;
const isGreen = (e: SpikeEvent) => e.outcome.nextClose > 0;

function rate(events: SpikeEvent[], pred: (e: SpikeEvent) => boolean): number {
  return events.length ? events.filter(pred).length / events.length : 0;
}

export function forecast(target: SpikeFeatures, events: SpikeEvent[], k = 60, exclude?: string): Forecast {
  const pool = exclude ? events.filter((e) => `${e.symbol}:${e.date}` !== exclude) : events;
  const nn = makeKnn(pool)(target, k);
  const base = { green: rate(pool, isGreen), pop: rate(pool, isPop10), flop: rate(pool, isFlop20) };
  return {
    similar: outcomeStats(nn),
    base: outcomeStats(pool),
    pNextGreen: shrunk(nn.filter(isGreen).length, nn.length, base.green),
    pPop10: shrunk(nn.filter(isPop10).length, nn.length, base.pop),
    pFlop20: shrunk(nn.filter(isFlop20).length, nn.length, base.flop),
    examples: [...nn].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8),
  };
}

export interface BacktestTarget {
  name: string;
  baseRate: number; // in the test period
  brierModel: number;
  brierBase: number; // always predicting the training base rate
  skill: number; // 1 - brierModel / brierBase (>0 = better than base rate)
  auc: number; // 0.5 = coin flip
  calibration: { bucket: string; n: number; predicted: number; actual: number }[];
  topVsBottom: { topActual: number; bottomActual: number }; // actual rate, top/bottom quintile of predictions
}

export interface Backtest {
  cutoff: string;
  trainN: number;
  testN: number;
  targets: BacktestTarget[];
  /** Avg next-day close return for the top / bottom quintile by predicted P(green). */
  returnSpread: { top: number; bottom: number; all: number };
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

/** Train strictly before `cutoff`, test on spikes on/after it (no look-ahead). */
export function backtest(events: SpikeEvent[], cutoff: string, k = 60): Backtest {
  const train = events.filter((e) => e.date < cutoff);
  const test = events.filter((e) => e.date >= cutoff && e.outcome.close3 !== null);
  const knn = makeKnn(train);
  const baseTrain = { green: rate(train, isGreen), pop: rate(train, isPop10), flop: rate(train, isFlop20) };

  const preds = test.map((e) => {
    const nn = knn(e.features, k);
    return {
      e,
      green: shrunk(nn.filter(isGreen).length, nn.length, baseTrain.green),
      pop: shrunk(nn.filter(isPop10).length, nn.length, baseTrain.pop),
      flop: shrunk(nn.filter(isFlop20).length, nn.length, baseTrain.flop),
    };
  });

  const evalTarget = (
    name: string,
    get: (p: (typeof preds)[number]) => number,
    label: (e: SpikeEvent) => boolean,
    trainBase: number
  ): BacktestTarget => {
    const p = preds.map(get);
    const y = preds.map((x) => label(x.e));
    const brier = (q: number[]) => avg(q.map((v, i) => (v - (y[i] ? 1 : 0)) ** 2));
    const brierModel = brier(p);
    const brierBase = brier(p.map(() => trainBase));
    const edges = [0, 0.2, 0.3, 0.4, 0.5, 0.6, 1.01];
    const calibration = edges
      .slice(0, -1)
      .map((lo, b) => {
        const hi = edges[b + 1];
        const idx = p.map((v, i) => (v >= lo && v < hi ? i : -1)).filter((i) => i >= 0);
        return {
          bucket: `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`,
          n: idx.length,
          predicted: avg(idx.map((i) => p[i])),
          actual: avg(idx.map((i) => (y[i] ? 1 : 0))),
        };
      })
      .filter((c) => c.n > 0);
    const order = p.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const q = Math.max(1, Math.floor(order.length / 5));
    const bottom = order.slice(0, q).map((o) => o.i);
    const top = order.slice(-q).map((o) => o.i);
    return {
      name,
      baseRate: avg(y.map((v) => (v ? 1 : 0))),
      brierModel,
      brierBase,
      skill: 1 - brierModel / brierBase,
      auc: aucScore(p, y),
      calibration,
      topVsBottom: {
        topActual: avg(top.map((i) => (y[i] ? 1 : 0))),
        bottomActual: avg(bottom.map((i) => (y[i] ? 1 : 0))),
      },
    };
  };

  const byGreen = [...preds].sort((a, b) => a.green - b.green);
  const q = Math.max(1, Math.floor(byGreen.length / 5));
  return {
    cutoff,
    trainN: train.length,
    testN: test.length,
    targets: [
      evalTarget("Next day closes green", (x) => x.green, isGreen, baseTrain.green),
      evalTarget("Next day trades +10% above spike close", (x) => x.pop, isPop10, baseTrain.pop),
      evalTarget("Down 20%+ after 3 days", (x) => x.flop, isFlop20, baseTrain.flop),
    ],
    returnSpread: {
      top: avg(byGreen.slice(-q).map((x) => x.e.outcome.nextClose)),
      bottom: avg(byGreen.slice(0, q).map((x) => x.e.outcome.nextClose)),
      all: avg(preds.map((x) => x.e.outcome.nextClose)),
    },
  };
}
