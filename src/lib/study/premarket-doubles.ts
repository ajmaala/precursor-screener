import { promises as fs } from "fs";
import path from "path";
import {
  alpacaGet,
  CLOSE_M,
  etOffsetMinutes,
  loadCandidateDays,
  loadCandidates,
  OPEN_M,
  PRE_START_M,
  requestCount,
  setRequestsPerMinute,
  type CandidateDay,
} from "@/lib/study/market-minutes";

/**
 * Pre-market doubles study. Tests one claim, "the big winners usually double in pre-market",
 * in both directions on the shared market dataset (market-minutes.ts):
 *
 *   - Looking back: of the stock-days that turned out to be winners, how far had they moved
 *     before 9:30? (Describes winners; selected by outcome.)
 *   - Looking forward: of the gappers that HAD doubled pre-market, what happened after the
 *     9:30 open? (The direction that can be traded; uses only what was knowable at 9:30.)
 *
 * `node scripts/premarket-doubles.mjs` runs `runDoublesStudy()` and writes
 * data/premarket-doubles.json. The page reads that file through `readDoublesStudy()` and never
 * touches the minute files.
 *
 * All percentages are fractions (0.5 = +50%). Session metrics come from `SessionSummary`
 * unchanged; the only values derived here are the day's high vs the prior close and the
 * "body" highs used for the bad-print robustness check.
 */

const DATA_DIR = path.join(process.cwd(), "data");
const RESULT_PATH = path.join(DATA_DIR, "premarket-doubles.json");
const NEWS_CACHE_PATH = path.join(DATA_DIR, "cache", "pmdouble-news-v1.json");

export const DOUBLES_PARAMS = {
  /** Forward sample: `gap10` rows with at least this many pre-market shares. */
  minPmVolume: 50_000,
  /** Buckets with fewer rows than this are flagged as too small to rely on. */
  smallN: 30,
  /** Pre-market gain bucket edges (vs the prior close). */
  bucketEdges: [0.1, 0.3, 0.8, 1],
  /** "Big pre-market mover" for the held-or-faded split. */
  bigPmMove: 0.5,
  /** A pre-market double. */
  double: 1,
  /** Held: last pre-market price in the top 10% of the pre-market range. */
  heldLocation: 0.9,
  /** Faded: last pre-market price has given back more than a third of the range. */
  fadedLocation: 2 / 3,
  /** Price-based cross-check of the same split: within 10% of / more than a third below the high. */
  heldWithinPrice: 0.1,
  fadedBelowPrice: 1 / 3,
  /** News is looked up for forward-sample rows with a pre-market high at least this big. */
  newsMinPmHigh: 0.8,
  /** News items tagging more tickers than this are market roundups, not a catalyst. */
  newsMaxSymbolsPerItem: 5,
  /** Out-of-sample: the earliest share of sessions used to pick a rule. */
  trainShare: 0.6,
  /** A rule needs this many training rows to be eligible. */
  ruleMinTrainN: 30,
  /** "Heavy pre-market volume" in the stated hypothesis. */
  heavyPmVolume: 10_000_000,
  bootstrapIterations: 2000,
} as const;

export const HEALTH_SECTOR_NAMES = ["Health Technology", "Health Services"];
/** Values of the page's sector filter that switch this section to the health-only results. */
export const HEALTH_FILTER_VALUES = ["Health (all)", ...HEALTH_SECTOR_NAMES];

// ---------------------------------------------------------------------------------------------
// Result types (the shape of data/premarket-doubles.json)

export interface Dist {
  /** Rows the percentiles are computed over (rows with pre-market trades). */
  n: number;
  p10: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p90: number | null;
}

export interface WinnerGroup {
  id: "hod50" | "hod30" | "top10" | "day100" | "hod50gap";
  label: string;
  definition: string;
  n: number;
  small: boolean;
  /** Share of the group that opened +10% or more above the prior close (was a gapper at 9:30). */
  shareGap10: number | null;
  /** Pre-market high / last pre-market price vs the prior close, over rows that traded pre-market. */
  pmHigh: Dist;
  pmLast: Dist;
  /** Shares below use ALL rows in the group as the denominator. */
  sharePmHigh50: number | null;
  sharePmHigh100: number | null;
  sharePmLast50: number | null;
  sharePmLast100: number | null;
  /** Pre-market high under +10%, including rows with no pre-market trades. */
  sharePmUnder10: number | null;
  shareNoPmTrades: number | null;
  /** Robustness: the same two shares using the highest 1-minute open/close instead of the high. */
  shareBodyHigh50: number | null;
  shareBodyHigh100: number | null;
}

export interface OutcomeStats {
  key: string;
  label: string;
  n: number;
  small: boolean;
  /** Share whose regular-session high was at least +20% / +50% above the 9:30 open. */
  shareHod20: number | null;
  shareHod50: number | null;
  shareClosedAboveOpen: number | null;
  medianOpenToClose: number | null;
  meanOpenToClose: number | null;
  p5OpenToClose: number | null;
  /** Worst drawdown from the open (regular-session low vs the open): median and 25th percentile. */
  medianDrawdown: number | null;
  p25Drawdown: number | null;
  /** Share whose pre-market high was never exceeded in the regular session. */
  sharePmHighNeverBeaten: number | null;
  medianMinutesToHod: number | null;
  medianHodFromOpen: number | null;
  /** Mean return of "sell at +50% if it trades there, otherwise at the close" (no costs). */
  meanSellAt50OrClose: number | null;
}

export interface HeldOrFaded {
  /** Rows are forward-sample rows with a pre-market high at least this far above the prior close. */
  minPmHigh: number;
  all: OutcomeStats;
  /** By `pmCloseLocation`: held / in between / faded. */
  byLocation: OutcomeStats[];
  /** Cross-check by price: last pre-market price within 10% of the high / in between / more than a third below. */
  byPrice: OutcomeStats[];
  /** By when the pre-market high was made. */
  byTiming: OutcomeStats[];
}

export interface NewsSplit {
  minPmHigh: number;
  /** Timestamp of the earliest item in Alpaca's news feed; nothing before it can be "found". */
  feedStart: string | null;
  firstCoveredDate: string | null;
  lastCoveredDate: string | null;
  /** Forward-sample rows with a pre-market high >= minPmHigh, all dates. */
  eligible: number;
  /** Of those, rows dated before the feed begins (excluded from the split). */
  beforeFeed: number;
  /** Rows inside the feed's history that could not be looked up (offline run without a cache). */
  notLookedUp: number;
  found: OutcomeStats;
  none: OutcomeStats;
  /** Same split for pre-market doubles only (pre-market high >= +100%). */
  doublesFound: OutcomeStats;
  doublesNone: OutcomeStats;
  /** "None found" rows where a matching headline appeared in the feed later the same day (by 16:00 ET). */
  noneButHeadlineLaterThatDay: number;
  /** "None found" rows that were tagged only in roundups or in items not naming the company. */
  noneButUnrelatedItems: number;
}

export interface TradeStats {
  n: number;
  small: boolean;
  days: number;
  winRate: number | null;
  meanOpenToClose: number | null;
  medianOpenToClose: number | null;
  p5OpenToClose: number | null;
  shareHod20: number | null;
  shareHod50: number | null;
  meanSellAt50OrClose: number | null;
  /** 90% interval for the mean open-to-close, bootstrap resampling whole days. */
  meanCi90: [number, number] | null;
}

export interface OosRow {
  id: string;
  kind: "baseline" | "hypothesis" | "picked-mean" | "picked-hod50";
  label: string;
  note: string | null;
  train: TradeStats;
  test: TradeStats;
}

export interface OutOfSample {
  trainSessions: number;
  testSessions: number;
  trainRange: [string, string] | null;
  testRange: [string, string] | null;
  rulesTried: number;
  rulesEligible: number;
  rows: OosRow[];
  /** Did any rule (stated or picked) show a positive mean open-to-close on the later sessions with an interval clear of zero? */
  anyHeldUp: boolean;
  summary: string[];
}

export interface ExampleRow {
  date: string;
  symbol: string;
  name: string;
  pmHighPct: number;
  pmLastPct: number;
  pmHighMinute: number;
  pmVolume: number;
  /** "held" | "between" | "faded" by pmCloseLocation. */
  hold: "held" | "between" | "faded";
  headline: string | null;
  news: "found" | "none" | "before-feed" | "not-looked-up";
  gapPct: number;
  hodFromOpenPct: number;
  lodFromOpenPct: number;
  closeFromOpenPct: number;
  minutesToHod: number;
  pmHighExceeded: boolean;
}

export interface VerdictItem {
  question: string;
  answer: string;
  tone: "no" | "mixed" | "yes";
  points: string[];
}

export interface Verdict {
  back: VerdictItem;
  forward: VerdictItem;
  /** One-liners for held-or-faded, news and the out-of-sample check. */
  also: string[];
  /** Buckets with n under `smallN`, named so the page can warn about them. */
  smallSamples: string[];
}

export interface ScopeResult {
  scope: "market" | "health";
  label: string;
  counts: {
    rows: number;
    gap10: number;
    run30: number;
    /** gap10 rows with pre-market volume >= minPmVolume. */
    forward: number;
    /** gap10 rows left out of the forward sample for thin or missing pre-market trading. */
    gap10ThinPm: number;
    symbols: number;
  };
  lookingBack: WinnerGroup[];
  forwardAll: OutcomeStats;
  forwardByPmHigh: OutcomeStats[];
  forwardByPmLast: OutcomeStats[];
  /** Robustness: same buckets on the highest 1-minute open/close in pre-market. */
  forwardByBodyHigh: OutcomeStats[];
  heldOrFaded: HeldOrFaded[];
  news: NewsSplit;
  outOfSample: OutOfSample;
  recentDoubles: ExampleRow[];
  verdict: Verdict;
}

export interface DoublesStudy {
  version: 1;
  builtAt: string;
  candidatesBuiltAt: string;
  dateRange: { first: string; last: string; sessions: number; sessionsMissing: number };
  dropped: { noBars: number; thin: number; suspect: number };
  params: typeof DOUBLES_PARAMS;
  /** Data-quality counts worth stating next to the results. */
  dataNotes: {
    /** Rows whose pre-market high is >= +100% ... */
    pmDoublesByHigh: number;
    /** ... of which the highest 1-minute open/close in pre-market was under +100% (isolated prints). */
    pmDoublesOnlyByWick: number;
    /** Rows whose regular-session high was >= +50% above the open ... */
    hod50: number;
    /** ... of which no 1-minute open/close reached +50% (the high was a brief print). */
    hod50OnlyByWick: number;
    /** gap10 rows whose minute-bar open is under +10% (the official open differed from the first print). */
    gap10UnderTenByMinuteOpen: number;
    halfDays: string[];
  };
  newsRequests: number;
  market: ScopeResult;
  health: ScopeResult;
}

// ---------------------------------------------------------------------------------------------
// Rows

interface Row {
  date: string;
  symbol: string;
  name: string;
  health: boolean;
  gap10: boolean;
  run30: boolean;
  pmHighPct: number | null;
  pmLastPct: number | null;
  /** Highest 1-minute open or close in pre-market vs the prior close (ignores wicks). */
  pmBodyHighPct: number | null;
  /** Last pre-market price vs the pre-market high (0 = at the high, -0.4 = 40% below). */
  pmLastVsHigh: number | null;
  pmHighMinute: number | null;
  pmVolume: number;
  pmCloseLocation: number | null;
  gapPct: number;
  hodFromOpenPct: number;
  bodyHodFromOpenPct: number;
  /** Regular-session high vs the prior close. */
  dayHighPct: number;
  minutesToHod: number;
  lodFromOpenPct: number;
  closeFromOpenPct: number;
  pmHighExceeded: boolean | null;
}

function toRow({ candidate: c, bars, session: s }: CandidateDay): Row {
  let pmBody: number | null = null;
  let rthBody = -Infinity;
  for (const b of bars) {
    const body = Math.max(b.o, b.c);
    if (b.m >= PRE_START_M && b.m < OPEN_M) {
      if (pmBody === null || body > pmBody) pmBody = body;
    } else if (b.m >= OPEN_M && b.m < CLOSE_M) {
      if (body > rthBody) rthBody = body;
    }
  }
  return {
    date: c.date,
    symbol: c.symbol,
    name: c.name,
    health: HEALTH_SECTOR_NAMES.includes(c.sector),
    gap10: c.reasons.includes("gap10"),
    run30: c.reasons.includes("run30"),
    pmHighPct: s.pmHighPct,
    pmLastPct: s.pmLastPct,
    pmBodyHighPct: pmBody !== null ? pmBody / c.prevClose - 1 : null,
    pmLastVsHigh: s.pmHigh !== null && s.pmLast !== null && s.pmHigh > 0 ? s.pmLast / s.pmHigh - 1 : null,
    pmHighMinute: s.pmHighMinute,
    pmVolume: s.pmVolume,
    pmCloseLocation: s.pmCloseLocation,
    gapPct: s.gapPct,
    hodFromOpenPct: s.hodFromOpenPct,
    bodyHodFromOpenPct: rthBody / s.open - 1,
    dayHighPct: s.rthHigh / c.prevClose - 1,
    minutesToHod: s.minutesToHod,
    lodFromOpenPct: s.lodFromOpenPct,
    closeFromOpenPct: s.closeFromOpenPct,
    pmHighExceeded: s.pmHighExceeded,
  };
}

const rowKey = (r: { date: string; symbol: string }) => `${r.date}|${r.symbol}`;

// ---------------------------------------------------------------------------------------------
// Statistics

/** Linear-interpolated quantile, q in [0, 1]. */
function quantile(values: number[], q: number): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, x) => a + x, 0) / values.length : null;
}

function share<T>(rows: T[], pred: (r: T) => boolean): number | null {
  return rows.length ? rows.filter(pred).length / rows.length : null;
}

/** The plan the claim implies: take +50% if the stock trades there, otherwise sell at the close. */
const sellAt50OrClose = (r: Row) => (r.hodFromOpenPct >= 0.5 ? 0.5 : r.closeFromOpenPct);

function outcomeStats(key: string, label: string, rows: Row[]): OutcomeStats {
  const withPm = rows.filter((r) => r.pmHighExceeded !== null);
  return {
    key,
    label,
    n: rows.length,
    small: rows.length < DOUBLES_PARAMS.smallN,
    shareHod20: share(rows, (r) => r.hodFromOpenPct >= 0.2),
    shareHod50: share(rows, (r) => r.hodFromOpenPct >= 0.5),
    shareClosedAboveOpen: share(rows, (r) => r.closeFromOpenPct > 0),
    medianOpenToClose: quantile(rows.map((r) => r.closeFromOpenPct), 0.5),
    meanOpenToClose: mean(rows.map((r) => r.closeFromOpenPct)),
    p5OpenToClose: quantile(rows.map((r) => r.closeFromOpenPct), 0.05),
    medianDrawdown: quantile(rows.map((r) => r.lodFromOpenPct), 0.5),
    p25Drawdown: quantile(rows.map((r) => r.lodFromOpenPct), 0.25),
    sharePmHighNeverBeaten: share(withPm, (r) => r.pmHighExceeded === false),
    medianMinutesToHod: quantile(rows.map((r) => r.minutesToHod), 0.5),
    medianHodFromOpen: quantile(rows.map((r) => r.hodFromOpenPct), 0.5),
    meanSellAt50OrClose: mean(rows.map(sellAt50OrClose)),
  };
}

function dist(values: number[]): Dist {
  return {
    n: values.length,
    p10: quantile(values, 0.1),
    p25: quantile(values, 0.25),
    p50: quantile(values, 0.5),
    p75: quantile(values, 0.75),
    p90: quantile(values, 0.9),
  };
}

function winnerGroup(id: WinnerGroup["id"], label: string, definition: string, rows: Row[]): WinnerGroup {
  const withPm = rows.filter((r) => r.pmHighPct !== null);
  const atLeast = (pick: (r: Row) => number | null, min: number) =>
    share(rows, (r) => {
      const v = pick(r);
      return v !== null && v >= min;
    });
  return {
    id,
    label,
    definition,
    n: rows.length,
    small: rows.length < DOUBLES_PARAMS.smallN,
    shareGap10: share(rows, (r) => r.gap10),
    pmHigh: dist(withPm.map((r) => r.pmHighPct as number)),
    pmLast: dist(withPm.map((r) => r.pmLastPct as number)),
    sharePmHigh50: atLeast((r) => r.pmHighPct, 0.5),
    sharePmHigh100: atLeast((r) => r.pmHighPct, 1),
    sharePmLast50: atLeast((r) => r.pmLastPct, 0.5),
    sharePmLast100: atLeast((r) => r.pmLastPct, 1),
    sharePmUnder10: share(rows, (r) => r.pmHighPct === null || r.pmHighPct < 0.1),
    shareNoPmTrades: share(rows, (r) => r.pmHighPct === null),
    shareBodyHigh50: atLeast((r) => r.pmBodyHighPct, 0.5),
    shareBodyHigh100: atLeast((r) => r.pmBodyHighPct, 1),
  };
}

/** Deterministic PRNG so reruns on the same data give the same intervals. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 90% interval for the mean of `value` over `rows`, resampling whole trading days (gappers on
 * the same day are not independent). Null with fewer than 5 days.
 */
function dayBootstrapCi(rows: Row[], value: (r: Row) => number, seed: number): [number, number] | null {
  const byDay = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    const d = byDay.get(r.date) ?? { sum: 0, n: 0 };
    d.sum += value(r);
    d.n += 1;
    byDay.set(r.date, d);
  }
  const days = [...byDay.values()];
  if (days.length < 5) return null;
  const rand = mulberry32(seed);
  const means: number[] = [];
  for (let i = 0; i < DOUBLES_PARAMS.bootstrapIterations; i++) {
    let sum = 0;
    let n = 0;
    for (let k = 0; k < days.length; k++) {
      const d = days[Math.floor(rand() * days.length)];
      sum += d.sum;
      n += d.n;
    }
    means.push(sum / n);
  }
  const lo = quantile(means, 0.05);
  const hi = quantile(means, 0.95);
  return lo === null || hi === null ? null : [lo, hi];
}

function tradeStats(rows: Row[], seed: number): TradeStats {
  const ret = rows.map((r) => r.closeFromOpenPct);
  return {
    n: rows.length,
    small: rows.length < DOUBLES_PARAMS.smallN,
    days: new Set(rows.map((r) => r.date)).size,
    winRate: share(rows, (r) => r.closeFromOpenPct > 0),
    meanOpenToClose: mean(ret),
    medianOpenToClose: quantile(ret, 0.5),
    p5OpenToClose: quantile(ret, 0.05),
    shareHod20: share(rows, (r) => r.hodFromOpenPct >= 0.2),
    shareHod50: share(rows, (r) => r.hodFromOpenPct >= 0.5),
    meanSellAt50OrClose: mean(rows.map(sellAt50OrClose)),
    meanCi90: dayBootstrapCi(rows, (r) => r.closeFromOpenPct, seed),
  };
}

// ---------------------------------------------------------------------------------------------
// Buckets and splits

const pctLabel = (v: number) => `+${Math.round(v * 100)}%`;

function bucketize(rows: Row[], pick: (r: Row) => number | null, keyPrefix: string): OutcomeStats[] {
  const edges = DOUBLES_PARAMS.bucketEdges;
  const value = (r: Row) => pick(r) ?? -Infinity;
  const out: OutcomeStats[] = [
    outcomeStats(`${keyPrefix}-under`, `Under ${pctLabel(edges[0])}`, rows.filter((r) => value(r) < edges[0])),
  ];
  for (let i = 0; i < edges.length; i++) {
    const lo = edges[i];
    const hi = i + 1 < edges.length ? edges[i + 1] : Infinity;
    const label = hi === Infinity ? `${pctLabel(lo)} or more` : `${pctLabel(lo)} to ${pctLabel(hi)}`;
    out.push(outcomeStats(`${keyPrefix}-${Math.round(lo * 100)}`, label, rows.filter((r) => value(r) >= lo && value(r) < hi)));
  }
  return out;
}

type Hold = "held" | "between" | "faded";

function holdOf(r: Row): Hold {
  const loc = r.pmCloseLocation ?? 0;
  if (loc >= DOUBLES_PARAMS.heldLocation) return "held";
  return loc < DOUBLES_PARAMS.fadedLocation ? "faded" : "between";
}

function priceHoldOf(r: Row): Hold {
  const below = -(r.pmLastVsHigh ?? -1);
  if (below <= DOUBLES_PARAMS.heldWithinPrice) return "held";
  return below > DOUBLES_PARAMS.fadedBelowPrice ? "faded" : "between";
}

type Timing = "early" | "mid" | "late";

function timingOf(r: Row): Timing {
  const m = r.pmHighMinute ?? 0;
  if (m < 7 * 60) return "early";
  return m < 9 * 60 ? "mid" : "late";
}

function heldOrFaded(forward: Row[], minPmHigh: number): HeldOrFaded {
  const rows = forward.filter((r) => (r.pmHighPct ?? -1) >= minPmHigh);
  const tag = Math.round(minPmHigh * 100);
  return {
    minPmHigh,
    all: outcomeStats(`big${tag}-all`, `All with a pre-market high of ${pctLabel(minPmHigh)} or more`, rows),
    byLocation: [
      outcomeStats(`big${tag}-held`, "Held: top 10% of the pre-market range", rows.filter((r) => holdOf(r) === "held")),
      outcomeStats(`big${tag}-between`, "In between", rows.filter((r) => holdOf(r) === "between")),
      outcomeStats(`big${tag}-faded`, "Faded: gave back more than a third", rows.filter((r) => holdOf(r) === "faded")),
    ],
    byPrice: [
      outcomeStats(`big${tag}-px-held`, "Within 10% of the pre-market high", rows.filter((r) => priceHoldOf(r) === "held")),
      outcomeStats(`big${tag}-px-between`, "10% to 33% below the pre-market high", rows.filter((r) => priceHoldOf(r) === "between")),
      outcomeStats(`big${tag}-px-faded`, "More than a third below the pre-market high", rows.filter((r) => priceHoldOf(r) === "faded")),
    ],
    byTiming: [
      outcomeStats(`big${tag}-early`, "High made before 07:00 ET", rows.filter((r) => timingOf(r) === "early")),
      outcomeStats(`big${tag}-mid`, "High made 07:00 to 09:00 ET", rows.filter((r) => timingOf(r) === "mid")),
      outcomeStats(`big${tag}-late`, "High made 09:00 to 09:30 ET (last 30 minutes)", rows.filter((r) => timingOf(r) === "late")),
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// News (Alpaca /v1beta1/news), cached under data/cache/pmdouble-news-v1.json

interface CachedItem {
  t: string; // created_at (ISO, UTC)
  headline: string;
  summary: string;
  symbols: string[];
  source: string;
  url: string;
}

interface NewsLookup {
  date: string;
  symbol: string;
  /** Window fetched: prior session's 16:00 ET to the day's 16:00 ET. Items before 09:30 ET decide the split. */
  start: string;
  open: string;
  end: string;
  fetchedAt: string;
  items: CachedItem[];
}

interface NewsCacheFile {
  version: 1;
  /** created_at of the earliest item Alpaca's feed returns; null until checked. */
  feedStart: string | null;
  feedStartCheckedAt: string | null;
  lookups: Record<string, NewsLookup>;
}

interface RawNewsItem {
  created_at: string;
  headline: string;
  summary?: string | null;
  symbols?: string[] | null;
  source?: string | null;
  url?: string | null;
}

interface RawNewsPage {
  news: RawNewsItem[] | null;
  next_page_token: string | null;
}

async function readNewsCache(): Promise<NewsCacheFile> {
  try {
    const file = JSON.parse(await fs.readFile(NEWS_CACHE_PATH, "utf-8")) as NewsCacheFile;
    if (file.version === 1 && file.lookups) return file;
  } catch {
    // no cache yet
  }
  return { version: 1, feedStart: null, feedStartCheckedAt: null, lookups: {} };
}

async function writeNewsCache(cache: NewsCacheFile): Promise<void> {
  await fs.mkdir(path.dirname(NEWS_CACHE_PATH), { recursive: true });
  await fs.writeFile(NEWS_CACHE_PATH, JSON.stringify(cache), "utf-8");
}

/** ISO timestamp (UTC) of HH:MM Eastern on `date`. */
function etIso(date: string, hhmm: string): string {
  return new Date(Date.parse(`${date}T${hhmm}:00Z`) - etOffsetMinutes(date) * 60_000).toISOString();
}

function previousWeekday(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

const NAME_STOP = new Set([
  "the", "inc", "corp", "corporation", "co", "company", "ltd", "limited", "plc", "holdings", "holding",
  "group", "class", "common", "stock", "shares", "ordinary", "adr", "ads", "sa", "ag", "nv", "se", "lp",
  "technologies", "technology", "international", "global", "and", "of", "new",
]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does the item name this company? Alpaca tags by ticker and reuses tickers across foreign
 * exchanges (PMI is also Premier Miton in London, DSY is Dassault Systemes in Paris), so the
 * tag alone is not enough. Accept the first distinctive word of the company name, the name
 * written closed-up or shortened ("My Size" as "MySize", "CaliberCos" as "Caliber"), or the
 * ticker in capitals as a whole word (3+ letters). A company renamed since the headline ran
 * is missed; those rows are counted in `noneButUnrelatedItems`.
 */
function namesCompany(item: CachedItem, symbol: string, name: string): boolean {
  const text = `${item.headline} ${item.summary}`;
  const nameWords = name
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NAME_STOP.has(w));
  const key = nameWords.find((w) => w.length >= 3);
  if (key && new RegExp(`\\b${escapeRe(key)}`, "i").test(text)) return true;
  const squashed = nameWords.join("");
  if (squashed.length >= 6) {
    const prefix = squashed.slice(0, 6);
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (words[i].startsWith(prefix)) return true;
      if (i + 1 < words.length && (words[i] + words[i + 1]).startsWith(prefix)) return true;
    }
  }
  return symbol.length >= 3 && new RegExp(`\\b${escapeRe(symbol)}\\b`).test(text);
}

interface NewsStatus {
  status: "found" | "none" | "before-feed" | "not-looked-up";
  headline: string | null;
  /** For "none": a matching headline appeared between 09:30 and 16:00 ET. */
  laterSameDay: boolean;
  /** For "none": the ticker was tagged before 09:30 only in roundups or items not naming the company. */
  unrelatedOnly: boolean;
}

function classifyNews(r: Row, lookup: NewsLookup | undefined, firstCoveredDate: string | null): NewsStatus {
  if (!firstCoveredDate || r.date < firstCoveredDate) {
    return { status: "before-feed", headline: null, laterSameDay: false, unrelatedOnly: false };
  }
  if (!lookup) return { status: "not-looked-up", headline: null, laterSameDay: false, unrelatedOnly: false };
  const relevant = (i: CachedItem) =>
    i.symbols.length <= DOUBLES_PARAMS.newsMaxSymbolsPerItem && namesCompany(i, r.symbol, r.name);
  const before = lookup.items.filter((i) => i.t < lookup.open);
  const hit = before.filter(relevant);
  if (hit.length > 0) {
    // Latest matching headline before the open: the one a trader would be reading at 9:30.
    const last = hit.reduce((a, b) => (b.t > a.t ? b : a));
    return { status: "found", headline: last.headline, laterSameDay: false, unrelatedOnly: false };
  }
  return {
    status: "none",
    headline: null,
    laterSameDay: lookup.items.some((i) => i.t >= lookup.open && relevant(i)),
    unrelatedOnly: before.length > 0,
  };
}

type Log = (message: string) => void;

/**
 * Looks up overnight news for each row (one request per trading day, all that day's symbols
 * together) and returns the cache. Every lookup is stored, so a rerun makes no requests.
 */
async function ensureNews(
  rows: Row[],
  tradingDates: string[],
  offline: boolean,
  log: Log
): Promise<{ cache: NewsCacheFile; firstCoveredDate: string | null }> {
  const cache = await readNewsCache();

  if (!cache.feedStart && !offline) {
    setRequestsPerMinute(40);
    const first = await alpacaGet<RawNewsPage>("/v1beta1/news", {
      start: `${previousWeekday(tradingDates[0] ?? "2025-01-02")}T00:00:00Z`,
      limit: "1",
      sort: "asc",
    });
    cache.feedStart = first.news?.[0]?.created_at ?? null;
    cache.feedStartCheckedAt = new Date().toISOString();
    await writeNewsCache(cache);
    log(`news: Alpaca's feed begins ${cache.feedStart ?? "(nothing returned)"}`);
  }

  const prevOf = new Map<string, string>();
  tradingDates.forEach((d, i) => prevOf.set(d, i > 0 ? tradingDates[i - 1] : previousWeekday(d)));
  const windowStart = (date: string) => etIso(prevOf.get(date) ?? previousWeekday(date), "16:00");
  // A day is covered when its whole overnight window lies inside the feed's history.
  const firstCoveredDate = cache.feedStart
    ? tradingDates.find((d) => windowStart(d) >= (cache.feedStart as string)) ?? null
    : null;
  if (offline || !firstCoveredDate) return { cache, firstCoveredDate };

  const missingByDate = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.date < firstCoveredDate || cache.lookups[rowKey(r)]) continue;
    const list = missingByDate.get(r.date);
    if (list) list.push(r);
    else missingByDate.set(r.date, [r]);
  }
  if (missingByDate.size === 0) return { cache, firstCoveredDate };

  setRequestsPerMinute(40);
  log(`news: ${missingByDate.size} trading days to look up (${[...missingByDate.values()].reduce((a, l) => a + l.length, 0)} stock-days)`);
  let done = 0;
  for (const [date, list] of [...missingByDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const start = windowStart(date);
    const open = etIso(date, "09:30");
    const end = etIso(date, "16:00");
    const symbols = list.map((r) => r.symbol);
    const items: CachedItem[] = [];
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = { symbols: symbols.join(","), start, end, limit: "50", sort: "asc" };
      if (pageToken) params.page_token = pageToken;
      const page = await alpacaGet<RawNewsPage>("/v1beta1/news", params);
      for (const n of page.news ?? []) {
        items.push({
          t: n.created_at,
          headline: n.headline ?? "",
          summary: (n.summary ?? "").slice(0, 400),
          symbols: n.symbols ?? [],
          source: n.source ?? "",
          url: n.url ?? "",
        });
      }
      pageToken = page.next_page_token ?? undefined;
    } while (pageToken);
    const fetchedAt = new Date().toISOString();
    for (const r of list) {
      cache.lookups[rowKey(r)] = {
        date,
        symbol: r.symbol,
        start,
        open,
        end,
        fetchedAt,
        items: items.filter((i) => i.symbols.includes(r.symbol)),
      };
    }
    done++;
    if (done % 20 === 0 || done === missingByDate.size) {
      await writeNewsCache(cache);
      log(`news: ${done}/${missingByDate.size} days, ${requestCount()} requests`);
    }
  }
  return { cache, firstCoveredDate };
}

// ---------------------------------------------------------------------------------------------
// Out-of-sample check

interface RuleSpec {
  /** Minimum pre-market high vs the prior close; null = no condition. */
  pmHighMin: number | null;
  hold: "any" | "held" | "faded";
  /** Minimum pre-market shares; null = no condition beyond the sample's floor. */
  volumeMin: number | null;
  timing: "any" | "early" | "late";
}

const RULE_GRID: RuleSpec[] = (() => {
  const out: RuleSpec[] = [];
  for (const pmHighMin of [null, 0.3, 0.5, 0.8, 1]) {
    for (const hold of ["any", "held", "faded"] as const) {
      for (const volumeMin of [null, 1_000_000, 10_000_000]) {
        for (const timing of ["any", "early", "late"] as const) {
          out.push({ pmHighMin, hold, volumeMin, timing });
        }
      }
    }
  }
  // The first entry (no conditions at all) is the baseline, not a rule.
  return out.slice(1);
})();

function ruleMatches(r: Row, s: RuleSpec): boolean {
  if (s.pmHighMin !== null && (r.pmHighPct ?? -1) < s.pmHighMin) return false;
  if (s.hold !== "any" && holdOf(r) !== s.hold) return false;
  if (s.volumeMin !== null && r.pmVolume < s.volumeMin) return false;
  if (s.timing !== "any" && timingOf(r) !== s.timing) return false;
  return true;
}

function ruleLabel(s: RuleSpec): string {
  const parts: string[] = [];
  if (s.pmHighMin !== null) parts.push(`pre-market high ${pctLabel(s.pmHighMin)} or more`);
  if (s.hold === "held") parts.push("held near the pre-market high");
  if (s.hold === "faded") parts.push("faded more than a third of the pre-market range");
  if (s.volumeMin !== null) parts.push(`${s.volumeMin / 1_000_000}M+ pre-market shares`);
  if (s.timing === "early") parts.push("pre-market high before 07:00 ET");
  if (s.timing === "late") parts.push("pre-market high after 09:00 ET");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const pct0 = (v: number | null) => (v === null ? "n/a" : `${Math.round(v * 100)}%`);
const pct1 = (v: number | null) => (v === null ? "n/a" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
const dropPct = (v: number | null) => (v === null ? "n/a" : `${Math.abs(v * 100).toFixed(0)}%`);

function outOfSample(
  forward: Row[],
  sessions: string[],
  newsOf: (r: Row) => NewsStatus,
  firstCoveredDate: string | null
): OutOfSample {
  const cut = Math.round(sessions.length * DOUBLES_PARAMS.trainShare);
  const trainDates = sessions.slice(0, cut);
  const testDates = sessions.slice(cut);
  const lastTrain = trainDates[trainDates.length - 1] ?? "";
  const train = forward.filter((r) => r.date <= lastTrain);
  const test = forward.filter((r) => r.date > lastTrain);

  let seed = 1000;
  const row = (
    id: string,
    kind: OosRow["kind"],
    label: string,
    note: string | null,
    pred: (r: Row) => boolean,
    trainRows: Row[] = train
  ): OosRow => ({
    id,
    kind,
    label,
    note,
    train: tradeStats(trainRows.filter(pred), seed++),
    test: tradeStats(test.filter(pred), seed++),
  });

  const isDouble = (r: Row) => (r.pmHighPct ?? -1) >= DOUBLES_PARAMS.double;
  const heavy = (r: Row) => r.pmVolume >= DOUBLES_PARAMS.heavyPmVolume;
  const heavyLabel = `${DOUBLES_PARAMS.heavyPmVolume / 1_000_000}M+ pre-market shares`;
  const rows: OosRow[] = [
    row("baseline", "baseline", "All gappers (baseline)", null, () => true),
    row("double", "hypothesis", "Doubled pre-market", null, isDouble),
    row("double-held", "hypothesis", "Doubled pre-market, held near the pre-market high", null, (r) => isDouble(r) && holdOf(r) === "held"),
    row(
      "double-held-price",
      "hypothesis",
      "Doubled pre-market, last pre-market price within 10% of the pre-market high",
      "The same idea measured in price instead of position in the pre-market range, which leaves more rows.",
      (r) => isDouble(r) && priceHoldOf(r) === "held"
    ),
    row(
      "double-held-heavy",
      "hypothesis",
      `Doubled pre-market, held near the pre-market high, ${heavyLabel}`,
      null,
      (r) => isDouble(r) && holdOf(r) === "held" && heavy(r)
    ),
    row(
      "double-news",
      "hypothesis",
      "Doubled pre-market, headline found in Alpaca's feed",
      firstCoveredDate
        ? `Alpaca's feed begins ${firstCoveredDate}, so the earlier-sessions column covers only ${firstCoveredDate} to ${lastTrain}.`
        : "Alpaca's news feed was not available for this run.",
      (r) => isDouble(r) && newsOf(r).status === "found",
      train.filter((r) => firstCoveredDate !== null && r.date >= firstCoveredDate)
    ),
    row(
      "double-held-heavy-news",
      "hypothesis",
      `Doubled pre-market, held near the pre-market high, ${heavyLabel}, headline found`,
      firstCoveredDate
        ? `Alpaca's feed begins ${firstCoveredDate}, so the earlier-sessions column covers only ${firstCoveredDate} to ${lastTrain}.`
        : "Alpaca's news feed was not available for this run.",
      (r) => isDouble(r) && holdOf(r) === "held" && heavy(r) && newsOf(r).status === "found",
      train.filter((r) => firstCoveredDate !== null && r.date >= firstCoveredDate)
    ),
  ];

  // Pick rules on the training sessions only.
  const scored = RULE_GRID.map((spec) => {
    const hit = train.filter((r) => ruleMatches(r, spec));
    return {
      spec,
      n: hit.length,
      mean: mean(hit.map((r) => r.closeFromOpenPct)) ?? -Infinity,
      hod50: share(hit, (r) => r.hodFromOpenPct >= 0.5) ?? -Infinity,
    };
  }).filter((s) => s.n >= DOUBLES_PARAMS.ruleMinTrainN);
  const bestMean = scored.reduce<(typeof scored)[number] | null>((a, b) => (a === null || b.mean > a.mean ? b : a), null);
  const bestHod = scored.reduce<(typeof scored)[number] | null>((a, b) => (a === null || b.hod50 > a.hod50 ? b : a), null);
  if (bestMean) {
    rows.push(
      row(
        "picked-mean",
        "picked-mean",
        ruleLabel(bestMean.spec),
        "Picked on the earlier sessions for the highest mean open-to-close.",
        (r) => ruleMatches(r, bestMean.spec)
      )
    );
  }
  if (bestHod) {
    rows.push(
      row(
        "picked-hod50",
        "picked-hod50",
        ruleLabel(bestHod.spec),
        "Picked on the earlier sessions for the highest share reaching +50% from the open.",
        (r) => ruleMatches(r, bestHod.spec)
      )
    );
  }

  const base = rows[0];
  const heldUp = (r: OosRow) =>
    r.kind !== "baseline" && !r.test.small && (r.test.meanOpenToClose ?? -1) > 0 && r.test.meanCi90 !== null && r.test.meanCi90[0] > 0;
  const anyHeldUp = rows.some(heldUp);

  const summary: string[] = [];
  const nOf = (t: TradeStats) => `n=${t.n.toLocaleString("en-US")}`;
  summary.push(
    `Baseline, later sessions: buying every gapper at the open and selling at the close averaged ${pct1(base.test.meanOpenToClose)} (median ${pct1(base.test.medianOpenToClose)}, ${pct0(base.test.winRate)} closed above the open, ${nOf(base.test)}).`
  );
  const dbl = rows.find((r) => r.id === "double");
  if (dbl) {
    summary.push(
      `Doubled pre-market, later sessions: mean ${pct1(dbl.test.meanOpenToClose)}, median ${pct1(dbl.test.medianOpenToClose)}, ${pct0(dbl.test.winRate)} closed above the open, ${pct0(dbl.test.shareHod50)} reached +50% from the open (baseline ${pct0(base.test.shareHod50)}), ${nOf(dbl.test)}. Earlier sessions: mean ${pct1(dbl.train.meanOpenToClose)}, median ${pct1(dbl.train.medianOpenToClose)}, ${nOf(dbl.train)}.`
    );
  }
  const pm = rows.find((r) => r.kind === "picked-mean");
  if (pm) {
    const ci = pm.test.meanCi90;
    summary.push(
      `Best of ${scored.length} eligible rules by mean open-to-close on the earlier sessions: "${pm.label}" (mean ${pct1(pm.train.meanOpenToClose)}, ${nOf(pm.train)}). On the later sessions it averaged ${pct1(pm.test.meanOpenToClose)} (median ${pct1(pm.test.medianOpenToClose)}, ${nOf(pm.test)}${pm.test.small ? ", too few to rely on" : ""}${ci ? `; 90% interval ${pct1(ci[0])} to ${pct1(ci[1])}` : ""}).`
    );
  }
  const ph = rows.find((r) => r.kind === "picked-hod50");
  if (ph) {
    summary.push(
      `Best rule by share reaching +50% from the open on the earlier sessions: "${ph.label}" (${pct0(ph.train.shareHod50)}, ${nOf(ph.train)}). On the later sessions ${pct0(ph.test.shareHod50)} reached +50% (baseline ${pct0(base.test.shareHod50)}); the mean open-to-close was ${pct1(ph.test.meanOpenToClose)} and the median ${pct1(ph.test.medianOpenToClose)} (${nOf(ph.test)}${ph.test.small ? ", too few to rely on" : ""}).`
    );
  }
  summary.push(
    anyHeldUp
      ? "At least one rule kept a positive mean open-to-close on the later sessions with a 90% interval above zero. Treat it as a lead to keep testing, not a proven edge: it is one year of data and the rule was one of many tried."
      : "Nothing held up: no rule, stated in advance or picked on the earlier sessions, had a positive mean open-to-close on the later sessions with a 90% interval clear of zero."
  );

  return {
    trainSessions: trainDates.length,
    testSessions: testDates.length,
    trainRange: trainDates.length ? [trainDates[0], lastTrain] : null,
    testRange: testDates.length ? [testDates[0], testDates[testDates.length - 1]] : null,
    rulesTried: RULE_GRID.length,
    rulesEligible: scored.length,
    rows,
    anyHeldUp,
    summary,
  };
}

// ---------------------------------------------------------------------------------------------
// One scope (whole market, or health stocks only)

function analyzeScope(
  scope: ScopeResult["scope"],
  label: string,
  rows: Row[],
  sessions: string[],
  cache: NewsCacheFile,
  firstCoveredDate: string | null
): ScopeResult {
  const gap = rows.filter((r) => r.gap10);
  const forward = gap.filter((r) => r.pmVolume >= DOUBLES_PARAMS.minPmVolume);
  const newsMemo = new Map<string, NewsStatus>();
  const newsOf = (r: Row): NewsStatus => {
    const key = rowKey(r);
    let s = newsMemo.get(key);
    if (!s) {
      s = classifyNews(r, cache.lookups[key], firstCoveredDate);
      newsMemo.set(key, s);
    }
    return s;
  };

  // 1. Looking back from the winners.
  const topN = Math.round(gap.length * 0.1);
  const top10 = [...gap].sort((a, b) => b.hodFromOpenPct - a.hodFromOpenPct).slice(0, topN);
  const top10Floor = top10.length ? top10[top10.length - 1].hodFromOpenPct : null;
  const lookingBack: WinnerGroup[] = [
    winnerGroup(
      "hod50",
      "Ran +50% or more from the open",
      "Regular-session high at least +50% above the 9:30 open (any stock-day in the dataset).",
      rows.filter((r) => r.hodFromOpenPct >= 0.5)
    ),
    winnerGroup(
      "hod30",
      "Ran +30% or more from the open",
      "Regular-session high at least +30% above the 9:30 open (any stock-day in the dataset).",
      rows.filter((r) => r.hodFromOpenPct >= 0.3)
    ),
    winnerGroup(
      "top10",
      "Top 10% of gappers by run from the open",
      `The tenth of stocks that opened +10% or more with the biggest high above the open${
        top10Floor !== null ? ` (each ran at least ${pct1(top10Floor)})` : ""
      }.`,
      top10
    ),
    winnerGroup(
      "day100",
      "Up +100% or more on the day (vs the prior close)",
      "Regular-session high at least +100% above the PRIOR CLOSE. A stock that did the whole move before 9:30 is in this group even if it fell after the open.",
      rows.filter((r) => r.dayHighPct >= 1)
    ),
    winnerGroup(
      "hod50gap",
      "Gappers that ran +50% or more from the open",
      `The +50% runners that were in the forward sample: opened +10% or more with at least ${DOUBLES_PARAMS.minPmVolume.toLocaleString("en-US")} pre-market shares. Not one of the four winner definitions; it shows what the runners a pre-market scanner could see had done.`,
      forward.filter((r) => r.hodFromOpenPct >= 0.5)
    ),
  ];

  // 2. Looking forward from the double.
  const forwardAll = outcomeStats("fwd-all", "All gappers in the forward sample", forward);
  const forwardByPmHigh = bucketize(forward, (r) => r.pmHighPct, "hi");
  const forwardByPmLast = bucketize(forward, (r) => r.pmLastPct, "last");
  const forwardByBodyHigh = bucketize(forward, (r) => r.pmBodyHighPct, "body");

  // 3. Held or faded before the open.
  const held = [heldOrFaded(forward, DOUBLES_PARAMS.bigPmMove), heldOrFaded(forward, DOUBLES_PARAMS.double)];

  // 4. News or no news.
  const newsRows = forward.filter((r) => (r.pmHighPct ?? -1) >= DOUBLES_PARAMS.newsMinPmHigh);
  const status = (r: Row) => newsOf(r).status;
  const found = newsRows.filter((r) => status(r) === "found");
  const none = newsRows.filter((r) => status(r) === "none");
  const isDouble = (r: Row) => (r.pmHighPct ?? -1) >= DOUBLES_PARAMS.double;
  const coveredDates = sessions.filter((d) => firstCoveredDate !== null && d >= firstCoveredDate);
  const news: NewsSplit = {
    minPmHigh: DOUBLES_PARAMS.newsMinPmHigh,
    feedStart: cache.feedStart,
    firstCoveredDate,
    lastCoveredDate: coveredDates.length ? coveredDates[coveredDates.length - 1] : null,
    eligible: newsRows.length,
    beforeFeed: newsRows.filter((r) => status(r) === "before-feed").length,
    notLookedUp: newsRows.filter((r) => status(r) === "not-looked-up").length,
    found: outcomeStats("news-found", "Headline found in Alpaca's feed", found),
    none: outcomeStats("news-none", "None found", none),
    doublesFound: outcomeStats("news-dbl-found", "Doubles only: headline found in Alpaca's feed", found.filter(isDouble)),
    doublesNone: outcomeStats("news-dbl-none", "Doubles only: none found", none.filter(isDouble)),
    noneButHeadlineLaterThatDay: none.filter((r) => newsOf(r).laterSameDay).length,
    noneButUnrelatedItems: none.filter((r) => newsOf(r).unrelatedOnly).length,
  };

  // 5. Out-of-sample check.
  const oos = outOfSample(forward, sessions, newsOf, firstCoveredDate);

  const recentDoubles: ExampleRow[] = forward
    .filter(isDouble)
    .sort((a, b) => (a.date === b.date ? a.symbol.localeCompare(b.symbol) : b.date.localeCompare(a.date)))
    .slice(0, 25)
    .map((r) => {
      const n = newsOf(r);
      return {
        date: r.date,
        symbol: r.symbol,
        name: r.name,
        pmHighPct: r.pmHighPct as number,
        pmLastPct: r.pmLastPct as number,
        pmHighMinute: r.pmHighMinute as number,
        pmVolume: r.pmVolume,
        hold: holdOf(r),
        headline: n.headline,
        news: n.status,
        gapPct: r.gapPct,
        hodFromOpenPct: r.hodFromOpenPct,
        lodFromOpenPct: r.lodFromOpenPct,
        closeFromOpenPct: r.closeFromOpenPct,
        minutesToHod: r.minutesToHod,
        pmHighExceeded: r.pmHighExceeded === true,
      };
    });

  const result: Omit<ScopeResult, "verdict"> = {
    scope,
    label,
    counts: {
      rows: rows.length,
      gap10: gap.length,
      run30: rows.filter((r) => r.run30).length,
      forward: forward.length,
      gap10ThinPm: gap.length - forward.length,
      symbols: new Set(rows.map((r) => r.symbol)).size,
    },
    lookingBack,
    forwardAll,
    forwardByPmHigh,
    forwardByPmLast,
    forwardByBodyHigh,
    heldOrFaded: held,
    news,
    outOfSample: oos,
    recentDoubles,
  };
  return { ...result, verdict: buildVerdict(result) };
}

// ---------------------------------------------------------------------------------------------
// Verdict (plain English, generated from the numbers so it can never disagree with the tables)

function buildVerdict(s: Omit<ScopeResult, "verdict">): Verdict {
  const group = (id: WinnerGroup["id"]) => s.lookingBack.find((g) => g.id === id) as WinnerGroup;
  const hod50 = group("hod50");
  const hod30 = group("hod30");
  const top10 = group("top10");
  const day100 = group("day100");
  const hod50gap = group("hod50gap");
  const who = s.scope === "health" ? "health stock-days" : "stock-days";
  const gappers = s.scope === "health" ? "health gappers" : "gappers";

  const d = hod50.sharePmHigh100 ?? 0;
  const back: VerdictItem = {
    question: "Do the big winners usually double in pre-market?",
    answer:
      d < 0.25
        ? "No. Most stocks that ran big from the open had not doubled before it."
        : d < 0.5
          ? "Not usually. Fewer than half of the stocks that ran big from the open had doubled before it."
          : "Yes, in this sample most stocks that ran big from the open had doubled before it.",
    tone: d < 0.25 ? "no" : d < 0.5 ? "mixed" : "yes",
    points: [
      `Of the ${hod50.n.toLocaleString("en-US")} ${who} whose high was at least +50% above the 9:30 open, ${pct0(hod50.sharePmHigh100)} had doubled pre-market (pre-market high at least +100% above the prior close) and ${pct0(hod50.sharePmHigh50)} had been up at least +50%.`,
      `The typical one had barely moved before the open: the median pre-market high was ${pct1(hod50.pmHigh.p50)}, and ${pct0(hod50.sharePmUnder10)} never traded +10% above the prior close pre-market (${pct0(hod50.shareNoPmTrades)} did not trade pre-market at all). Only ${pct0(hod50.shareGap10)} opened +10% or more above the prior close, so most were not on a gap list at 9:30.`,
      `Why it can look true from a pre-market scanner: of the ${hod50gap.n.toLocaleString("en-US")} +50% runners that were gapping at 9:30 with pre-market volume, ${pct0(hod50gap.sharePmHigh100)} had doubled pre-market and ${pct0(hod50gap.sharePmHigh50)} had been up at least +50%.${
        (hod50gap.sharePmHigh50 ?? 0) >= 0.5 && (hod50gap.sharePmHigh100 ?? 0) < 0.5
          ? " Among the runners a scanner shows, a big pre-market move is the norm. A double is not."
          : ""
      }`,
      `${
        Math.max(hod30.sharePmHigh100 ?? 0, top10.sharePmHigh100 ?? 0) < 0.5 ? "Other definitions of winner do not rescue it" : "Other definitions of winner"
      }: ${pct0(hod30.sharePmHigh100)} of the +30% runners (n=${hod30.n.toLocaleString("en-US")}) and ${pct0(top10.sharePmHigh100)} of the top tenth of gappers by run from the open (n=${top10.n.toLocaleString("en-US")}) had doubled pre-market.`,
      `Where the claim is ${(day100.sharePmHigh100 ?? 0) >= 0.6 ? "right" : (day100.sharePmHigh100 ?? 0) >= 0.4 ? "about half right" : "still mostly wrong"}: of the ${day100.n.toLocaleString("en-US")} ${who} whose regular-session high was at least +100% above the prior close, ${pct0(day100.sharePmHigh100)} had already doubled pre-market (${pct0(day100.sharePmLast100)} were still up +100% at the last pre-market price). That group is measured from yesterday's close, so a stock that did all of it before 9:30 counts as a winner even if it only fell after the open.`,
    ],
  };

  const dbl = s.forwardByPmHigh[s.forwardByPmHigh.length - 1];
  const low = s.forwardByPmHigh.find((b) => b.key === "hi-10");
  const all = s.forwardAll;
  const lift = dbl.shareHod50 !== null && all.shareHod50 ? dbl.shareHod50 / all.shareHod50 : null;
  const losing = (dbl.meanOpenToClose ?? 0) < 0 && (dbl.medianOpenToClose ?? 0) < 0;
  const moreRunners = lift !== null && lift >= 1.3;
  const forward: VerdictItem = {
    question: "Is a pre-market double a good buy at 9:30, or is the move already spent?",
    answer: losing
      ? moreRunners
        ? "Mostly spent. Doubles produced more big runners than other gappers, but buying them at the open lost money on average."
        : "Spent. Buying pre-market doubles at the open lost money on average and produced no more big runners than other gappers."
      : "Not clearly spent in this sample: buying pre-market doubles at the open did not lose on average. Check the sample size before relying on it.",
    tone: losing ? (moreRunners ? "mixed" : "no") : "yes",
    points: [
      `${dbl.n.toLocaleString("en-US")} ${gappers} had doubled pre-market. ${pct0(dbl.shareHod50)} of them later traded at least +50% above the open, against ${pct0(all.shareHod50)} of all ${gappers} (n=${all.n.toLocaleString("en-US")})${
        low ? ` and ${pct0(low.shareHod50)} of those up only +10% to +30% pre-market (n=${low.n.toLocaleString("en-US")})` : ""
      }. ${moreRunners ? "So the +50% runners did come disproportionately from the doubles." : "So doubles were not a richer source of +50% runners."}`,
      `But the typical double fell from the open: ${pct0(dbl.shareClosedAboveOpen === null ? null : 1 - dbl.shareClosedAboveOpen)} closed at or below it, the median open-to-close was ${pct1(dbl.medianOpenToClose)} (mean ${pct1(dbl.meanOpenToClose)}), and half were down ${dropPct(dbl.medianDrawdown)} or more from the open at some point (a quarter were down ${dropPct(dbl.p25Drawdown)} or more).`,
      `${pct0(dbl.sharePmHighNeverBeaten)} never traded above their pre-market high after 9:30. For most doubles the pre-market high was the high of the whole day.`,
      `Taking +50% whenever it traded there and selling at the close otherwise averaged ${pct1(dbl.meanSellAt50OrClose)} per trade before costs and slippage (all ${gappers}: ${pct1(all.meanSellAt50OrClose)}).`,
    ],
  };

  const also: string[] = [];
  const count = (v: number) => v.toLocaleString("en-US");
  const big = s.heldOrFaded[0];
  const heldRow = big.byLocation[0];
  const fadedRow = big.byLocation[2];
  const more50 = (a: OutcomeStats, b: OutcomeStats) => (a.shareHod50 ?? 0) - (b.shareHod50 ?? 0);
  const betterMedian = (a: OutcomeStats, b: OutcomeStats) => (a.medianOpenToClose ?? 0) - (b.medianOpenToClose ?? 0);
  const heldRead = heldRow.small
    ? "There are too few held rows to say more."
    : more50(heldRow, fadedRow) > 0.05 && betterMedian(heldRow, fadedRow) > 0.02
      ? "In this sample, holding near the high looked better on both counts."
      : more50(heldRow, fadedRow) > 0.05
        ? "Held stocks produced more +50% runners but no better a typical result."
        : "Still sitting near the pre-market high at 9:30 was not a better sign.";
  also.push(
    `Held or faded (pre-market high ${pctLabel(big.minPmHigh)} or more): the ${count(heldRow.n)} still in the top 10% of their pre-market range at 9:30 reached +50% from the open ${pct0(heldRow.shareHod50)} of the time, with a median open-to-close of ${pct1(heldRow.medianOpenToClose)}; the ${count(fadedRow.n)} that had given back more than a third of the range: ${pct0(fadedRow.shareHod50)} and ${pct1(fadedRow.medianOpenToClose)}. ${heldRead}`
  );
  const dblHeld = s.heldOrFaded[1].byPrice[0];
  const dblFaded = s.heldOrFaded[1].byPrice[2];
  also.push(
    `Doubles only, measured in price: the ${count(dblHeld.n)} whose last pre-market price was within 10% of the pre-market high reached +50% from the open ${pct0(dblHeld.shareHod50)} of the time, against ${pct0(dblFaded.shareHod50)} for the ${count(dblFaded.n)} that were more than a third below it. Median open-to-close: ${pct1(dblHeld.medianOpenToClose)} against ${pct1(dblFaded.medianOpenToClose)}.${
      dblHeld.small || dblFaded.small
        ? " Too few rows to rely on."
        : more50(dblHeld, dblFaded) > 0.05 && betterMedian(dblHeld, dblFaded) <= 0.02
          ? " More runners among the ones that held, but the typical one still lost about as much."
          : ""
    }`
  );
  const early = big.byTiming[0];
  const late = big.byTiming[2];
  also.push(
    `Timing of the pre-market high (${pctLabel(big.minPmHigh)} or more): made in the last 30 minutes before the open (n=${count(late.n)}), ${pct0(late.shareHod50)} reached +50% from the open and the median open-to-close was ${pct1(late.medianOpenToClose)}; made before 07:00 ET (n=${count(early.n)}), ${pct0(early.shareHod50)} and ${pct1(early.medianOpenToClose)}.${
      late.small || early.small
        ? " Too few rows to rely on."
        : more50(late, early) > 0.03 && betterMedian(late, early) < -0.02
          ? " A late pre-market high meant a hotter open: more runners, and a worse typical result."
          : ""
    }`
  );
  const n = s.news;
  if (n.found.n + n.none.n > 0) {
    const noneWorse =
      betterMedian(n.none, n.found) < -0.02 && (n.none.shareClosedAboveOpen ?? 0) < (n.found.shareClosedAboveOpen ?? 0) - 0.03;
    const coverage = n.found.n / (n.found.n + n.none.n);
    also.push(
      `News (pre-market high ${pctLabel(n.minPmHigh)} or more, ${n.firstCoveredDate} onward): headline found in Alpaca's feed (n=${count(n.found.n)}), ${pct0(n.found.shareHod50)} reached +50% from the open, ${pct0(n.found.shareClosedAboveOpen)} closed above it, median open-to-close ${pct1(n.found.medianOpenToClose)}; none found (n=${count(n.none.n)}), ${pct0(n.none.shareHod50)}, ${pct0(n.none.shareClosedAboveOpen)} and ${pct1(n.none.medianOpenToClose)}. ${
        n.found.small || n.none.small
          ? "Too few rows to compare."
          : noneWorse
            ? "The moves with no headline did worse in this sample, in line with the rule."
            : "No sign here that the moves without a headline did worse."
      } ${
        coverage < 0.5
          ? `Alpaca's feed had a headline for only ${pct0(coverage)} of these stock-days, so "none found" mostly means "not in this feed" and this cannot settle the rule.`
          : `Alpaca's feed had a headline for ${pct0(coverage)} of these stock-days; it is still incomplete, so treat "none found" as "not in this feed".`
      }`
    );
  } else {
    also.push("News: no lookups were available for this run, so the headline split is empty.");
  }
  const oos = s.outOfSample;
  const oosBase = oos.rows.find((r) => r.id === "baseline");
  const oosDouble = oos.rows.find((r) => r.id === "double");
  const oosLast = oos.summary[oos.summary.length - 1];
  also.push(
    `Out of sample, ${oosLast.charAt(0).toLowerCase()}${oosLast.slice(1)}${
      oosBase && oosDouble
        ? ` On the later ${oos.testSessions} sessions the pre-market doubles averaged ${pct1(oosDouble.test.meanOpenToClose)} from open to close (median ${pct1(oosDouble.test.medianOpenToClose)}, n=${count(oosDouble.test.n)}), against ${pct1(oosBase.test.meanOpenToClose)} for all ${gappers} (n=${count(oosBase.test.n)}).`
        : ""
    }`
  );

  const smallSamples: string[] = [];
  const flag = (where: string, list: { label: string; n: number; small: boolean }[]) => {
    for (const b of list) if (b.small) smallSamples.push(`${where}: ${b.label} (n=${b.n})`);
  };
  flag("Looking back", s.lookingBack);
  flag("Forward, by pre-market high", s.forwardByPmHigh);
  flag("Forward, by last pre-market price", s.forwardByPmLast);
  for (const h of s.heldOrFaded) {
    const where = `Held or faded, pre-market high ${pctLabel(h.minPmHigh)}+`;
    flag(where, h.byLocation);
    flag(where, h.byPrice);
    flag(where, h.byTiming);
  }
  flag("News", [n.found, n.none, n.doublesFound, n.doublesNone]);
  for (const r of s.outOfSample.rows) {
    if (r.train.small) smallSamples.push(`Out of sample, earlier sessions: ${r.label} (n=${r.train.n})`);
    if (r.test.small) smallSamples.push(`Out of sample, later sessions: ${r.label} (n=${r.test.n})`);
  }

  return { back, forward, also, smallSamples };
}

// ---------------------------------------------------------------------------------------------
// Entry points

export async function runDoublesStudy(options: { offline?: boolean; log?: Log } = {}): Promise<DoublesStudy> {
  const log = options.log ?? (() => {});
  const file = await loadCandidates();
  if (!file) throw new Error("No candidate file. Run `node scripts/market-minutes.mjs` first.");
  const { rows: days, datesCovered, datesMissing, dropped } = await loadCandidateDays();
  if (days.length === 0) throw new Error("No minute data yet. Run `node scripts/market-minutes.mjs` first.");
  if (datesMissing > 0) log(`WARNING: ${datesMissing} sessions have no minute file yet; results cover ${datesCovered.length} sessions only.`);
  const rows = days.map(toRow);
  log(`rows: ${rows.length} stock-days over ${datesCovered.length} sessions (${datesCovered[0]} to ${datesCovered[datesCovered.length - 1]})`);

  const forward = rows.filter((r) => r.gap10 && r.pmVolume >= DOUBLES_PARAMS.minPmVolume);
  const newsRows = forward.filter((r) => (r.pmHighPct ?? -1) >= DOUBLES_PARAMS.newsMinPmHigh);
  const requestsBefore = requestCount();
  const { cache, firstCoveredDate } = await ensureNews(newsRows, file.tradingDates, options.offline ?? false, log);
  const newsRequests = requestCount() - requestsBefore;

  // Half days (13:00 ET close): the shared session metrics still count trades until 16:00 as
  // regular session. Detect them by how little volume trades after 13:00 (under 10% of the
  // 09:30–16:00 total; an ordinary day is around 30%) so the page can say which days these are.
  const volumeByDay = new Map<string, { morning: number; afternoon: number }>();
  for (const d of days) {
    const v = volumeByDay.get(d.candidate.date) ?? { morning: 0, afternoon: 0 };
    for (const b of d.bars) {
      if (b.m >= OPEN_M && b.m < 13 * 60) v.morning += b.v;
      else if (b.m >= 13 * 60 && b.m < CLOSE_M) v.afternoon += b.v;
    }
    volumeByDay.set(d.candidate.date, v);
  }
  const halfDays = [...volumeByDay.entries()]
    .filter(([, v]) => v.morning + v.afternoon > 0 && v.afternoon / (v.morning + v.afternoon) < 0.1)
    .map(([date]) => date)
    .sort();

  const study: DoublesStudy = {
    version: 1,
    builtAt: new Date().toISOString(),
    candidatesBuiltAt: file.builtAt,
    dateRange: {
      first: datesCovered[0],
      last: datesCovered[datesCovered.length - 1],
      sessions: datesCovered.length,
      sessionsMissing: datesMissing,
    },
    dropped,
    params: DOUBLES_PARAMS,
    dataNotes: {
      pmDoublesByHigh: rows.filter((r) => (r.pmHighPct ?? -1) >= 1).length,
      pmDoublesOnlyByWick: rows.filter((r) => (r.pmHighPct ?? -1) >= 1 && (r.pmBodyHighPct ?? -1) < 1).length,
      hod50: rows.filter((r) => r.hodFromOpenPct >= 0.5).length,
      hod50OnlyByWick: rows.filter((r) => r.hodFromOpenPct >= 0.5 && r.bodyHodFromOpenPct < 0.5).length,
      gap10UnderTenByMinuteOpen: rows.filter((r) => r.gap10 && r.gapPct < 0.1).length,
      halfDays,
    },
    newsRequests,
    market: analyzeScope("market", "Whole market", rows, datesCovered, cache, firstCoveredDate),
    health: analyzeScope(
      "health",
      "Health stocks only (Health Technology + Health Services)",
      rows.filter((r) => r.health),
      datesCovered,
      cache,
      firstCoveredDate
    ),
  };
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(RESULT_PATH, JSON.stringify(study, null, 1), "utf-8");
  return study;
}

/** The built result, or null if the script has not been run yet. Small file; safe at request time. */
export async function readDoublesStudy(): Promise<DoublesStudy | null> {
  try {
    const study = JSON.parse(await fs.readFile(RESULT_PATH, "utf-8")) as DoublesStudy;
    return study.version === 1 ? study : null;
  } catch {
    return null;
  }
}
