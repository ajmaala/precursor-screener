/**
 * Types and pure statistics for the pre-market news gapper study. No I/O here, so the page and
 * the client components can import it freely.
 */
import type { BacktestReport } from "./premarket-forecast";
import type { OpeningRead } from "./premarket-opening";

export interface GapperRow {
  date: string; // trading day D, YYYY-MM-DD
  symbol: string;
  companyName: string; // current TradingView listing
  sector: string; // TradingView sector (current listing)
  marketCap: number | null; // current, not as of D
  floatShares: number | null; // current float from TradingView, not as of D
  hasNews: boolean; // an overnight Alpaca headline names the company/ticker
  headline: string; // first such headline ("" without news)
  headlineTime: string; // ISO ("" without news)
  headlineUrl: string;
  source: string;
  tags: string[]; // union of catalyst tags across the matched overnight headlines
  newsCount: number;

  prevClose: number;
  pmHigh: number;
  pmHighTime: string; // ISO
  pmLast: number;
  pmVolume: number;
  pmMinutes: number; // minutes from the first pre-market bar to 09:30
  open: number;
  rthHigh: number;
  hodTime: string; // ISO, start of the 1-min bar that set the regular-session high
  minutesToHod: number; // from 09:30 ET
  lowBeforeHod: number;
  close: number;
  rthVolume: number;

  gapPct: number; // open vs prior close
  pmHighPct: number; // PM high vs prior close
  pmLastPct: number; // last PM print vs prior close
  hodFromClosePct: number; // regular-session HOD vs prior close
  hodFromOpenPct: number; // regular-session HOD vs open
  hodInPremarket: boolean; // PM high above the regular-session high
  drawdownBeforeHodPct: number; // lowest low from the open up to the HOD bar, vs open
  lowFromOpenPct: number; // regular-session low vs the open (worst drawdown for a 09:30 buyer)
  closeVsOpenPct: number;
  fadeFromHodPct: number; // close vs regular-session HOD (negative)
  closedAboveOpen: boolean;
  spyGapPct: number | null; // SPY open vs prior close on D (market backdrop)

  avgDailyVolume20: number | null; // mean SIP daily volume of the 20 sessions before D
  pmVolumeRatio: number | null; // pmVolume / avgDailyVolume20
  pmCloseLocation: number; // pmLast / pmHigh (1 = last pre-market print at the PM high)

  // Intraday path, aligned with PATH_MARKS: % from the 09:30 open at each mark (last 1-min
  // close before the mark; the last value is the close) and the running HOD % from the open.
  pathPct: number[];
  pathHodPct: number[];
  path5: number[]; // % from open at 09:35, 09:40, … 16:00 (78 values)
  path5High: number[]; // running high-of-day % from open at the same marks

  exits: Record<ExitRuleId, number>; // each exit rule for a buy at the 09:30 open
  opening: (OpeningRead | null)[]; // aligned with OPENING_MARKS
  orb20: { entryMinute: number; entryPct: number; exits: Record<ExitRuleId, number | null> } | null;
  structure: DayStructure;
}

/** First push / pullback structure (swing threshold PULLBACK_SWING from the running high). */
export interface DayStructure {
  firstPeakMin: number; // minute (from 09:30) of the first swing high
  firstPeakPct: number; // vs open
  pullbackLowMin: number | null; // low after the first peak, before it is exceeded
  pullbackFromPeakPct: number | null; // pullback low vs the first peak
  pullbackLowPct: number | null; // pullback low vs the open
  exceededFirstPeak: boolean;
  shape: DayShape;
}

export const PULLBACK_SWING = 0.08;

export type DayShape = "push-dip-higher" | "straight-up" | "early-peak-fade" | "other";
export const SHAPE_LABELS: Record<DayShape, string> = {
  "push-dip-higher": "Early push (peak by 10:00), dip ≥ 8%, later higher high",
  "straight-up": "Straight up: no 8% pullback before the HOD (HOD after 09:40)",
  "early-peak-fade": "Peaks in the first 10 min and fades",
  other: "Other",
};

export type ExitRuleId =
  | "t1000"
  | "t1100"
  | "t1150"
  | "t1200"
  | "close"
  | "tp20sl10"
  | "tp20sl20"
  | "tp50sl10"
  | "tp50sl20";

/** Exit rules simulated on 1-min bars for a long entry (at the open or a later mark). */
export const EXIT_RULES: { id: ExitRuleId; label: string; tp?: number; sl?: number; atMinutes?: number }[] = [
  { id: "t1000", label: "Sell at 10:00", atMinutes: 600 },
  { id: "t1100", label: "Sell at 11:00", atMinutes: 660 },
  { id: "t1150", label: "Sell at 11:50", atMinutes: 710 },
  { id: "t1200", label: "Sell at 12:00", atMinutes: 720 },
  { id: "close", label: "Sell at the close" },
  { id: "tp20sl10", label: "Take +20% / stop −10%", tp: 0.2, sl: 0.1 },
  { id: "tp20sl20", label: "Take +20% / stop −20%", tp: 0.2, sl: 0.2 },
  { id: "tp50sl10", label: "Take +50% / stop −10%", tp: 0.5, sl: 0.1 },
  { id: "tp50sl20", label: "Take +50% / stop −20%", tp: 0.5, sl: 0.2 },
];

/** Marks (ET, minutes after midnight) for the normalized intraday path; 960 = the close. */
export const PATH_MARKS: { label: string; minutes: number }[] = [
  { label: "09:35", minutes: 575 },
  { label: "09:45", minutes: 585 },
  { label: "10:00", minutes: 600 },
  { label: "10:30", minutes: 630 },
  { label: "11:00", minutes: 660 },
  { label: "12:00", minutes: 720 },
  { label: "13:00", minutes: 780 },
  { label: "14:00", minutes: 840 },
  { label: "15:00", minutes: 900 },
  { label: "16:00", minutes: 960 },
];

/** 5-min marks 09:35 … 16:00 (minutes after midnight ET). */
export const PATH5_MARKS: number[] = Array.from({ length: 78 }, (_, i) => 575 + i * 5);

export interface DaySummary {
  date: string;
  newsItems: number;
  newsSymbols: number; // symbols mentioned in overnight news (after the roundup filter)
  universe: number; // current US common stocks screened (TradingView list)
  candidates: number; // passed the coarse 30-min pre-market screen
  gappers: number; // all qualifying gappers (news + no news)
  newsGappers: number;
  droppedUnrelated: number; // news-tagged gappers whose headlines never name the company/ticker
  spyGapPct: number | null;
}

export interface StudyParams {
  version: string;
  minGapPct: number;
  minPmVolume: number;
  minPrice: number;
  maxSymbolsPerNewsItem: number;
  lookbackDays: number;
}

export interface StudyFile {
  builtAt: string;
  params: StudyParams;
  days: DaySummary[]; // most recent first
  gappers: GapperRow[]; // most recent first
  requests: number;
  backtest: BacktestReport | null;
}

// ---------- statistics ----------

/** Linear-interpolated quantile, q in [0, 1]. */
export function quantile(values: number[], q: number): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

export const median = (values: number[]) => quantile(values, 0.5);

export function share(rows: GapperRow[], pred: (r: GapperRow) => boolean): number | null {
  return rows.length === 0 ? null : rows.filter(pred).length / rows.length;
}

export const TIME_BUCKETS: { label: string; test: (r: GapperRow) => boolean }[] = [
  { label: "HOD in pre-market", test: (r) => r.hodInPremarket },
  { label: "0–5 min", test: (r) => !r.hodInPremarket && r.minutesToHod < 5 },
  { label: "5–15 min", test: (r) => !r.hodInPremarket && r.minutesToHod >= 5 && r.minutesToHod < 15 },
  { label: "15–30 min", test: (r) => !r.hodInPremarket && r.minutesToHod >= 15 && r.minutesToHod < 30 },
  { label: "30–60 min", test: (r) => !r.hodInPremarket && r.minutesToHod >= 30 && r.minutesToHod < 60 },
  { label: "60–120 min", test: (r) => !r.hodInPremarket && r.minutesToHod >= 60 && r.minutesToHod < 120 },
  { label: "120+ min", test: (r) => !r.hodInPremarket && r.minutesToHod >= 120 },
];

export interface TimeBucketCount {
  label: string;
  count: number;
  pct: number;
}

export function timeDistribution(rows: GapperRow[]): TimeBucketCount[] {
  return TIME_BUCKETS.map((b) => {
    const count = rows.filter(b.test).length;
    return { label: b.label, count, pct: rows.length ? count / rows.length : 0 };
  });
}

export interface GroupStats {
  n: number;
  medianMinutesToHod: number | null;
  hodFirst30Share: number | null; // regular-session HOD within 30 min AND above the PM high
  hodPremarketShare: number | null;
  medianHodFromOpen: number | null;
  p75HodFromOpen: number | null;
  medianHodFromClose: number | null;
  p75HodFromClose: number | null;
  medianGap: number | null;
  medianDrawdown: number | null;
  closedAboveOpenShare: number | null;
  medianCloseVsOpen: number | null;
  medianFade: number | null;
}

export function groupStats(rows: GapperRow[]): GroupStats {
  return {
    n: rows.length,
    medianMinutesToHod: median(rows.map((r) => r.minutesToHod)),
    hodFirst30Share: share(rows, (r) => !r.hodInPremarket && r.minutesToHod < 30),
    hodPremarketShare: share(rows, (r) => r.hodInPremarket),
    medianHodFromOpen: median(rows.map((r) => r.hodFromOpenPct)),
    p75HodFromOpen: quantile(rows.map((r) => r.hodFromOpenPct), 0.75),
    medianHodFromClose: median(rows.map((r) => r.hodFromClosePct)),
    p75HodFromClose: quantile(rows.map((r) => r.hodFromClosePct), 0.75),
    medianGap: median(rows.map((r) => r.gapPct)),
    medianDrawdown: median(rows.map((r) => r.drawdownBeforeHodPct)),
    closedAboveOpenShare: share(rows, (r) => r.closedAboveOpen),
    medianCloseVsOpen: median(rows.map((r) => r.closeVsOpenPct)),
    medianFade: median(rows.map((r) => r.fadeFromHodPct)),
  };
}

export const GAP_BUCKETS: { label: string; test: (r: GapperRow) => boolean }[] = [
  { label: "Open gap < 10% (faded before the bell)", test: (r) => r.gapPct < 0.1 },
  { label: "Open gap 10–20%", test: (r) => r.gapPct >= 0.1 && r.gapPct < 0.2 },
  { label: "Open gap 20–50%", test: (r) => r.gapPct >= 0.2 && r.gapPct < 0.5 },
  { label: "Open gap 50%+", test: (r) => r.gapPct >= 0.5 },
];

export const HEALTH_SECTORS = ["Health Technology", "Health Services"];
export const HEALTH_FILTER = "Health (all)";
export const isHealth = (r: GapperRow) => HEALTH_SECTORS.includes(r.sector);

export function bySector(rows: GapperRow[]): { sector: string; rows: GapperRow[] }[] {
  const map = new Map<string, GapperRow[]>();
  for (const r of rows) {
    const list = map.get(r.sector) ?? [];
    list.push(r);
    map.set(r.sector, list);
  }
  return [...map.entries()]
    .map(([sector, list]) => ({ sector, rows: list }))
    .sort((a, b) => b.rows.length - a.rows.length);
}

export const SEGMENTS: { label: string; test: (r: GapperRow) => boolean }[] = [
  { label: "Prior close < $5", test: (r) => r.prevClose < 5 },
  { label: "Prior close $5–20", test: (r) => r.prevClose >= 5 && r.prevClose < 20 },
  { label: "Prior close $20+", test: (r) => r.prevClose >= 20 },
  { label: "Market cap < $300M (current)", test: (r) => r.marketCap !== null && r.marketCap < 300e6 },
  { label: "Market cap $300M–2B (current)", test: (r) => r.marketCap !== null && r.marketCap >= 300e6 && r.marketCap < 2e9 },
  { label: "Market cap $2B+ (current)", test: (r) => r.marketCap !== null && r.marketCap >= 2e9 },
  { label: "SPY gapped ≥ ±1% that day", test: (r) => r.spyGapPct !== null && Math.abs(r.spyGapPct) >= 0.01 },
  { label: "SPY gap within ±1% (stock-specific days)", test: (r) => r.spyGapPct === null || Math.abs(r.spyGapPct) < 0.01 },
];

export const UNTAGGED = "Untagged";
export const NO_NEWS = "No matched news";

export function byTag(rows: GapperRow[]): { tag: string; rows: GapperRow[] }[] {
  const map = new Map<string, GapperRow[]>();
  for (const r of rows) {
    const tags = !r.hasNews ? [NO_NEWS] : r.tags.length ? r.tags : [UNTAGGED];
    for (const t of tags) {
      const list = map.get(t) ?? [];
      list.push(r);
      map.set(t, list);
    }
  }
  return [...map.entries()].map(([tag, list]) => ({ tag, rows: list })).sort((a, b) => b.rows.length - a.rows.length);
}

// ---------- table rows ----------

/** The columns the table needs (keeps the client payload small). */
export type GapperTableRow = Pick<
  GapperRow,
  | "date"
  | "symbol"
  | "companyName"
  | "sector"
  | "hasNews"
  | "headline"
  | "headlineTime"
  | "headlineUrl"
  | "tags"
  | "newsCount"
  | "gapPct"
  | "pmHighPct"
  | "pmHighTime"
  | "hodFromClosePct"
  | "hodFromOpenPct"
  | "hodTime"
  | "minutesToHod"
  | "hodInPremarket"
  | "closeVsOpenPct"
  | "lowFromOpenPct"
>;

export function toTableRow(r: GapperRow): GapperTableRow {
  return {
    date: r.date,
    symbol: r.symbol,
    companyName: r.companyName,
    sector: r.sector,
    hasNews: r.hasNews,
    headline: r.headline,
    headlineTime: r.headlineTime,
    headlineUrl: r.headlineUrl,
    tags: r.tags,
    newsCount: r.newsCount,
    gapPct: r.gapPct,
    pmHighPct: r.pmHighPct,
    pmHighTime: r.pmHighTime,
    hodFromClosePct: r.hodFromClosePct,
    hodFromOpenPct: r.hodFromOpenPct,
    hodTime: r.hodTime,
    minutesToHod: r.minutesToHod,
    hodInPremarket: r.hodInPremarket,
    closeVsOpenPct: r.closeVsOpenPct,
    lowFromOpenPct: r.lowFromOpenPct,
  };
}
