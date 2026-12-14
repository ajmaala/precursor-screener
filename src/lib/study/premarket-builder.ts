import { promises as fs } from "fs";
import path from "path";
import { gunzipSync, gzipSync } from "zlib";
import { readCache, writeCache } from "@/lib/data/cache";
import {
  alpacaRequestCount,
  fetchBarsMany,
  fetchNewsRange,
  fetchTradingCalendar,
  type CalendarDay,
  type RawBar,
} from "@/lib/data/alpaca-history";
import { scanMarket } from "@/lib/data/tradingview";
import type { MarketRow } from "@/types/market";
import {
  EXIT_RULES,
  PATH5_MARKS,
  PATH_MARKS,
  PULLBACK_SWING,
  type DayShape,
  type DayStructure,
  type DaySummary,
  type ExitRuleId,
  type GapperRow,
  type StudyFile,
  type StudyParams,
} from "./premarket-types";
import { computeOpening, OPEN_MINUTES, OPENING_MARKS, simulateExits, type MinuteBar } from "./premarket-opening";
import { buildBacktestReport } from "./premarket-forecast";
import {
  collectNews,
  etMinutes,
  etToIso,
  hhmmToMinutes,
  mentionsCompany,
  nyToday,
  tagsFor,
  type SymbolNews,
} from "./premarket-util";

/**
 * Incremental builder for the pre-market gapper study. Heavy (~35–65 Alpaca requests per
 * trading day), so it never runs on page load: the rebuild route starts it in the background, each
 * finished day is cached under data/cache (past days never change), and the aggregated study
 * file is rewritten after every day so the page fills in as it goes.
 *
 * Per trading day D (prior trading day P):
 *  1. Universe = every current US common stock on TradingView (NASDAQ/NYSE/AMEX). Survivorship
 *     bias: names delisted since D are missing.
 *  2. Coarse screen with 30-min SIP bars from P's last half hour to 09:29 ET on D: approximate
 *     prior close >= $0.50, PM high or last PM print >= +8% (loose; exact check later) and PM
 *     volume >= the floor.
 *  3. Exact prior close from P's SIP daily bar; 1-min SIP bars 04:00 ET → close on D; the
 *     exact filter (+10%, volume floor) and all intraday metrics come from 1-min bars.
 *  4. News flag: market-wide Alpaca news from P's close to 09:30 ET on D (items tagging more
 *     than `maxSymbolsPerNewsItem` tickers dropped as roundups). A gapper "has news" when one of
 *     its overnight headlines names the company or ticker (Alpaca reuses symbols across
 *     exchanges, e.g. Swedish "SOLT" news tagged to a US ticker).
 */

export const STUDY_PARAMS: StudyParams = {
  version: "v3",
  minGapPct: 0.1,
  minPmVolume: 50_000,
  minPrice: 0.5,
  maxSymbolsPerNewsItem: 5,
  lookbackDays: 60,
};

const BUILD_CONCURRENCY = 2;
const SUMMARY_KEY = `pmstudy-${STUDY_PARAMS.version}-summary`;
const dayKey = (date: string) => `pmstudy-${STUDY_PARAMS.version}-day-${date}`;

interface DayResult {
  summary: DaySummary;
  gappers: GapperRow[];
}

/** Gapper fields computed from bars alone (no listing / news). */
type IntradayPart = Omit<
  GapperRow,
  | "date"
  | "symbol"
  | "companyName"
  | "sector"
  | "marketCap"
  | "floatShares"
  | "hasNews"
  | "headline"
  | "headlineTime"
  | "headlineUrl"
  | "source"
  | "tags"
  | "newsCount"
  | "spyGapPct"
>;

function dayStructure(rth: MinuteBar[], open: number, hodIdx: number): DayStructure {
  const minute = (i: number) => rth[i].m - OPEN_MINUTES;
  // First swing high: the running high at the first PULLBACK_SWING retrace from it.
  let runIdx = 0;
  let peakIdx: number | null = null;
  for (let i = 0; i < rth.length; i++) {
    if (rth[i].h > rth[runIdx].h) runIdx = i;
    else if (rth[runIdx].h > open && rth[i].l <= rth[runIdx].h * (1 - PULLBACK_SWING)) {
      peakIdx = runIdx;
      break;
    }
  }
  // Max pullback before the HOD (for "straight up").
  let maxDd = 0;
  let hi = -Infinity;
  for (let i = 0; i <= hodIdx; i++) {
    hi = Math.max(hi, rth[i].h);
    maxDd = Math.min(maxDd, rth[i].l / hi - 1);
  }
  const hodMin = minute(hodIdx);

  let structure: Omit<DayStructure, "shape">;
  if (peakIdx === null) {
    structure = {
      firstPeakMin: hodMin,
      firstPeakPct: rth[hodIdx].h / open - 1,
      pullbackLowMin: null,
      pullbackFromPeakPct: null,
      pullbackLowPct: null,
      exceededFirstPeak: false,
    };
  } else {
    const peak = rth[peakIdx].h;
    let lowIdx = peakIdx + 1;
    let exceeded = false;
    for (let i = peakIdx + 1; i < rth.length; i++) {
      if (rth[i].h > peak) {
        exceeded = true;
        break;
      }
      if (rth[i].l < rth[lowIdx].l) lowIdx = i;
    }
    const low = rth[Math.min(lowIdx, rth.length - 1)].l;
    structure = {
      firstPeakMin: minute(peakIdx),
      firstPeakPct: peak / open - 1,
      pullbackLowMin: minute(Math.min(lowIdx, rth.length - 1)),
      pullbackFromPeakPct: low / peak - 1,
      pullbackLowPct: low / open - 1,
      exceededFirstPeak: exceeded,
    };
  }
  let shape: DayShape = "other";
  if (hodMin < 10) shape = "early-peak-fade";
  else if (peakIdx !== null && structure.firstPeakMin <= 30 && structure.exceededFirstPeak) shape = "push-dip-higher";
  else if (maxDd > -PULLBACK_SWING) shape = "straight-up";
  return { ...structure, shape };
}

/** Breakout above the 09:30–09:50 high: buy-stop at that high (or the bar open if it gaps over). */
function orb20(rth: MinuteBar[], open: number): GapperRow["orb20"] {
  const cutoff = OPEN_MINUTES + 20;
  const range = rth.filter((b) => b.m < cutoff);
  if (range.length === 0) return null;
  const orHigh = Math.max(...range.map((b) => b.h));
  for (let i = range.length; i < rth.length; i++) {
    if (rth[i].h > orHigh) {
      const entry = Math.max(orHigh, rth[i].o);
      return {
        entryMinute: rth[i].m - OPEN_MINUTES,
        entryPct: entry / open - 1,
        exits: simulateExits(rth, i, entry, rth[i].m),
      };
    }
  }
  return null;
}

/**
 * Applies the gapper filter to one symbol's 1-min bars and computes every bar-derived field.
 * Null when it doesn't qualify.
 */
function computeIntraday(
  date: string,
  prevClose: number,
  bars: RawBar[],
  closeMinutes: number,
  avgDailyVolume20: number | null
): IntradayPart | null {
  const pm: RawBar[] = [];
  const rthRaw: RawBar[] = [];
  const rth: MinuteBar[] = [];
  let firstPmMin: number | null = null;
  for (const b of bars) {
    const m = etMinutes(b.t, date);
    if (m >= 4 * 60 && m < OPEN_MINUTES) {
      pm.push(b);
      firstPmMin ??= m;
    } else if (m >= OPEN_MINUTES && m < closeMinutes) {
      rthRaw.push(b);
      rth.push({ m, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    }
  }
  if (pm.length === 0 || rth.length === 0) return null;

  let pmHighBar = pm[0];
  let pmVolume = 0;
  for (const b of pm) {
    pmVolume += b.v;
    if (b.h > pmHighBar.h) pmHighBar = b;
  }
  const pmLast = pm[pm.length - 1].c;
  const minGap = 1 + STUDY_PARAMS.minGapPct;
  if (pmVolume < STUDY_PARAMS.minPmVolume) return null;
  if (pmHighBar.h < prevClose * minGap && pmLast < prevClose * minGap) return null;
  const pmMinutes = OPEN_MINUTES - (firstPmMin ?? 240);

  const open = rth[0].o;
  let hodIdx = 0;
  for (let i = 1; i < rth.length; i++) if (rth[i].h > rth[hodIdx].h) hodIdx = i;
  const hodBar = rthRaw[hodIdx];
  let lowBeforeHod = Infinity;
  for (let i = 0; i <= hodIdx; i++) lowBeforeHod = Math.min(lowBeforeHod, rth[i].l);
  const close = rth[rth.length - 1].c;
  const rthVolume = rth.reduce((s, b) => s + b.v, 0);
  const rthLow = Math.min(...rth.map((b) => b.l));

  // Paths: last close of a bar that started before each mark, and the running high so far.
  // Marks past an early (13:00) close carry the closing values.
  const pathAt = (marks: number[]) => {
    const pct: number[] = [];
    const high: number[] = [];
    let j = 0;
    let lastClose = open;
    let runHigh = open;
    for (const mark of marks) {
      while (j < rth.length && rth[j].m < mark) {
        lastClose = rth[j].c;
        runHigh = Math.max(runHigh, rth[j].h);
        j++;
      }
      pct.push(lastClose / open - 1);
      high.push(runHigh / open - 1);
    }
    return { pct, high };
  };
  const path = pathAt(PATH_MARKS.map((m) => m.minutes));
  const path5 = pathAt(PATH5_MARKS);

  const fromOpen = simulateExits(rth, 0, open, OPEN_MINUTES);
  const exits = {} as Record<ExitRuleId, number>;
  for (const r of EXIT_RULES) exits[r.id] = fromOpen[r.id] ?? 0;

  return {
    prevClose,
    pmHigh: pmHighBar.h,
    pmHighTime: pmHighBar.t,
    pmLast,
    pmVolume,
    pmMinutes,
    open,
    rthHigh: hodBar.h,
    hodTime: hodBar.t,
    minutesToHod: rth[hodIdx].m - OPEN_MINUTES,
    lowBeforeHod,
    close,
    rthVolume,
    gapPct: open / prevClose - 1,
    pmHighPct: pmHighBar.h / prevClose - 1,
    pmLastPct: pmLast / prevClose - 1,
    hodFromClosePct: hodBar.h / prevClose - 1,
    hodFromOpenPct: hodBar.h / open - 1,
    hodInPremarket: pmHighBar.h > hodBar.h,
    drawdownBeforeHodPct: lowBeforeHod / open - 1,
    lowFromOpenPct: rthLow / open - 1,
    closeVsOpenPct: close / open - 1,
    fadeFromHodPct: close / hodBar.h - 1,
    closedAboveOpen: close > open,
    avgDailyVolume20,
    pmVolumeRatio: avgDailyVolume20 ? pmVolume / avgDailyVolume20 : null,
    pmCloseLocation: pmLast / pmHighBar.h,
    pathPct: path.pct,
    pathHodPct: path.high,
    path5: path5.pct,
    path5High: path5.high,
    exits,
    opening: OPENING_MARKS.map((mark) =>
      computeOpening(rth, mark, pmHighBar.h, pmVolume, pmMinutes, avgDailyVolume20, true)
    ),
    orb20: orb20(rth, open),
    structure: dayStructure(rth, open, hodIdx),
  };
}

/** Mean daily volume of the 20 sessions before D, from SIP daily bars. */
async function avgVolume20(symbols: string[], prevDate: string): Promise<Map<string, number>> {
  const start = new Date(Date.parse(`${prevDate}T00:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
  const daily = await fetchBarsMany(symbols, "1Day", start, prevDate);
  const out = new Map<string, number>();
  for (const [sym, bars] of daily) {
    const last = bars.filter((b) => b.t.slice(0, 10) <= prevDate).slice(-20);
    if (last.length >= 5) out.set(sym, last.reduce((s, b) => s + b.v, 0) / last.length);
  }
  return out;
}

// Current US common-stock universe from TradingView, fetched once per build.
let universeMemo: { at: number; rows: Promise<MarketRow[]> } | null = null;
function getUniverse(): Promise<MarketRow[]> {
  if (!universeMemo || Date.now() - universeMemo.at > 3_600_000) {
    const rows = scanMarket({ sortBy: "market_cap_basic", sortOrder: "desc", limit: 10_000 });
    universeMemo = { at: Date.now(), rows };
    rows.catch(() => (universeMemo = null));
  }
  return universeMemo.rows;
}

interface NewsInfo {
  headline: string;
  headlineTime: string;
  headlineUrl: string;
  source: string;
  tags: string[];
  newsCount: number;
}

/**
 * Builds one trading day. `v2` = the same day from the previous (news-only) builder: its
 * matched headlines are reused so the market-wide news doesn't have to be re-downloaded.
 */
async function buildDay(day: CalendarDay, prev: CalendarDay, v2: { summary: { newsItems: number; newsSymbols: number }; gappers: (NewsInfo & { symbol: string })[] } | null): Promise<DayResult> {
  const D = day.date;
  const universe = await getUniverse();
  const listing = new Map(universe.map((r) => [r.symbol, r] as const));
  const symbols = universe.map((r) => r.symbol);

  // 1. News (or the v2 day's matched headlines).
  let newsItems = 0;
  let newsSymbols = 0;
  let bySymbol: Map<string, SymbolNews> | null = null;
  const v2News = new Map<string, NewsInfo>();
  if (v2) {
    newsItems = v2.summary.newsItems;
    newsSymbols = v2.summary.newsSymbols;
    for (const g of v2.gappers) v2News.set(g.symbol, g);
  } else {
    const news = await fetchNewsRange(etToIso(prev.date, prev.close), etToIso(D, "09:30"));
    bySymbol = collectNews(news, STUDY_PARAMS.maxSymbolsPerNewsItem);
    newsItems = news.length;
    newsSymbols = bySymbol.size;
  }

  // 2. Coarse screen on 30-min bars: P's last half hour (≈ prior close) + D's pre-market.
  const prevCloseMin = hhmmToMinutes(prev.close);
  const lastHalf = `${String(Math.floor((prevCloseMin - 30) / 60)).padStart(2, "0")}:${String((prevCloseMin - 30) % 60).padStart(2, "0")}`;
  const coarse = await fetchBarsMany(symbols, "30Min", etToIso(prev.date, lastHalf), etToIso(D, "09:29"));
  const candidates: string[] = [];
  for (const [sym, bars] of coarse) {
    let approxClose: number | null = null;
    let vol = 0;
    let high = 0;
    let last: number | null = null;
    for (const b of bars) {
      const onPrev = etMinutes(b.t, prev.date);
      if (b.t < etToIso(prev.date, prev.close) && onPrev < prevCloseMin) approxClose = b.c;
      const m = etMinutes(b.t, D);
      if (m >= 240 && m < OPEN_MINUTES) {
        vol += b.v;
        high = Math.max(high, b.h);
        last = b.c;
      }
    }
    if (approxClose === null || last === null || approxClose < STUDY_PARAMS.minPrice * 0.9) continue;
    if (vol >= STUDY_PARAMS.minPmVolume && (high >= approxClose * 1.08 || last >= approxClose * 1.08)) {
      candidates.push(sym);
    }
  }

  // 3. Exact prior close (+ SPY backdrop), 1-min bars, 20-day volume.
  const daily = await fetchBarsMany(["SPY", ...candidates.filter((s) => s !== "SPY")], "1Day", prev.date, D);
  const spyBars = daily.get("SPY") ?? [];
  const spyPrev = spyBars.find((b) => b.t.slice(0, 10) === prev.date);
  const spyDay = spyBars.find((b) => b.t.slice(0, 10) === D);
  const spyGapPct = spyPrev && spyDay ? spyDay.o / spyPrev.c - 1 : null;

  const gappers: GapperRow[] = [];
  let droppedUnrelated = 0;
  if (candidates.length > 0) {
    const closeMinutes = hhmmToMinutes(day.close);
    const minute = await fetchBarsMany(candidates, "1Min", etToIso(D, "04:00"), etToIso(D, day.close), 50);
    const avgVol = await avgVolume20(candidates, prev.date);
    for (const sym of candidates) {
      const pcBar = (daily.get(sym) ?? []).find((b) => b.t.slice(0, 10) === prev.date);
      if (!pcBar || pcBar.c < STUDY_PARAMS.minPrice) continue;
      const intraday = computeIntraday(D, pcBar.c, minute.get(sym) ?? [], closeMinutes, avgVol.get(sym) ?? null);
      if (!intraday) continue;
      const lst = listing.get(sym)!;

      let info: NewsInfo | null = v2News.get(sym) ?? null;
      if (bySymbol) {
        const items = bySymbol.get(sym)?.items ?? [];
        const relevant = items.filter((n) => mentionsCompany(n, sym, lst.name));
        if (items.length > 0 && relevant.length === 0) droppedUnrelated++;
        if (relevant.length > 0) {
          info = {
            headline: relevant[0].headline,
            headlineTime: relevant[0].created_at,
            headlineUrl: relevant[0].url,
            source: relevant[0].source,
            tags: [...new Set(relevant.flatMap((n) => tagsFor(n.headline)))],
            newsCount: relevant.length,
          };
        }
      }
      gappers.push({
        date: D,
        symbol: sym,
        companyName: lst.name,
        sector: lst.sector,
        marketCap: lst.marketCap,
        floatShares: lst.floatShares,
        hasNews: info !== null,
        headline: info?.headline ?? "",
        headlineTime: info?.headlineTime ?? "",
        headlineUrl: info?.headlineUrl ?? "",
        source: info?.source ?? "",
        tags: info?.tags ?? [],
        newsCount: info?.newsCount ?? 0,
        spyGapPct,
        ...intraday,
      });
    }
  }
  gappers.sort((a, b) => b.gapPct - a.gapPct);

  return {
    summary: {
      date: D,
      newsItems,
      newsSymbols,
      universe: symbols.length,
      candidates: candidates.length,
      gappers: gappers.length,
      newsGappers: gappers.filter((g) => g.hasNews).length,
      droppedUnrelated,
      spyGapPct,
    },
    gappers,
  };
}

// ---------- orchestration ----------

export interface BuildStatus {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  daysTotal: number;
  daysDone: number;
  daysFromCache: number;
  currentDay: string | null;
  requests: number;
  error: string | null;
}

// Kept on globalThis so dev-server hot reloads don't lose track of a running build.
const g = globalThis as unknown as { __pmStudyStatus?: BuildStatus };
function status(): BuildStatus {
  g.__pmStudyStatus ??= {
    running: false,
    startedAt: null,
    finishedAt: null,
    daysTotal: 0,
    daysDone: 0,
    daysFromCache: 0,
    currentDay: null,
    requests: 0,
    error: null,
  };
  return g.__pmStudyStatus;
}

export function getBuildStatus(): BuildStatus {
  return { ...status() };
}

// Parsed study kept in memory until the file changes (it is ~20 MB of JSON).
const studyMemo = globalThis as unknown as { __pmStudyMemo?: { path: string; mtimeMs: number; file: StudyFile } };

// Committed, gzipped copy of the last finished build. The live summary lives in data/cache, which
// is not committed, so a deployed site (or a fresh clone) reads this snapshot instead.
const SNAPSHOT_PATH = path.join(process.cwd(), "data", `premarket-study-${STUDY_PARAMS.version}.json.gz`);

async function readStudyFrom(file: string, parse: (buf: Buffer) => StudyFile): Promise<StudyFile | null> {
  try {
    const { mtimeMs } = await fs.stat(file);
    const hit = studyMemo.__pmStudyMemo;
    if (hit && hit.path === file && hit.mtimeMs === mtimeMs) return hit.file;
    const parsed = parse(await fs.readFile(file));
    studyMemo.__pmStudyMemo = { path: file, mtimeMs, file: parsed };
    return parsed;
  } catch {
    return null;
  }
}

export async function readStudy(): Promise<StudyFile | null> {
  const live = path.join(process.cwd(), "data", "cache", `${SUMMARY_KEY}.json`);
  return (
    (await readStudyFrom(live, (b) => JSON.parse(b.toString("utf-8")) as StudyFile)) ??
    (await readStudyFrom(SNAPSHOT_PATH, (b) => JSON.parse(gunzipSync(b).toString("utf-8")) as StudyFile))
  );
}

async function writeStudy(results: DayResult[], requests: number, final = false): Promise<void> {
  const sorted = [...results].sort((a, b) => b.summary.date.localeCompare(a.summary.date));
  const gappers = sorted.flatMap((r) => r.gappers);
  const file: StudyFile = {
    builtAt: new Date().toISOString(),
    params: STUDY_PARAMS,
    days: sorted.map((r) => r.summary),
    gappers,
    requests,
    // The walk-forward backtest refits per test day; only run it once all days are in.
    backtest: final ? await buildBacktestReport(gappers) : null,
  };
  await writeCache(SUMMARY_KEY, file);
  // Refresh the committed snapshot once a build completes, so commit + push publishes it.
  if (final && !process.env.VERCEL) {
    await fs.writeFile(SNAPSHOT_PATH, gzipSync(Buffer.from(JSON.stringify(file)), { level: 9 }));
  }
}

async function runBuild(lookbackDays: number, oldestFirst = false): Promise<void> {
  const st = status();
  const startCount = alpacaRequestCount();
  const today = nyToday();
  const from = new Date(Date.now() - Math.ceil(lookbackDays * 1.6 + 10) * 86_400_000).toISOString().slice(0, 10);
  const calendar = (await fetchTradingCalendar(from, today)).filter((d) => d.date < today);
  // Need one extra day at the front for the prior close.
  const window = calendar.slice(-(lookbackDays + 1));
  const targets = oldestFirst ? window.slice(1) : window.slice(1).reverse(); // default: most recent first
  st.daysTotal = targets.length;

  const prevOf = new Map(window.slice(1).map((d, i) => [d.date, window[i]] as const));
  const results: DayResult[] = [];
  // Two days in flight: requests are latency-bound (~1 s each), so one serial worker only
  // reaches ~50/min. The shared throttle caps the total at ~90/min.
  const queue = [...targets];
  const failed: string[] = [];
  async function worker() {
    for (let day = queue.shift(); day; day = queue.shift()) {
      st.currentDay = day.date;
      let result = await readCache<DayResult>(dayKey(day.date));
      if (result) {
        st.daysFromCache++;
      } else {
        try {
          const v2 = await readCache<Parameters<typeof buildDay>[2]>(`pmstudy-v2-day-${day.date}`);
          result = await buildDay(day, prevOf.get(day.date)!, v2);
          await writeCache(dayKey(day.date), result);
        } catch (err) {
          // One bad day (e.g. a run of 429s) shouldn't sink the build; it's retried next run.
          console.error(`[premarket-study] ${day.date} failed:`, err);
          failed.push(day.date);
          st.error = `Failed days (retried on the next rebuild): ${failed.join(", ")}`;
          continue;
        }
      }
      results.push(result);
      st.daysDone++;
      st.requests = alpacaRequestCount() - startCount;
      await writeStudy(results, st.requests);
    }
  }
  await Promise.all(Array.from({ length: BUILD_CONCURRENCY }, worker));
  await writeStudy(results, st.requests, true);
}

/**
 * Runs a build to completion in this process (used by scripts/build-premarket-study.mjs).
 * Safe alongside a dev-server build: finished days are cached, so each run skips days the
 * other already wrote. `oldestFirst` lets a second runner work from the other end.
 */
export async function runBuildNow(lookbackDays = STUDY_PARAMS.lookbackDays, oldestFirst = false): Promise<BuildStatus> {
  const st = status();
  Object.assign(st, { running: true, startedAt: new Date().toISOString(), daysDone: 0, daysFromCache: 0, error: null });
  try {
    await runBuild(lookbackDays, oldestFirst);
  } finally {
    st.running = false;
    st.finishedAt = new Date().toISOString();
  }
  return { ...st };
}

/** Starts a background build unless one is already running. Returns the current status. */
export function startBuild(lookbackDays = STUDY_PARAMS.lookbackDays): BuildStatus {
  const st = status();
  if (st.running) return { ...st };
  Object.assign(st, {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    daysTotal: 0,
    daysDone: 0,
    daysFromCache: 0,
    currentDay: null,
    requests: 0,
    error: null,
  });
  runBuild(lookbackDays)
    .catch((err: unknown) => {
      console.error("[premarket-study] build failed:", err);
      st.error = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      st.running = false;
      st.currentDay = null;
      st.finishedAt = new Date().toISOString();
    });
  return { ...st };
}
