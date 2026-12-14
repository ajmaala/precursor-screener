import { promises as fs } from "fs";
import path from "path";
import {
  CLOSE_M,
  OPEN_M,
  loadCandidateDays,
  minuteLabel,
  pathFromOpen,
  splitSessions,
  type MinuteBar,
  type PathPoint,
  type SessionSummary,
} from "./market-minutes";

/**
 * "Shape of the day" study. Tests one claim against the shared minute dataset
 * (src/lib/study/market-minutes.ts):
 *
 *   "The most volatile stocks with the highest returns usually go up a little bit till 9:50,
 *    then down, then it peaks at 11:50."
 *
 * `buildShapeOfDay()` reads every candidate-day once and returns one result object, which
 * `scripts/shape-of-day.mjs` writes to data/shape-of-day.json. The page only ever reads that
 * JSON (`readShapeOfDay`); it never touches the minute files.
 *
 * Read the numbers as historical frequencies in this sample, not as predictions:
 *   - "Winner" groups are picked by OUTCOME (how far the stock ran), so their average path
 *     describes what winners looked like; it cannot be bought.
 *   - The trading rules use only `gap10` rows (knowable at 09:30) with a pre-market volume
 *     floor, and are scored on a time split (earliest 60% of sessions to choose, latest 40%
 *     to check).
 *   - Only stocks listed today are in the dataset, which flatters every result somewhat.
 */

const RESULT_PATH = path.join(process.cwd(), "data", "shape-of-day.json");

export const HEALTH_SECTORS = ["Health Technology", "Health Services"];

/** Minutes since midnight ET. */
const T_0940 = 580;
const T_0945 = 585;
const T_0950 = 590;
const T_1000 = 600;
const T_1150 = 710;
const T_1555 = 955;

export const SHAPE_PARAMS = {
  pathStepMinutes: 5,
  hodBucketMinutes: 10,
  /** A first swing high is the running high at the moment price first falls this far below it. */
  swingThreshold: 0.05,
  swingSensitivity: [0.03, 0.05, 0.08],
  /** An "early push" must lift the first swing high at least this far above the open. */
  pushMinPct: 0.02,
  /** "Spikes at the open": the day's high is printed before this minute (09:45). */
  spikeEndMinute: T_0945,
  /** "Early": the first swing high is printed before this minute (10:00). */
  earlyEndMinute: T_1000,
  /** The user's version: first high 09:40–10:00, day's high 11:30–12:10 (end minutes exclusive). */
  claim: { firstHighStart: T_0940, firstHighEnd: T_1000, hodStart: 690, hodEnd: 730 },
  /** A looser reading: any first high before 10:00, day's high 11:00–12:30. */
  claimLoose: { firstHighStart: OPEN_M, firstHighEnd: T_1000, hodStart: 660, hodEnd: 750 },
  minPmVolume: 50_000,
  costRoundTrip: 0.01,
  inSampleShare: 0.6,
  /** A session whose 13:00–16:00 volume is under this share of its 09:30–13:00 volume is a half day. */
  halfDayVolumeRatio: 0.1,
} as const;

// ---------------------------------------------------------------------------------------------
// Result types (the JSON file)

export type UniverseKey = "all" | "health";
export type GroupId = "hod50" | "hod30" | "gapTop10" | "gapAll";
export const GROUP_IDS: GroupId[] = ["hod50", "hod30", "gapTop10", "gapAll"];
export const WINNER_IDS: GroupId[] = ["hod50", "hod30", "gapTop10"];

type Num = number | null;

export interface Quartiles {
  median: Num;
  p25: Num;
  p75: Num;
}

export interface CountShare {
  count: number;
  share: Num;
}

export interface GroupInfo {
  id: GroupId;
  label: string;
  short: string;
  definition: string;
  /** True when membership depends on how the day turned out. */
  byOutcome: boolean;
  n: number;
  symbols: number;
  sessions: number;
  /** Smallest high-of-day vs open in the group (the cut-off for "top 10% of gappers"). */
  minHodPct: Num;
  medianGapPct: Num;
  hodPct: Quartiles; // high of day vs the 09:30 open
  medianLodPct: Num; // low of day vs the open
  medianClosePct: Num;
  meanClosePct: Num;
  closedAboveOpenShare: Num;
  hodMinute: Quartiles;
}

export interface Band {
  mean: number[];
  median: number[];
  p25: number[];
  p75: number[];
}

export interface GroupPath {
  n: number;
  /** Last price vs the open at each grid minute. */
  price: Band;
  /** High of the session so far vs the open at each grid minute. */
  runningHigh: Band;
}

export interface PathResult {
  /** Grid minutes since midnight ET: 570 (09:30, always 0%), 575, …, 960. */
  minutes: number[];
  groups: Record<GroupId, GroupPath>;
}

export interface HodWindow {
  label: string;
  start: number; // inclusive
  end: number; // exclusive
  /** Share this window would hold if highs were spread evenly over the 390 minutes. */
  evenShare: number;
  /** Share for a price with no drift at all (arcsine law): highs pile up at the open and close. */
  randomWalkShare: number;
  groups: Record<GroupId, CountShare>;
}

export interface HodClaimContext {
  n: number;
  window: CountShare; // 11:30–12:10
  /** 95% Wilson interval for the window share, treating stock-days as independent. */
  windowInterval: [number, number];
  before: CountShare; // the 40 minutes before (10:50–11:30)
  after: CountShare; // the 40 minutes after (12:10–12:50)
  /** Rank of 11:30–12:10 among every 40-minute window on the 10-minute grid (1 = most highs). */
  rank: number;
  windowsRanked: number;
  busiestStart: number;
  busiestShare: Num;
}

export interface HodTiming {
  bucketMinutes: number;
  bucketStarts: number[];
  groups: Record<GroupId, { n: number; counts: number[]; shares: number[]; cumulative: number[] }>;
  windows: HodWindow[];
  claimWindow: HodWindow;
  claimContext: Record<GroupId, HodClaimContext>;
}

export type ShapeId = "open-spike-fade" | "push-dip-higher" | "dip-first-higher" | "straight-up" | "early-peak-fade";

export interface ShapeRow {
  id: ShapeId;
  label: string;
  rule: string;
  count: number;
  share: Num;
  hodMinute: Quartiles;
  medianHodPct: Num;
  medianClosePct: Num;
  closedAboveOpenShare: Num;
}

export interface PullbackStats {
  n: number;
  depthFromHighPct: Quartiles; // pullback low vs the first high (negative)
  lowVsOpenPct: Quartiles;
  belowOpenShare: Num; // pullback low under the 09:30 open
  lowMinute: Quartiles;
  medianMinutesHighToLow: Num;
}

export interface StructureStats {
  threshold: number;
  n: number;
  /** Rows where price fell `threshold` below its running high at some point (nearly all). */
  withSwing: CountShare;
  firstHighMinute: Quartiles;
  firstHighPct: Quartiles; // first swing high vs the open
  firstHighBins: { label: string; start: number; end: number; count: number; share: Num }[];
  /** First swing high printed 09:40–10:00. */
  firstHighInClaimWindow: CountShare;
  firstHighBefore0940: CountShare;
  /** First swing high before 10:00 and at least `pushMinPct` above the open, then the pullback. */
  earlyPushAndDip: CountShare;
  /** Price later traded above the first swing high (share of all rows in the group). */
  exceeded: CountShare;
  /** The dip between the first high and the moment it was beaten (rows that beat it). */
  pullbackThenHigher: PullbackStats;
  /** Rows that never beat the first high: the low of the rest of the day. */
  neverBeaten: PullbackStats;
  shapes: ShapeRow[];
  claim: {
    strict: CountShare; // first high 09:40–10:00 AND day's high 11:30–12:10
    loose: CountShare; // first high before 10:00 AND day's high 11:00–12:30
    hodInWindow: CountShare; // day's high 11:30–12:10, any first high
    /** Strict share you would see if the two timings were unrelated (product of the two shares). */
    strictIfUnrelated: Num;
    /** The stock-days that fit the strict version, most recent first (at most 25). */
    examples: ClaimExample[];
  };
}

export interface ClaimExample {
  date: string;
  symbol: string;
  firstHighMinute: number;
  firstHighPct: number; // vs the open
  pullbackLowPct: number; // low of the dip vs the open
  hodMinute: number;
  hodPct: number;
  closePct: number;
}

export interface StructureResult {
  threshold: number;
  /** Keyed by threshold as a string ("0.03", "0.05", "0.08"). */
  byThreshold: Record<string, Record<GroupId, StructureStats>>;
}

export interface TradeStats {
  trades: number;
  days: number;
  winRate: Num;
  mean: Num;
  median: Num;
  p5: Num;
  worst: Num;
  best: Num;
  /** Mean of each session's average trade (every session weighs the same). */
  dayMean: Num;
  /** dayMean divided by its standard error across sessions. */
  dayT: Num;
  /** Share of sessions whose average trade was positive. */
  dayWinRate: Num;
}

export interface RuleSplit {
  all: TradeStats;
  inSample: TradeStats;
  outOfSample: TradeStats;
}

export interface RuleResult {
  id: string;
  label: string;
  entry: string;
  exit: string;
  isBaseline: boolean;
  /** Share of trades closed by the stop (rules with a stop only). */
  stopRate: Num;
  gross: RuleSplit;
  /** Every trade's return minus the round-trip cost. */
  net: RuleSplit;
}

export interface SplitInfo {
  first: string;
  last: string;
  sessions: number;
  rows: number;
}

export interface RulesResult {
  sampleDefinition: string;
  rows: number;
  sessions: number;
  symbols: number;
  split: { inSample: SplitInfo; outOfSample: SplitInfo };
  cost: number;
  results: RuleResult[];
  baselineId: string;
  /** Rule with the best in-sample mean return per trade (null if none had enough trades). */
  pickedId: string | null;
  pickCriterion: string;
  minTradesToPick: number;
  /** The session contributing the most rows, to show how concentrated the sample is. */
  largestSession: { date: string; rows: number; share: Num } | null;
}

export type VerdictTone = "good" | "mixed" | "bad";

export interface VerdictItem {
  id: "early" | "peak" | "trade";
  title: string;
  status: string; // "Supported", "Partly supported", "Not supported", …
  tone: VerdictTone;
  text: string;
  numbers: { label: string; value: string; n: number }[];
}

export interface UniverseResult {
  key: UniverseKey;
  label: string;
  rows: number;
  gapRows: number;
  sessions: number;
  symbols: number;
  groups: Record<GroupId, GroupInfo>;
  paths: PathResult;
  hod: HodTiming;
  structure: StructureResult;
  rules: RulesResult;
  verdict: VerdictItem[];
}

export interface ShapeOfDayFile {
  builtAt: string;
  dataset: {
    firstDate: string;
    lastDate: string;
    sessions: number; // sessions analysed
    sessionsMissing: number; // minute files not pulled when this was built
    excludedSessions: { date: string; reason: string; rows: number }[];
    rowsLoaded: number;
    rowsUsed: number;
    dropped: { noBars: number; thin: number; suspect: number };
  };
  params: typeof SHAPE_PARAMS;
  universes: Record<UniverseKey, UniverseResult>;
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// Small statistics helpers

const round = (x: number, digits = 5) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

function sortedCopy(xs: number[]): number[] {
  return [...xs].sort((a, b) => a - b);
}

/** Linear-interpolated quantile of an ascending array. */
function quantileSorted(sorted: number[], p: number): Num {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function mean(xs: number[]): Num {
  return xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null;
}

const r5 = (x: Num): Num => (x === null ? null : round(x));

function quartiles(xs: number[]): Quartiles {
  const s = sortedCopy(xs);
  return { median: r5(quantileSorted(s, 0.5)), p25: r5(quantileSorted(s, 0.25)), p75: r5(quantileSorted(s, 0.75)) };
}

function median(xs: number[]): Num {
  return r5(quantileSorted(sortedCopy(xs), 0.5));
}

function countShare(count: number, n: number): CountShare {
  return { count, share: n > 0 ? round(count / n) : null };
}

/** 95% Wilson score interval for a share of `k` in `n`. */
function wilsonInterval(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = k / n;
  const centre = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  return [round((centre - half) / scale), round((centre + half) / scale)];
}

function forGroups<T>(fn: (id: GroupId) => T): Record<GroupId, T> {
  return { hod50: fn("hod50"), hod30: fn("hod30"), gapTop10: fn("gapTop10"), gapAll: fn("gapAll") };
}

// ---------------------------------------------------------------------------------------------
// Rows

interface Row {
  date: string;
  symbol: string;
  sector: string;
  isGap: boolean;
  s: SessionSummary;
  rth: MinuteBar[];
  path: PathPoint[];
  swings: Map<number, Swing>;
}

export interface Swing {
  /** Minute of the bar that printed the first swing high; null if price never fell that far. */
  firstHighMinute: number | null;
  firstHighPct: number | null; // vs the open
  pullbackLowMinute: number | null;
  /** Lowest price after the first high and before it was beaten (or to the close), vs that high. */
  pullbackFromHighPct: number | null;
  pullbackLowPct: number | null; // that low vs the open
  exceeded: boolean; // price later traded above the first high
  /** Positions in the regular-session bars (-1 when there is no swing). Not written to the JSON. */
  highBar: number;
  highPoint: number; // which of the bar's four ordered prices was the high
  confirmBar: number; // bar in which the pullback reached the threshold
}

/**
 * The four prices of a bar in an assumed time order. The order of the high and the low inside
 * a 1-minute bar is not recorded, so the usual convention is used: a bar that closed at or
 * above its open went open → low → high → close, otherwise open → high → low → close.
 */
function barPoints(b: MinuteBar): [number, number, number, number] {
  return b.c >= b.o ? [b.o, b.l, b.h, b.c] : [b.o, b.h, b.l, b.c];
}

/**
 * First swing high: the running session high at the moment price first trades `threshold`
 * below it. Then the pullback: the lowest price from there until the first high is beaten (or
 * the close, if it never is).
 */
export function firstSwing(rth: MinuteBar[], open: number, threshold: number): Swing {
  let high = -Infinity;
  let highBar = -1;
  let highPoint = -1;
  let confirmBar = -1;
  find: for (let i = 0; i < rth.length; i++) {
    const pts = barPoints(rth[i]);
    for (let k = 0; k < 4; k++) {
      if (pts[k] > high) {
        high = pts[k];
        highBar = i;
        highPoint = k;
      } else if (pts[k] <= high * (1 - threshold)) {
        confirmBar = i;
        break find;
      }
    }
  }
  if (confirmBar < 0) {
    return {
      firstHighMinute: null,
      firstHighPct: null,
      pullbackLowMinute: null,
      pullbackFromHighPct: null,
      pullbackLowPct: null,
      exceeded: false,
      highBar: -1,
      highPoint: -1,
      confirmBar: -1,
    };
  }
  let low = Infinity;
  let lowBar = highBar;
  let exceeded = false;
  scan: for (let i = highBar; i < rth.length; i++) {
    const pts = barPoints(rth[i]);
    for (let k = i === highBar ? highPoint + 1 : 0; k < 4; k++) {
      if (pts[k] > high) {
        exceeded = true;
        break scan;
      }
      if (pts[k] < low) {
        low = pts[k];
        lowBar = i;
      }
    }
  }
  return {
    firstHighMinute: rth[highBar].m,
    firstHighPct: high / open - 1,
    pullbackLowMinute: rth[lowBar].m,
    pullbackFromHighPct: low / high - 1,
    pullbackLowPct: low / open - 1,
    exceeded,
    highBar,
    highPoint,
    confirmBar,
  };
}

function swingOf(row: Row, threshold: number): Swing {
  let s = row.swings.get(threshold);
  if (!s) {
    s = firstSwing(row.rth, row.s.open, threshold);
    row.swings.set(threshold, s);
  }
  return s;
}

const SHAPE_LABELS: Record<ShapeId, { label: string; rule: string }> = {
  "open-spike-fade": {
    label: "Spikes at the open, then fades",
    rule: "The day's high is printed in the first 15 minutes (before 09:45) and never beaten.",
  },
  "push-dip-higher": {
    label: "Early push, dip, later higher high",
    rule: "First swing high before 10:00 and at least +2% above the open, a pullback, then a higher high.",
  },
  "dip-first-higher": {
    label: "Dips from the open first, then runs",
    rule: "Sells off from within 2% of the open before 10:00 (no real push), then trades above that level.",
  },
  "straight-up": {
    label: "Straight up, no early dip",
    rule: "No pullback of the threshold size from any high made before 10:00.",
  },
  "early-peak-fade": {
    label: "Single peak 09:45–10:00, then fades",
    rule: "The day's high is printed between 09:45 and 10:00 with no pullback before it, and never beaten.",
  },
};
const SHAPE_ORDER: ShapeId[] = ["push-dip-higher", "open-spike-fade", "early-peak-fade", "dip-first-higher", "straight-up"];

/** Every row gets exactly one shape; the tests run in this order. */
function shapeOf(swing: Swing, hodMinute: number): ShapeId {
  if (hodMinute < SHAPE_PARAMS.spikeEndMinute) return "open-spike-fade";
  if (swing.firstHighMinute === null || swing.firstHighMinute >= SHAPE_PARAMS.earlyEndMinute) return "straight-up";
  if (!swing.exceeded) return "early-peak-fade";
  return (swing.firstHighPct ?? 0) >= SHAPE_PARAMS.pushMinPct ? "push-dip-higher" : "dip-first-higher";
}

// ---------------------------------------------------------------------------------------------
// Group descriptions and paths

function groupRows(rows: Row[]): Record<GroupId, Row[]> {
  const gap = rows.filter((r) => r.isGap);
  const top = [...gap].sort((a, b) => b.s.hodFromOpenPct - a.s.hodFromOpenPct).slice(0, Math.round(gap.length * 0.1));
  return {
    hod50: rows.filter((r) => r.s.hodFromOpenPct >= 0.5),
    hod30: rows.filter((r) => r.s.hodFromOpenPct >= 0.3),
    gapTop10: top,
    gapAll: gap,
  };
}

const GROUP_TEXT: Record<GroupId, { label: string; short: string; definition: string; byOutcome: boolean }> = {
  hod50: {
    label: "Winners: high of day at least +50% above the open",
    short: "Ran +50%",
    definition: "Any stock-day in the dataset whose regular-session high was at least +50% above the 09:30 open.",
    byOutcome: true,
  },
  hod30: {
    label: "Winners: high of day at least +30% above the open",
    short: "Ran +30%",
    definition: "Any stock-day in the dataset whose regular-session high was at least +30% above the 09:30 open.",
    byOutcome: true,
  },
  gapTop10: {
    label: "Winners: best 10% of gappers",
    short: "Top 10% of gappers",
    definition: "The 10% of 10%+ gappers with the largest high of day measured from the open.",
    byOutcome: true,
  },
  gapAll: {
    label: "All 10%+ gappers",
    short: "All gappers",
    definition: "Every stock-day that opened at least +10% above the prior close. Knowable at 09:30.",
    byOutcome: false,
  },
};

function describeGroup(id: GroupId, rows: Row[]): GroupInfo {
  const hod = rows.map((r) => r.s.hodFromOpenPct);
  const close = rows.map((r) => r.s.closeFromOpenPct);
  return {
    id,
    ...GROUP_TEXT[id],
    n: rows.length,
    symbols: new Set(rows.map((r) => r.symbol)).size,
    sessions: new Set(rows.map((r) => r.date)).size,
    minHodPct: rows.length ? round(Math.min(...hod)) : null,
    medianGapPct: median(rows.map((r) => r.s.gapPct)),
    hodPct: quartiles(hod),
    medianLodPct: median(rows.map((r) => r.s.lodFromOpenPct)),
    medianClosePct: median(close),
    meanClosePct: r5(mean(close)),
    closedAboveOpenShare: rows.length ? round(close.filter((x) => x > 0).length / rows.length) : null,
    hodMinute: quartiles(rows.map((r) => r.s.hodMinute)),
  };
}

function bandOf(columns: number[][]): Band {
  const band: Band = { mean: [], median: [], p25: [], p75: [] };
  for (const col of columns) {
    const s = sortedCopy(col);
    band.mean.push(round(mean(col) ?? 0));
    band.median.push(round(quantileSorted(s, 0.5) ?? 0));
    band.p25.push(round(quantileSorted(s, 0.25) ?? 0));
    band.p75.push(round(quantileSorted(s, 0.75) ?? 0));
  }
  return band;
}

function pathMinutes(): number[] {
  const out = [OPEN_M];
  for (let m = OPEN_M + SHAPE_PARAMS.pathStepMinutes; m <= CLOSE_M; m += SHAPE_PARAMS.pathStepMinutes) out.push(m);
  return out;
}

function groupPath(rows: Row[], points: number): GroupPath {
  // Column 0 is the 09:30 open itself (0% by definition); the rest come from pathFromOpen.
  const price: number[][] = Array.from({ length: points }, () => []);
  const high: number[][] = Array.from({ length: points }, () => []);
  for (const r of rows) {
    price[0].push(0);
    high[0].push(0);
    for (let j = 0; j < r.path.length && j + 1 < points; j++) {
      price[j + 1].push(r.path[j].pct);
      high[j + 1].push(r.path[j].highPct);
    }
  }
  return { n: rows.length, price: bandOf(price), runningHigh: bandOf(high) };
}

// ---------------------------------------------------------------------------------------------
// When the high of day happens

const SESSION_MINUTES = CLOSE_M - OPEN_M;

function arcsineShare(start: number, end: number): number {
  const f = (m: number) => Math.asin(Math.sqrt((m - OPEN_M) / SESSION_MINUTES));
  return (2 / Math.PI) * (f(end) - f(start));
}

const HOD_WINDOWS: [number, number][] = [
  [570, 580],
  [580, 600],
  [600, 660],
  [660, 750],
  [750, 840],
  [840, 960],
];

function hodWindow(start: number, end: number, groups: Record<GroupId, Row[]>): HodWindow {
  return {
    label: `${minuteLabel(start)}–${minuteLabel(end)}`,
    start,
    end,
    evenShare: round((end - start) / SESSION_MINUTES),
    randomWalkShare: round(arcsineShare(start, end)),
    groups: forGroups((id) =>
      countShare(groups[id].filter((r) => r.s.hodMinute >= start && r.s.hodMinute < end).length, groups[id].length)
    ),
  };
}

function hodTiming(groups: Record<GroupId, Row[]>): HodTiming {
  const step = SHAPE_PARAMS.hodBucketMinutes;
  const bucketStarts: number[] = [];
  for (let m = OPEN_M; m < CLOSE_M; m += step) bucketStarts.push(m);
  const counted = forGroups((id) => {
    const counts = bucketStarts.map(() => 0);
    for (const r of groups[id]) {
      const i = Math.min(counts.length - 1, Math.max(0, Math.floor((r.s.hodMinute - OPEN_M) / step)));
      counts[i]++;
    }
    const n = groups[id].length;
    const shares = counts.map((c) => (n ? round(c / n) : 0));
    let run = 0;
    const cumulative = counts.map((c) => {
      run += c;
      return n ? round(run / n) : 0;
    });
    return { n, counts, shares, cumulative };
  });

  const { hodStart, hodEnd } = SHAPE_PARAMS.claim;
  const span = (hodEnd - hodStart) / step; // buckets in the claim window
  const claimContext = forGroups((id): HodClaimContext => {
    const { counts, n } = counted[id];
    const sumFrom = (startMinute: number) => {
      const i0 = (startMinute - OPEN_M) / step;
      let total = 0;
      for (let i = i0; i < i0 + span; i++) total += counts[i] ?? 0;
      return total;
    };
    const rolling = bucketStarts.slice(0, bucketStarts.length - span + 1).map((start) => ({ start, count: sumFrom(start) }));
    const inWindow = sumFrom(hodStart);
    const busiest = rolling.reduce((best, w) => (w.count > best.count ? w : best), rolling[0]);
    return {
      n,
      window: countShare(inWindow, n),
      windowInterval: wilsonInterval(inWindow, n),
      before: countShare(sumFrom(hodStart - (hodEnd - hodStart)), n),
      after: countShare(sumFrom(hodEnd), n),
      rank: rolling.filter((w) => w.count > inWindow).length + 1,
      windowsRanked: rolling.length,
      busiestStart: busiest.start,
      busiestShare: n ? round(busiest.count / n) : null,
    };
  });

  return {
    bucketMinutes: step,
    bucketStarts,
    groups: counted,
    windows: HOD_WINDOWS.map(([a, b]) => hodWindow(a, b, groups)),
    claimWindow: hodWindow(hodStart, hodEnd, groups),
    claimContext,
  };
}

// ---------------------------------------------------------------------------------------------
// Push and pullback structure

const FIRST_HIGH_BINS: [number, number][] = [
  [570, 575],
  [575, 580],
  [580, 590],
  [590, 600],
  [600, 630],
  [630, 690],
  [690, 960],
];

function pullbackStats(rows: { swing: Swing }[]): PullbackStats {
  const depth = rows.map((x) => x.swing.pullbackFromHighPct ?? 0);
  const lowVsOpen = rows.map((x) => x.swing.pullbackLowPct ?? 0);
  return {
    n: rows.length,
    depthFromHighPct: quartiles(depth),
    lowVsOpenPct: quartiles(lowVsOpen),
    belowOpenShare: rows.length ? round(lowVsOpen.filter((x) => x < 0).length / rows.length) : null,
    lowMinute: quartiles(rows.map((x) => x.swing.pullbackLowMinute ?? 0)),
    medianMinutesHighToLow: median(rows.map((x) => (x.swing.pullbackLowMinute ?? 0) - (x.swing.firstHighMinute ?? 0))),
  };
}

function structureStats(rows: Row[], threshold: number): StructureStats {
  const n = rows.length;
  const all = rows.map((row) => ({ row, swing: swingOf(row, threshold) }));
  const swung = all.filter((x) => x.swing.firstHighMinute !== null);
  const firstMinute = (x: { swing: Swing }) => x.swing.firstHighMinute ?? -1;
  const within = (m: number, a: number, b: number) => m >= a && m < b;
  const { claim, claimLoose, earlyEndMinute, pushMinPct } = SHAPE_PARAMS;

  const shapes = SHAPE_ORDER.map((id): ShapeRow => {
    const members = all.filter((x) => shapeOf(x.swing, x.row.s.hodMinute) === id).map((x) => x.row);
    const close = members.map((r) => r.s.closeFromOpenPct);
    return {
      id,
      label: SHAPE_LABELS[id].label,
      rule: SHAPE_LABELS[id].rule,
      count: members.length,
      share: n ? round(members.length / n) : null,
      hodMinute: quartiles(members.map((r) => r.s.hodMinute)),
      medianHodPct: median(members.map((r) => r.s.hodFromOpenPct)),
      medianClosePct: median(close),
      closedAboveOpenShare: members.length ? round(close.filter((x) => x > 0).length / members.length) : null,
    };
  });

  const firstInClaim = swung.filter((x) => within(firstMinute(x), claim.firstHighStart, claim.firstHighEnd));
  const hodInClaim = all.filter((x) => within(x.row.s.hodMinute, claim.hodStart, claim.hodEnd));
  const strict = firstInClaim.filter((x) => within(x.row.s.hodMinute, claim.hodStart, claim.hodEnd));
  const loose = swung.filter(
    (x) =>
      within(firstMinute(x), claimLoose.firstHighStart, claimLoose.firstHighEnd) &&
      within(x.row.s.hodMinute, claimLoose.hodStart, claimLoose.hodEnd) &&
      x.swing.exceeded
  );

  return {
    threshold,
    n,
    withSwing: countShare(swung.length, n),
    firstHighMinute: quartiles(swung.map(firstMinute)),
    firstHighPct: quartiles(swung.map((x) => x.swing.firstHighPct ?? 0)),
    firstHighBins: FIRST_HIGH_BINS.map(([start, end]) => {
      const count = swung.filter((x) => within(firstMinute(x), start, end)).length;
      return { label: `${minuteLabel(start)}–${minuteLabel(end)}`, start, end, count, share: n ? round(count / n) : null };
    }),
    firstHighInClaimWindow: countShare(firstInClaim.length, n),
    firstHighBefore0940: countShare(swung.filter((x) => firstMinute(x) < claim.firstHighStart).length, n),
    earlyPushAndDip: countShare(
      swung.filter((x) => firstMinute(x) < earlyEndMinute && (x.swing.firstHighPct ?? 0) >= pushMinPct).length,
      n
    ),
    exceeded: countShare(swung.filter((x) => x.swing.exceeded).length, n),
    pullbackThenHigher: pullbackStats(swung.filter((x) => x.swing.exceeded)),
    neverBeaten: pullbackStats(swung.filter((x) => !x.swing.exceeded)),
    shapes,
    claim: {
      strict: countShare(strict.length, n),
      loose: countShare(loose.length, n),
      hodInWindow: countShare(hodInClaim.length, n),
      strictIfUnrelated: n ? round((firstInClaim.length / n) * (hodInClaim.length / n)) : null,
      examples: [...strict]
        .sort((a, b) => b.row.date.localeCompare(a.row.date) || a.row.symbol.localeCompare(b.row.symbol))
        .slice(0, 25)
        .map((x) => ({
          date: x.row.date,
          symbol: x.row.symbol,
          firstHighMinute: firstMinute(x),
          firstHighPct: round(x.swing.firstHighPct ?? 0),
          pullbackLowPct: round(x.swing.pullbackLowPct ?? 0),
          hodMinute: x.row.s.hodMinute,
          hodPct: round(x.row.s.hodFromOpenPct),
          closePct: round(x.row.s.closeFromOpenPct),
        })),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Trading rules (gap10 rows with pre-market volume, 1-minute fills)

type EntryKind = "open" | "at1000" | "at1000-above-open" | "at1000-above-open-vwap" | "orb20" | "first-high-break";

interface RuleDef {
  id: string;
  label: string;
  entryKind: EntryKind;
  exitMinute: number;
  entry: string;
  exit: string;
}

const ENTRY_TEXT: Record<EntryKind, string> = {
  open: "Buy the 09:30 open.",
  at1000: "Buy at 10:00, no condition.",
  "at1000-above-open": "Buy at 10:00 only if the last price before 10:00 is above the 09:30 open.",
  "at1000-above-open-vwap":
    "Buy at 10:00 only if the last price before 10:00 is above the open and above the session's volume-weighted average price so far.",
  orb20:
    "Buy the first break above the 09:30–09:50 high, between 09:50 and 11:50. Stop at the 09:30–09:50 low.",
  "first-high-break":
    "After an early push (first swing high before 10:00, at least +2% above the open) and a 5% pullback, buy the first trade back above that high, before 11:50. Stop at the low of the pullback.",
};
const ENTRY_LABEL: Record<EntryKind, string> = {
  open: "Buy 09:30 open",
  at1000: "Buy 10:00",
  "at1000-above-open": "Buy 10:00 if above the open",
  "at1000-above-open-vwap": "Buy 10:00 if above the open and VWAP",
  orb20: "Buy break of first-20-min high (stop at its low)",
  "first-high-break": "Buy break of the first high after a push and dip (stop at the dip low)",
};

const BASELINE_ID = "open-1555";

function ruleDefs(): RuleDef[] {
  const defs: RuleDef[] = [];
  const add = (entryKind: EntryKind, exitMinute: number) => {
    const exitLabel = minuteLabel(exitMinute);
    defs.push({
      id: `${entryKind}-${exitLabel.replace(":", "")}`,
      label: `${ENTRY_LABEL[entryKind]}, sell ${exitLabel}`,
      entryKind,
      exitMinute,
      entry: ENTRY_TEXT[entryKind],
      exit: `Sell at ${exitLabel} ET.`,
    });
  };
  add("open", T_1555); // the plain baseline
  add("open", T_0950);
  add("open", T_1150);
  for (const kind of ["at1000", "at1000-above-open", "at1000-above-open-vwap", "orb20", "first-high-break"] as const) {
    add(kind, T_1150);
    add(kind, T_1555);
  }
  return defs;
}

function firstBarFrom(rth: MinuteBar[], minute: number): number {
  for (let i = 0; i < rth.length; i++) if (rth[i].m >= minute) return i;
  return -1;
}

/**
 * Price for an order sent at `minute`: the open of the first 1-minute bar at or after it (so a
 * halted stock fills where it reopens). With no later bar, the last regular-session close.
 */
function priceAt(rth: MinuteBar[], minute: number): number {
  const i = firstBarFrom(rth, minute);
  return i >= 0 ? rth[i].o : rth[rth.length - 1].c;
}

interface Outcome {
  ret: number;
  stopped: boolean;
}

/**
 * A buy-stop at `level` triggered in bar `i`, a stop-loss at `stop`, and a time exit. A bar that
 * opens above the level fills at its open. A bar that trades through the stop fills at the stop,
 * or at its open if it opens below. When the entry bar also touches the stop, the order of the
 * two inside the bar is unknown, so the stop is assumed to have filled (the worse outcome).
 */
function breakoutTrade(rth: MinuteBar[], i: number, level: number, stop: number, exitMinute: number): Outcome {
  const entry = Math.max(level, rth[i].o);
  if (rth[i].l <= stop) return { ret: stop / entry - 1, stopped: true };
  for (let j = i + 1; j < rth.length; j++) {
    const b = rth[j];
    if (b.m >= exitMinute) return { ret: b.o / entry - 1, stopped: false };
    if (b.l <= stop) return { ret: Math.min(stop, b.o) / entry - 1, stopped: true };
  }
  return { ret: rth[rth.length - 1].c / entry - 1, stopped: false };
}

/** One trade for one stock-day, or null when the rule does not trade it. */
function simulate(row: Row, def: RuleDef): Outcome | null {
  const rth = row.rth;
  const open = row.s.open;
  if (def.entryKind === "open") {
    if (rth[0].m >= def.exitMinute) return null;
    return { ret: priceAt(rth, def.exitMinute) / open - 1, stopped: false };
  }

  if (def.entryKind === "orb20") {
    const rangeEnd = firstBarFrom(rth, T_0950);
    if (rangeEnd <= 0) return null;
    let rangeHigh = -Infinity;
    let rangeLow = Infinity;
    for (let i = 0; i < rangeEnd; i++) {
      rangeHigh = Math.max(rangeHigh, rth[i].h);
      rangeLow = Math.min(rangeLow, rth[i].l);
    }
    // Entries stop at 11:50 for both exits, so "held to 15:55" is the same set of trades.
    for (let i = rangeEnd; i < rth.length && rth[i].m < T_1150; i++) {
      if (rth[i].h > rangeHigh) return breakoutTrade(rth, i, rangeHigh, rangeLow, def.exitMinute);
    }
    return null;
  }

  if (def.entryKind === "first-high-break") {
    const swing = swingOf(row, SHAPE_PARAMS.swingThreshold);
    if (swing.firstHighMinute === null || swing.firstHighMinute >= SHAPE_PARAMS.earlyEndMinute) return null;
    if ((swing.firstHighPct ?? 0) < SHAPE_PARAMS.pushMinPct) return null;
    const level = open * (1 + (swing.firstHighPct ?? 0));
    // The stop is the lowest price seen since the first high, up to the bar before the entry.
    let stop = Infinity;
    const highBarPoints = barPoints(rth[swing.highBar]);
    for (let k = swing.highPoint + 1; k < 4; k++) stop = Math.min(stop, highBarPoints[k]);
    for (let i = swing.highBar + 1; i < rth.length && rth[i].m < T_1150; i++) {
      // Only bars after the pullback is complete can trigger the buy.
      if (i > swing.confirmBar && rth[i].h > level) return breakoutTrade(rth, i, level, stop, def.exitMinute);
      stop = Math.min(stop, rth[i].l);
    }
    return null;
  }

  // 10:00 entries: decide on bars before 10:00, fill at the first bar at or after 10:00.
  const at = firstBarFrom(rth, T_1000);
  if (at <= 0 || rth[at].m >= T_1150) return null;
  const last = rth[at - 1].c;
  if (def.entryKind !== "at1000" && !(last > open)) return null;
  if (def.entryKind === "at1000-above-open-vwap") {
    let pv = 0;
    let vol = 0;
    for (let i = 0; i < at; i++) {
      pv += ((rth[i].h + rth[i].l + rth[i].c) / 3) * rth[i].v;
      vol += rth[i].v;
    }
    if (!(vol > 0) || !(last > pv / vol)) return null;
  }
  const entry = rth[at].o;
  return { ret: priceAt(rth, def.exitMinute) / entry - 1, stopped: false };
}

interface Trade {
  date: string;
  ret: number;
}

function tradeStats(trades: Trade[], cost: number): TradeStats {
  const rets = trades.map((t) => t.ret - cost);
  const sorted = sortedCopy(rets);
  const byDay = new Map<string, number[]>();
  for (const t of trades) {
    const list = byDay.get(t.date);
    if (list) list.push(t.ret - cost);
    else byDay.set(t.date, [t.ret - cost]);
  }
  const dayMeans = [...byDay.values()].map((xs) => xs.reduce((a, x) => a + x, 0) / xs.length);
  const dm = mean(dayMeans);
  let dayT: Num = null;
  if (dm !== null && dayMeans.length > 2) {
    const variance = dayMeans.reduce((a, x) => a + (x - dm) ** 2, 0) / (dayMeans.length - 1);
    const se = Math.sqrt(variance / dayMeans.length);
    dayT = se > 0 ? round(dm / se, 2) : null;
  }
  return {
    trades: rets.length,
    days: dayMeans.length,
    winRate: rets.length ? round(rets.filter((x) => x > 0).length / rets.length) : null,
    mean: r5(mean(rets)),
    median: r5(quantileSorted(sorted, 0.5)),
    p5: r5(quantileSorted(sorted, 0.05)),
    worst: sorted.length ? round(sorted[0]) : null,
    best: sorted.length ? round(sorted[sorted.length - 1]) : null,
    dayMean: r5(dm),
    dayT,
    dayWinRate: dayMeans.length ? round(dayMeans.filter((x) => x > 0).length / dayMeans.length) : null,
  };
}

function runRules(rows: Row[], sessions: string[], universeLabel: string, minTradesToPick: number): RulesResult {
  const { minPmVolume, costRoundTrip, inSampleShare } = SHAPE_PARAMS;
  const sample = rows.filter((r) => r.isGap && r.s.pmVolume >= minPmVolume);
  // Split by session, not by row: the earliest 60% of sessions choose, the latest 40% check.
  const cut = Math.round(sessions.length * inSampleShare);
  const inDates = new Set(sessions.slice(0, cut));
  const isIn = (date: string) => inDates.has(date);
  const splitInfo = (dates: string[], part: Row[]): SplitInfo => ({
    first: dates[0] ?? "",
    last: dates[dates.length - 1] ?? "",
    sessions: dates.length,
    rows: part.length,
  });

  const results = ruleDefs().map((def): RuleResult => {
    const trades: Trade[] = [];
    let stopped = 0;
    for (const row of sample) {
      const out = simulate(row, def);
      if (!out) continue;
      trades.push({ date: row.date, ret: out.ret });
      if (out.stopped) stopped++;
    }
    const split = (cost: number): RuleSplit => ({
      all: tradeStats(trades, cost),
      inSample: tradeStats(
        trades.filter((t) => isIn(t.date)),
        cost
      ),
      outOfSample: tradeStats(
        trades.filter((t) => !isIn(t.date)),
        cost
      ),
    });
    return {
      id: def.id,
      label: def.label,
      entry: def.entry,
      exit: def.exit,
      isBaseline: def.id === BASELINE_ID,
      stopRate:
        (def.entryKind === "orb20" || def.entryKind === "first-high-break") && trades.length
          ? round(stopped / trades.length)
          : null,
      gross: split(0),
      net: split(costRoundTrip),
    };
  });

  let picked: RuleResult | null = null;
  for (const r of results) {
    if (r.isBaseline || r.gross.inSample.trades < minTradesToPick || r.gross.inSample.mean === null) continue;
    if (!picked || r.gross.inSample.mean > (picked.gross.inSample.mean ?? -Infinity)) picked = r;
  }

  const perDay = new Map<string, number>();
  for (const r of sample) perDay.set(r.date, (perDay.get(r.date) ?? 0) + 1);
  let largest: { date: string; rows: number } | null = null;
  for (const [date, count] of perDay) if (!largest || count > largest.rows) largest = { date, rows: count };

  return {
    sampleDefinition: `${universeLabel} that opened at least +10% above the prior close with at least ${minPmVolume.toLocaleString(
      "en-US"
    )} shares traded pre-market (both knowable at 09:30)`,
    rows: sample.length,
    sessions: perDay.size,
    symbols: new Set(sample.map((r) => r.symbol)).size,
    split: {
      inSample: splitInfo(
        sessions.slice(0, cut),
        sample.filter((r) => isIn(r.date))
      ),
      outOfSample: splitInfo(
        sessions.slice(cut),
        sample.filter((r) => !isIn(r.date))
      ),
    },
    cost: costRoundTrip,
    results,
    baselineId: BASELINE_ID,
    pickedId: picked?.id ?? null,
    pickCriterion: `Highest mean return per trade on the in-sample sessions, among rules with at least ${minTradesToPick} in-sample trades (the baseline is not eligible).`,
    minTradesToPick,
    largestSession: largest ? { ...largest, share: sample.length ? round(largest.rows / sample.length) : null } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Verdict (plain English, written from the numbers)

const pctText = (x: Num, digits = 0) => (x === null ? "n/a" : `${(x * 100).toFixed(digits)}%`);
const signedPct = (x: Num, digits = 1) => (x === null ? "n/a" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`);
const timeText = (m: Num) => (m === null ? "n/a" : minuteLabel(Math.round(m)));
const count = (x: number) => x.toLocaleString("en-US");

/**
 * How each label is decided (the same tests for the whole market and for health stocks), using
 * the +50% winners as the main group:
 *
 *   Early push that fades around 09:50
 *     shape  = "early push, dip, later higher high" is the most common of the five shapes at
 *              every pullback threshold tested (3%, 5%, 8%)
 *     timing = the median first swing high falls inside 09:40–10:00 at every threshold
 *     Supported = both, Partly supported = one of them, Not supported = neither.
 *
 *   Peak around 11:50
 *     bunched = 11:30–12:10 holds at least 1.5x its even-spread share of highs and is one of the
 *               three busiest 40-minute windows, in the main group and one other winner group
 *     bump    = 11:30–12:10 holds more than its even-spread share and more than the 40 minutes
 *               either side, in at least two of the three winner groups
 *     topped  = the median winner is no higher at 15:55 than at 11:50, in at least two groups
 *     Supported = bunched, Partly supported = bump or topped, Not supported = none.
 *
 *   Can it be traded
 *     The rule with the best in-sample mean must, on the out-of-sample sessions and after the
 *     round-trip cost, have a positive mean per trade and a per-session mean at least two
 *     standard errors above zero.
 */
function buildVerdict(
  groups: Record<GroupId, GroupInfo>,
  paths: PathResult,
  hod: HodTiming,
  structure: StructureResult,
  rules: RulesResult
): VerdictItem[] {
  const thresholds = SHAPE_PARAMS.swingSensitivity;
  const at = (t: number, id: GroupId) => structure.byThreshold[String(t)][id];
  const main: GroupId = "hod50";
  const st = at(SHAPE_PARAMS.swingThreshold, main);
  const n = groups[main].n;
  const { claim } = SHAPE_PARAMS;
  const pathAt = (id: GroupId, minute: number) => paths.groups[id].price.median[paths.minutes.indexOf(minute)] ?? null;
  const highAt = (id: GroupId, minute: number) => paths.groups[id].runningHigh.median[paths.minutes.indexOf(minute)] ?? null;

  // --- Half 1: an early push that fades around 09:50
  const pushShape = (t: number, id: GroupId) => at(t, id).shapes.find((s) => s.id === "push-dip-higher");
  const shapeOk = thresholds.every((t) => {
    const shapes = at(t, main).shapes;
    const top = shapes.reduce((best, s) => (s.count > best.count ? s : best), shapes[0]);
    return top.id === "push-dip-higher" && top.count > 0;
  });
  const timingOk = thresholds.every((t) => {
    const m = at(t, main).firstHighMinute.median;
    return m !== null && m >= claim.firstHighStart && m < claim.firstHighEnd;
  });
  const early: Pick<VerdictItem, "status" | "tone"> =
    shapeOk && timingOk
      ? { status: "Supported", tone: "good" }
      : shapeOk || timingOk
        ? { status: "Partly supported", tone: "mixed" }
        : { status: "Not supported", tone: "bad" };

  const shape5 = pushShape(SHAPE_PARAMS.swingThreshold, main);
  const shapeRange = thresholds.map((t) => `${pctText(pushShape(t, main)?.share ?? null)} at ${pctText(t)}`).join(", ");
  const windowRange = thresholds.map((t) => at(t, main).firstHighInClaimWindow.share ?? 0);
  const medianRange = thresholds.map((t) => `${timeText(at(t, main).firstHighMinute.median)} at ${pctText(t)}`).join(", ");
  const firstFive = st.firstHighBins[0];
  const pb = st.pullbackThenHigher;
  const dipFirst = st.shapes.find((s) => s.id === "dip-first-higher");
  const earlyText =
    `${pctText(shape5?.share ?? null)} of the ${count(n)} stock-days that ran at least +50% from the open pushed 2% or more above it ` +
    `before 10:00, pulled back at least 5%, then made a higher high. ` +
    (shapeOk
      ? `That is the most common shape at every pullback size tested (${shapeRange}), so "up, then down, then higher" is a fair ` +
        `description of about ${shape5 && (shape5.share ?? 0) >= 0.6 ? "two in three" : "half"} of the winners. `
      : `It is not the most common shape at every pullback size tested (${shapeRange}). `) +
    `Another ${pctText(dipFirst?.share ?? null)} sold off 5% from the open with no push first, then ran. ` +
    (timingOk
      ? `The first high typically came between 09:40 and 10:00 (median ${medianRange}). `
      : `The 09:50 timing does not hold: the first high came in the first five minutes for ${pctText(firstFive.share)} and between ` +
        `09:40 and 10:00 for ${pctText(st.firstHighInClaimWindow.share)} (${pctText(Math.min(...windowRange))} to ` +
        `${pctText(Math.max(...windowRange))} across pullback sizes). Its median moves with the size of dip you count: ${medianRange}. `) +
    `When the first high was later beaten (n=${count(pb.n)}), the dip was typically ${signedPct(pb.depthFromHighPct.median, 0)} from it ` +
    `and bottomed around ${timeText(pb.lowMinute.median)} ET at ${signedPct(pb.lowVsOpenPct.median, 0)} vs the open.`;

  // --- Half 2: a peak around 11:50
  const even = hod.claimWindow.evenShare;
  const ctxOf = (id: GroupId) => hod.claimContext[id];
  const share = (id: GroupId) => ctxOf(id).window.share ?? 0;
  const bunchedIn = (id: GroupId) => share(id) >= 1.5 * even && ctxOf(id).rank <= 3;
  const bumpIn = (id: GroupId) =>
    share(id) > even && share(id) > (ctxOf(id).before.share ?? 0) && share(id) > (ctxOf(id).after.share ?? 0);
  const toppedIn = (id: GroupId) => {
    const a = pathAt(id, T_1150);
    const b = pathAt(id, T_1555);
    return a !== null && b !== null && b <= a;
  };
  const others = WINNER_IDS.filter((id) => id !== main);
  const bunched = bunchedIn(main) && others.some(bunchedIn);
  const bump = WINNER_IDS.filter(bumpIn).length >= 2;
  const topped = WINNER_IDS.filter(toppedIn).length >= 2;
  const peak: Pick<VerdictItem, "status" | "tone"> = bunched
    ? { status: "Supported", tone: "good" }
    : bump || topped
      ? { status: "Partly supported", tone: "mixed" }
      : { status: "Not supported", tone: "bad" };

  const ctx = ctxOf(main);
  const cumulative = hod.groups[main].cumulative;
  const bucketBefore = (minute: number) => (minute - OPEN_M) / hod.bucketMinutes - 1;
  const before1130 = cumulative[bucketBefore(claim.hodStart)] ?? 0;
  const through1210 = cumulative[bucketBefore(claim.hodEnd)] ?? 0;
  const peakLead = bunched
    ? "Highs do bunch around 11:50. "
    : bump
      ? "There is a small bump around 11:50, but most highs come at other times. "
      : topped
        ? "The typical winner is no higher at the close than at 11:50, but the high itself is not bunched there. "
        : "Highs are spread across the whole day rather than bunched near 11:50. ";
  const peakText =
    peakLead +
    `${pctText(ctx.window.share, 1)} of the +50% winners (${count(ctx.window.count)} of ${count(n)}; 95% interval ` +
    `${pctText(ctx.windowInterval[0], 1)} to ${pctText(ctx.windowInterval[1], 1)}) printed their high between 11:30 ` +
    `and 12:10 ET; an even spread over the day would put ${pctText(even, 1)} there, and the 40 minutes either side hold ` +
    `${pctText(ctx.before.share, 1)} and ${pctText(ctx.after.share, 1)}. ${pctText(before1130)} had already topped out before 11:30 and ` +
    `${pctText(1 - through1210)} topped out after 12:10. The same window holds ${pctText(share("hod30"), 1)} of the +30% winners' ` +
    `highs (n=${count(groups.hod30.n)}) and ${pctText(share("gapTop10"), 1)} of the best gappers' (n=${count(groups.gapTop10.n)}). ` +
    `The median high came at ${timeText(groups[main].hodMinute.median)} ET for the +50% winners and ` +
    `${timeText(groups.gapTop10.hodMinute.median)} for the best gappers, but that is the middle of a wide range (middle half ` +
    `${timeText(groups[main].hodMinute.p25)}–${timeText(groups[main].hodMinute.p75)}), and the busiest 40 minutes start at ` +
    `${timeText(ctx.busiestStart)} (${pctText(ctx.busiestShare, 1)}). What is true is that most of the move comes early: by 11:50 the ` +
    `median +50% winner had already printed a high of ${signedPct(highAt(main, T_1150))} on the way to ${signedPct(groups[main].hodPct.median)}, ` +
    `and was trading ${signedPct(pathAt(main, T_1150))} above the open against ${signedPct(pathAt(main, T_1555))} at 15:55.`;

  // --- Can it be traded?
  const picked = rules.results.find((r) => r.id === rules.pickedId) ?? null;
  const base = rules.results.find((r) => r.id === rules.baselineId) ?? null;
  let trade: Pick<VerdictItem, "status" | "tone"> = { status: "Not enough trades to say", tone: "mixed" };
  let tradeText = "Too few gappers with pre-market volume in this filter to test a rule.";
  const tradeNumbers: VerdictItem["numbers"] = [];
  if (picked && base) {
    const oos = picked.gross.outOfSample;
    const oosNet = picked.net.outOfSample;
    const baseOos = base.gross.outOfSample;
    const candidates = rules.results.filter((r) => !r.isBaseline && r.gross.outOfSample.trades > 0);
    const positive = candidates.filter((r) => (r.gross.outOfSample.mean ?? -1) > 0).length;
    const positiveNet = candidates.filter((r) => (r.net.outOfSample.mean ?? -1) > 0).length;
    const holds = (oosNet.mean ?? -1) > 0 && (oosNet.dayMean ?? -1) > 0 && (oosNet.dayT ?? 0) >= 2;
    const positiveGross = (oos.mean ?? -1) > 0 && (oos.dayMean ?? -1) > 0;
    trade = holds
      ? { status: "Held up out of sample", tone: "good" }
      : positiveGross
        ? { status: "Not a clear edge", tone: "mixed" }
        : { status: "No tradeable edge found", tone: "bad" };
    tradeText =
      (holds
        ? "The rule chosen on the early sessions kept working on the later ones. "
        : positiveGross
          ? "The rule chosen on the early sessions stayed positive on the later ones, but not by enough to separate it from luck or to cover costs. "
          : "The rule chosen on the early sessions lost money on the later ones. ") +
      `Winners are picked after the fact, so this test uses only what is known at 09:30: ${count(rules.rows)} gappers with pre-market ` +
      `volume. On the first ${rules.split.inSample.sessions} sessions the best of ${candidates.length} rules was "${picked.label}" ` +
      `(${signedPct(picked.gross.inSample.mean)} a trade, n=${count(picked.gross.inSample.trades)}). On the last ` +
      `${rules.split.outOfSample.sessions} sessions it averaged ${signedPct(oos.mean)} a trade, median ${signedPct(oos.median)}, with ` +
      `${pctText(oos.winRate)} winners (n=${count(oos.trades)}); after a ${pctText(rules.cost)} round-trip cost, ${signedPct(oosNet.mean)}. ` +
      `Plain "buy 09:30, sell 15:55" on the same sessions: ${signedPct(baseOos.mean)} a trade, median ${signedPct(baseOos.median)}, ` +
      `${pctText(baseOos.winRate)} winners (n=${count(baseOos.trades)}). ${positive} of the ${candidates.length} rules had a positive ` +
      `average out of sample before costs, ${positiveNet} after.`;
    tradeNumbers.push(
      { label: "Chosen rule, in-sample mean per trade", value: signedPct(picked.gross.inSample.mean), n: picked.gross.inSample.trades },
      { label: "Chosen rule, out-of-sample mean per trade", value: signedPct(oos.mean), n: oos.trades },
      { label: "Same, after 1% round-trip cost", value: signedPct(oosNet.mean), n: oosNet.trades },
      { label: "Buy 09:30, sell 15:55, out-of-sample mean", value: signedPct(baseOos.mean), n: baseOos.trades },
      { label: "Buy 09:30, sell 15:55, out-of-sample median", value: signedPct(baseOos.median), n: baseOos.trades }
    );
  }

  return [
    {
      id: "early",
      title: "An early push that fades around 09:50",
      ...early,
      text: earlyText,
      numbers: [
        { label: "Early push, dip of 5%, later higher high", value: pctText(shape5?.share ?? null), n },
        { label: "First high in the first five minutes", value: pctText(firstFive.share), n },
        { label: "First high between 09:40 and 10:00", value: pctText(st.firstHighInClaimWindow.share), n },
        { label: "Median time of the first high", value: `${timeText(st.firstHighMinute.median)} ET`, n: st.withSwing.count },
        { label: "Median low of the dip", value: `${timeText(pb.lowMinute.median)} ET`, n: pb.n },
      ],
    },
    {
      id: "peak",
      title: "A peak around 11:50",
      ...peak,
      text: peakText,
      numbers: [
        { label: "High of day between 11:30 and 12:10", value: pctText(ctx.window.share, 1), n },
        { label: "Share an even spread would give", value: pctText(even, 1), n },
        { label: "Median time of the high of day", value: `${timeText(groups[main].hodMinute.median)} ET`, n },
        { label: `High in the busiest 40 minutes (from ${timeText(ctx.busiestStart)})`, value: pctText(ctx.busiestShare, 1), n },
        { label: "First high 09:40–10:00 and day's high 11:30–12:10", value: pctText(st.claim.strict.share, 1), n },
      ],
    },
    { id: "trade", title: "Can it be traded?", ...trade, text: tradeText, numbers: tradeNumbers },
  ];
}

// ---------------------------------------------------------------------------------------------
// Build

function buildUniverse(key: UniverseKey, label: string, rows: Row[], sessions: string[]): UniverseResult {
  const groups = groupRows(rows);
  const info = forGroups((id) => describeGroup(id, groups[id]));
  const minutes = pathMinutes();
  const paths: PathResult = { minutes, groups: forGroups((id) => groupPath(groups[id], minutes.length)) };
  const hod = hodTiming(groups);
  const byThreshold: StructureResult["byThreshold"] = {};
  for (const t of SHAPE_PARAMS.swingSensitivity) byThreshold[String(t)] = forGroups((id) => structureStats(groups[id], t));
  const structure: StructureResult = { threshold: SHAPE_PARAMS.swingThreshold, byThreshold };
  const rules = runRules(rows, sessions, label, key === "all" ? 100 : 40);
  return {
    key,
    label,
    rows: rows.length,
    gapRows: groups.gapAll.length,
    sessions: new Set(rows.map((r) => r.date)).size,
    symbols: new Set(rows.map((r) => r.symbol)).size,
    groups: info,
    paths,
    hod,
    structure,
    rules,
    verdict: buildVerdict(info, paths, hod, structure, rules),
  };
}

export async function buildShapeOfDay(): Promise<ShapeOfDayFile> {
  const loaded = await loadCandidateDays();
  const notes: string[] = [];

  // Half days: the shared session summary treats 09:30–16:00 as the regular session, but on a
  // 13:00 close the afternoon bars are after-hours trading. Detect them by volume and leave
  // those sessions out rather than mix after-hours prices into highs, lows and closes.
  const volume = new Map<string, { morning: number; afternoon: number; rows: number }>();
  for (const r of loaded.rows) {
    let v = volume.get(r.candidate.date);
    if (!v) {
      v = { morning: 0, afternoon: 0, rows: 0 };
      volume.set(r.candidate.date, v);
    }
    v.rows++;
    for (const b of r.bars) {
      if (b.m >= OPEN_M && b.m < 780) v.morning += b.v;
      else if (b.m >= 780 && b.m < CLOSE_M) v.afternoon += b.v;
    }
  }
  const excluded = new Map<string, number>();
  for (const [date, v] of volume) {
    if (v.morning > 0 && v.afternoon / v.morning < SHAPE_PARAMS.halfDayVolumeRatio) excluded.set(date, v.rows);
  }

  const rows: Row[] = [];
  let unsorted = 0;
  for (const r of loaded.rows) {
    if (excluded.has(r.candidate.date)) continue;
    const rth = splitSessions(r.bars).rth;
    if (rth.some((b, i) => i > 0 && b.m <= rth[i - 1].m)) unsorted++;
    rows.push({
      date: r.candidate.date,
      symbol: r.candidate.symbol,
      sector: r.candidate.sector,
      isGap: r.candidate.reasons.includes("gap10"),
      s: r.session,
      rth,
      path: pathFromOpen(r.bars, SHAPE_PARAMS.pathStepMinutes),
      swings: new Map(),
    });
  }
  const sessions = loaded.datesCovered.filter((d) => !excluded.has(d));

  if (excluded.size) {
    notes.push(
      `${[...excluded.keys()].join(" and ")} closed early, at 13:00 ET. On those dates the 13:00–16:00 bars are after-hours ` +
        `trading, which would be mixed into the high, low and close, so their ` +
        `${[...excluded.values()].reduce((a, x) => a + x, 0)} stock-days are left out.`
    );
  }
  if (unsorted) notes.push(`${unsorted} stock-days had minute bars out of time order.`);
  if (loaded.datesMissing > 0) {
    notes.push(`${loaded.datesMissing} sessions had no minute file when this was built; the results cover the rest.`);
  }
  const gapPerDay = new Map<string, number>();
  for (const r of rows) if (r.isGap) gapPerDay.set(r.date, (gapPerDay.get(r.date) ?? 0) + 1);
  const gapTotal = [...gapPerDay.values()].reduce((a, x) => a + x, 0);
  const busiest = [...gapPerDay].sort((a, b) => b[1] - a[1])[0];
  if (busiest && gapTotal && busiest[1] / gapTotal > 0.03) {
    notes.push(
      `${busiest[0]} alone supplies ${count(busiest[1])} of the ${count(gapTotal)} gapper-days (${pctText(busiest[1] / gapTotal, 1)}): ` +
        `a large part of the market gapped up together that morning. Per-trade averages weigh that session heavily; the ` +
        `per-session averages do not.`
    );
  }

  const health = rows.filter((r) => HEALTH_SECTORS.includes(r.sector));
  return {
    builtAt: new Date().toISOString(),
    dataset: {
      firstDate: sessions[0] ?? "",
      lastDate: sessions[sessions.length - 1] ?? "",
      sessions: sessions.length,
      sessionsMissing: loaded.datesMissing,
      excludedSessions: [...excluded].map(([date, count]) => ({ date, reason: "13:00 ET close (half day)", rows: count })),
      rowsLoaded: loaded.rows.length,
      rowsUsed: rows.length,
      dropped: loaded.dropped,
    },
    params: SHAPE_PARAMS,
    universes: {
      all: buildUniverse("all", "All US stocks", rows, sessions),
      health: buildUniverse("health", "Health stocks (Health Technology + Health Services)", health, sessions),
    },
    notes,
  };
}

export async function writeShapeOfDay(file: ShapeOfDayFile): Promise<string> {
  await fs.mkdir(path.dirname(RESULT_PATH), { recursive: true });
  await fs.writeFile(RESULT_PATH, JSON.stringify(file), "utf-8");
  return RESULT_PATH;
}

/** The page's only data access: one small JSON file. Null until the script has been run. */
export async function readShapeOfDay(): Promise<ShapeOfDayFile | null> {
  try {
    return JSON.parse(await fs.readFile(RESULT_PATH, "utf-8")) as ShapeOfDayFile;
  } catch {
    return null;
  }
}
