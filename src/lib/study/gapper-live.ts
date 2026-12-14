import { promises as fs } from "fs";
import path from "path";
import type { Exchange, MarketRow } from "@/types/market";
import { lookupSymbols } from "@/lib/data/tradingview";
import { getTickerNews } from "@/lib/news/ticker";
import { computeHeadlineSignal, type SignalLabel } from "@/lib/news/signal";
import {
  baseRates,
  busiestSession,
  decodeHistory,
  FALLBACK_CONFIG,
  HEALTH_FILTER,
  HEALTH_SECTORS,
  makeModel,
  MIN_PM_VOLUME,
  type BaseRates,
  type BusiestSession,
  type GapperBacktestFile,
  type GapperDay,
  type GapperFeatures,
  type GapperHistoryFile,
  type GapperModel,
  type ModelConfig,
  type Odds,
} from "./gapper-odds";

/**
 * Today's pre-market gappers with the odds model's read on each, and the same read for one
 * ticker (server only).
 *
 * Source: TradingView's scanner (same endpoint as src/lib/data/tradingview.ts, but with the
 * pre-market high/low and two timestamps that MarketRow does not carry). Quotes are 15 minutes
 * delayed without a login.
 *
 * What the scanner's fields mean depends on the time of day, so nothing here trusts the clock
 * alone. Two timestamps on each row say what the numbers belong to:
 *   - `premarket_time`: 04:00 ET of the day the pre-market fields are from. They are live
 *     during the pre-market, then stay frozen until the next pre-market starts.
 *   - `time`: 09:30 ET of the day the regular-session fields (open/high/low/close/change) are
 *     from. Until the delayed feed reaches today's open, they are still YESTERDAY's session.
 * The prior close is always premarket_close / (1 + premarket_change), which holds in every
 * state. The phase shown to the user comes from the Eastern clock plus those dates:
 *   premarket = the pre-market fields are today's and it is before 9:30
 *   open      = they are today's and it is 9:30-16:00; "since 9:30" numbers appear once the
 *               delayed feed has reached the open
 *   closed    = anything else (after 4pm, overnight, weekend, holiday): the most recent
 *               session's gappers and how they finished
 */

const SCAN_URL = "https://scanner.tradingview.com/america/scan";
const DATA_DIR = path.join(process.cwd(), "data");
const HISTORY_PATH = path.join(DATA_DIR, "gapper-history.json");
const BACKTEST_PATH = path.join(DATA_DIR, "gapper-odds-backtest.json");

export const LIVE_RULE = {
  minPremarketChangePct: 10, // TradingView's premarket_change is in percent
  minPremarketVolume: MIN_PM_VOLUME,
  minPrice: 0.5, // on the last pre-market price, the price a 9:30 buyer pays
  rows: 30,
  newsTopN: 12,
  delayMinutes: 15,
} as const;

const OPEN_M = 570;
const CLOSE_M = 960;
const PRE_START_M = 240;
const TABLE_TTL_MS = 60_000;
const NEWS_TTL_MS = 4 * 60_000;
const NEWS_CONCURRENCY = 3;
const NEWS_TIMEOUT_MS = 25_000;
const NEIGHBOURS_SHOWN = 8;

// ---------------------------------------------------------------------------------------------
// History, base rates and the model (read from the two small files; reloaded when they change)

export interface OddsData {
  builtAt: string;
  sample: GapperHistoryFile["sample"];
  days: GapperDay[];
  base: BaseRates;
  backtest: GapperBacktestFile | null;
  /** True when the backtest file was made from a different build of the history file. */
  backtestStale: boolean;
  config: ModelConfig;
  /**
   * When one session supplies NOTABLE_SESSION_SHARE or more of the whole file (a market-wide
   * gap day): that session, and the base rates without it, for the base-rate table.
   */
  crowded: { session: BusiestSession; without: BaseRates } | null;
  key: string;
}

const NOTABLE_SESSION_SHARE = 0.03;

let oddsMemo: { key: string; data: Promise<OddsData | null> } | null = null;
const models = new Map<string, GapperModel>();

/** Null when data/gapper-history.json has not been built (node scripts/gapper-odds.mjs). */
export async function loadOddsData(): Promise<OddsData | null> {
  const [h, b] = await Promise.all([fs.stat(HISTORY_PATH).catch(() => null), fs.stat(BACKTEST_PATH).catch(() => null)]);
  if (!h) return null;
  const key = `${h.mtimeMs}:${b?.mtimeMs ?? 0}`;
  if (oddsMemo?.key === key) return oddsMemo.data;
  const data = (async (): Promise<OddsData | null> => {
    try {
      const history = JSON.parse(await fs.readFile(HISTORY_PATH, "utf-8")) as GapperHistoryFile;
      const days = decodeHistory(history);
      let backtest: GapperBacktestFile | null = null;
      try {
        backtest = JSON.parse(await fs.readFile(BACKTEST_PATH, "utf-8")) as GapperBacktestFile;
      } catch {
        backtest = null;
      }
      const busiest = busiestSession(days);
      return {
        builtAt: history.builtAt,
        sample: history.sample,
        days,
        base: baseRates(days),
        backtest,
        backtestStale: backtest !== null && backtest.historyBuiltAt !== history.builtAt,
        config: backtest?.config ?? FALLBACK_CONFIG,
        crowded:
          busiest && busiest.share >= NOTABLE_SESSION_SHARE
            ? { session: busiest, without: baseRates(days.filter((d) => d.date !== busiest.date)) }
            : null,
        key,
      };
    } catch (err) {
      console.error("[gapper-live] could not read the gapper history:", err);
      return null;
    }
  })();
  oddsMemo = { key, data };
  models.clear();
  return data;
}

/**
 * The model for a session: fitted on every gapper-day BEFORE `sessionDate`, so replaying a past
 * session never lets a stock be its own neighbour.
 *
 * The live fit keeps EVERY session, including 2026-11-23, the market-wide gap day that supplies
 * 197 of the 4,202 gapper-days (the index opened up about 4.6%; 2.5% of that day's gappers
 * reached +20% against 25.6% on the other days). It was considered for removal and kept:
 *   - Nearest neighbours are local. That day's gappers are large floats on pre-market volume of
 *     about 5% of a normal day, far from the small-cap movers the list holds. Measured on the
 *     history itself, they fill 3.2% of all neighbour slots (less than their 4.7% share of the
 *     rows), and only 1.6% of gappers draw 30%+ of their neighbours from that day.
 *   - Removing it would lift every base rate by about a point (high >= +20%: 24.6% -> 25.6%),
 *     which flatters the numbers, and picking which days count is an opinion; the page is meant
 *     to report what happened.
 *   - If today is a market-wide gap day, those rows are exactly the right neighbours, and the
 *     only ones the history has.
 * The cost is the rare large, liquid candidate whose matches come mostly from that one day,
 * i.e. from one market outcome rather than fifty. `Odds.topSession` exposes that, and the table
 * and the ticker panel flag a candidate when one session supplies 30%+ of its matches. The
 * backtest reports its scores with and without the day (`dominant` in the backtest file).
 */
function modelFor(data: OddsData, sessionDate: string | null): { model: GapperModel; fittedBefore: string | null } {
  const last = data.days.length ? data.days[data.days.length - 1].date : "";
  const before = sessionDate !== null && sessionDate <= last ? sessionDate : null;
  const key = `${data.key}:${before ?? "all"}`;
  let model = models.get(key);
  if (!model) {
    model = makeModel(before ? data.days.filter((d) => d.date < before) : data.days, data.config);
    if (models.size > 8) models.clear();
    models.set(key, model);
  }
  return { model, fittedBefore: before };
}

// ---------------------------------------------------------------------------------------------
// Eastern time

export interface EasternClock {
  date: string; // YYYY-MM-DD
  minutes: number; // since midnight
  weekday: number; // 0 = Sunday
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clockFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  weekday: "short",
});

export function easternClock(at: Date): EasternClock {
  const parts = clockFormat.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
  };
}

/** The instant (ms) of `minutes` past midnight Eastern on `date`. */
function easternInstant(date: string, minutes: number): number {
  const midnightUtc = Date.parse(`${date}T00:00:00Z`);
  for (const offsetHours of [5, 4]) {
    const t = midnightUtc + (minutes + offsetHours * 60) * 60_000;
    const e = easternClock(new Date(t));
    if (e.date === date && e.minutes === minutes) return t;
  }
  return midnightUtc + (minutes + 5 * 60) * 60_000;
}

export type Phase = "premarket" | "open" | "closed";

/** The phase the clock alone suggests (weekdays only; it knows nothing about holidays). */
function phaseFromClock(clock: EasternClock): Phase {
  const weekday = clock.weekday >= 1 && clock.weekday <= 5;
  if (weekday && clock.minutes >= PRE_START_M && clock.minutes < OPEN_M) return "premarket";
  if (weekday && clock.minutes >= OPEN_M && clock.minutes < CLOSE_M) return "open";
  return "closed";
}

/** TradingView's own view of the exchange: used to catch early closes and holidays. */
const exchangeShut = (session: string | null) => session === "post_market" || session === "out_of_session";

// ---------------------------------------------------------------------------------------------
// The scan

const COLUMNS = [
  "name",
  "description",
  "exchange",
  "sector",
  "close",
  "change",
  "volume",
  "open",
  "high",
  "low",
  "premarket_close",
  "premarket_change",
  "premarket_volume",
  "premarket_high",
  "premarket_low",
  "premarket_time",
  "time",
  "average_volume_30d_calc",
  "average_volume_10d_calc",
  "relative_volume_10d_calc",
  "float_shares_outstanding",
  "market_cap_basic",
  "current_session",
] as const;

type Column = (typeof COLUMNS)[number];

type Filter = { left: string; operation: string; right: unknown };

const BASE_FILTERS: Filter[] = [
  { left: "type", operation: "equal", right: "stock" },
  { left: "subtype", operation: "in_range", right: ["common", "foreign-issuer"] },
  { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
];

interface ScanRow {
  symbol: string;
  name: string;
  exchange: Exchange;
  sector: string;
  close: number | null;
  change: number | null; // percent
  volume: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  pmClose: number | null; // last pre-market price
  pmChange: number | null; // percent vs the prior close
  pmVolume: number | null;
  pmHigh: number | null;
  pmLow: number | null;
  pmDate: string | null; // Eastern date the pre-market fields belong to
  barDate: string | null; // Eastern date the regular-session fields belong to
  avgVolume30d: number | null;
  avgVolume10d: number | null;
  relativeVolume: number | null;
  floatShares: number | null;
  marketCap: number | null;
  currentSession: string | null;
}

/** A row whose pre-market fields are all there. */
type PremarketRow = ScanRow & { pmClose: number; pmChange: number; pmVolume: number };

function hasPremarket(r: ScanRow): r is PremarketRow {
  return r.pmClose !== null && r.pmClose > 0 && r.pmChange !== null && r.pmChange > -100 && r.pmVolume !== null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toScanRow(d: unknown[]): ScanRow | null {
  const get = (c: Column) => d[COLUMNS.indexOf(c)];
  const symbol = get("name");
  if (typeof symbol !== "string") return null;
  const description = get("description");
  const sector = get("sector");
  const session = get("current_session");
  const dateOf = (seconds: number | null) => (seconds === null ? null : easternClock(new Date(seconds * 1000)).date);
  return {
    symbol,
    name: typeof description === "string" ? description : symbol,
    exchange: (get("exchange") as Exchange) ?? "NASDAQ",
    sector: typeof sector === "string" && sector ? sector : "Unknown",
    close: num(get("close")),
    change: num(get("change")),
    volume: num(get("volume")),
    open: num(get("open")),
    high: num(get("high")),
    low: num(get("low")),
    pmClose: num(get("premarket_close")),
    pmChange: num(get("premarket_change")),
    pmVolume: num(get("premarket_volume")),
    pmHigh: num(get("premarket_high")),
    pmLow: num(get("premarket_low")),
    pmDate: dateOf(num(get("premarket_time"))),
    barDate: dateOf(num(get("time"))),
    avgVolume30d: num(get("average_volume_30d_calc")),
    avgVolume10d: num(get("average_volume_10d_calc")),
    relativeVolume: num(get("relative_volume_10d_calc")),
    floatShares: num(get("float_shares_outstanding")),
    marketCap: num(get("market_cap_basic")),
    currentSession: typeof session === "string" ? session : null,
  };
}

async function scan(filters: Filter[], sortBy: string, limit: number): Promise<{ rows: ScanRow[]; total: number }> {
  const res = await fetch(SCAN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      columns: COLUMNS,
      filter: [...BASE_FILTERS, ...filters],
      sort: { sortBy, sortOrder: "desc" },
      range: [0, limit],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`TradingView scan failed: HTTP ${res.status}`);
  const json = (await res.json()) as { totalCount?: number; data?: { d: unknown[] }[] };
  const rows = (json.data ?? []).map((r) => toScanRow(r.d)).filter((r): r is ScanRow => r !== null);
  return { rows, total: typeof json.totalCount === "number" ? json.totalCount : rows.length };
}

async function scanGappers(sectorFilter: string | null): Promise<{ rows: PremarketRow[]; total: number }> {
  const filters: Filter[] = [
    { left: "premarket_change", operation: "greater", right: LIVE_RULE.minPremarketChangePct },
    { left: "premarket_volume", operation: "egreater", right: LIVE_RULE.minPremarketVolume },
    { left: "premarket_close", operation: "egreater", right: LIVE_RULE.minPrice },
  ];
  if (sectorFilter === HEALTH_FILTER) filters.push({ left: "sector", operation: "in_range", right: HEALTH_SECTORS });
  else if (sectorFilter) filters.push({ left: "sector", operation: "equal", right: sectorFilter });
  // Twice what is shown, so rows left over from an older pre-market can be dropped.
  const { rows, total } = await scan(filters, "premarket_change", LIVE_RULE.rows * 2);
  return { rows: rows.filter(hasPremarket), total };
}

const symbolMemo = new Map<string, { at: number; row: Promise<ScanRow | null> }>();

/** One symbol, one request, shared for a minute. Null when it is not a US common stock there. */
function scanSymbol(symbol: string): Promise<ScanRow | null> {
  const hit = symbolMemo.get(symbol);
  if (hit && Date.now() - hit.at < TABLE_TTL_MS) return hit.row;
  const row = scan([{ left: "name", operation: "in_range", right: [symbol] }], "name", 5).then(
    ({ rows }) => rows.find((r) => r.symbol === symbol) ?? null
  );
  symbolMemo.set(symbol, { at: Date.now(), row });
  row.catch(() => symbolMemo.delete(symbol));
  if (symbolMemo.size > 300) {
    const cutoff = Date.now() - TABLE_TTL_MS;
    for (const [k, v] of symbolMemo) if (v.at < cutoff) symbolMemo.delete(k);
  }
  return row;
}

// ---------------------------------------------------------------------------------------------
// From a scanner row to the model's inputs and odds

/** What the regular session has done, from the 9:30 open. Present once the feed has reached the open. */
export interface SinceOpen {
  open: number;
  openGapPct: number; // the actual open vs the prior close
  openVsPmLastPct: number | null; // how far the open was from the last pre-market price
  last: number;
  lastPct: number; // last (or closing) price vs the open
  highPct: number;
  lowPct: number;
}

export interface CandidateRow {
  symbol: string;
  name: string;
  sector: string;
  prevClose: number;
  pmPrice: number; // last pre-market price
  gapPct: number; // last pre-market price vs prior close
  pmHighPct: number; // pre-market high vs prior close
  pmFadePct: number; // last pre-market price vs the pre-market high (0 = at the high)
  pmVolume: number;
  avgVolume: number | null; // estimate of the 20-day average daily volume
  pmVolumeMultiple: number | null; // pmVolume / avgVolume
  floatShares: number | null;
  marketCap: number | null;
  odds: Odds | null;
  since: SinceOpen | null;
  newsChecked: boolean; // in the top `newsTopN` by pre-market gain
}

/**
 * TradingView has 10- and 30-day averages; the history uses 20 sessions. (avg10 + 3 x avg30) / 4
 * is the 20-day average exactly when days 11-20 and 21-30 traded the same volume, and close
 * otherwise. Once today's session is in the feed the averages include today's partial volume,
 * so it is taken back out first.
 */
function average20(row: ScanRow, sessionStarted: boolean): number | null {
  const strip = (avg: number | null, days: number) => {
    if (avg === null) return null;
    if (!sessionStarted || row.volume === null) return avg;
    const rest = (avg * days - row.volume) / (days - 1);
    return rest > 0 ? rest : null;
  };
  const a30 = strip(row.avgVolume30d, 30);
  const a10 = strip(row.avgVolume10d, 10);
  if (a30 !== null && a10 !== null) return (a10 + 3 * a30) / 4;
  return a30 ?? a10;
}

function sinceOpen(r: ScanRow, prevClose: number, sessionStarted: boolean): SinceOpen | null {
  if (!sessionStarted || r.open === null || !(r.open > 0) || r.close === null || r.high === null || r.low === null) return null;
  return {
    open: r.open,
    openGapPct: r.open / prevClose - 1,
    openVsPmLastPct: r.pmClose !== null && r.pmClose > 0 ? r.open / r.pmClose - 1 : null,
    last: r.close,
    lastPct: r.close / r.open - 1,
    highPct: r.high / r.open - 1,
    lowPct: r.low / r.open - 1,
  };
}

/**
 * `sessionStarted`: the row's regular-session fields are from the same day as its pre-market.
 * `model` null = inputs only, no odds.
 */
function toCandidate(r: PremarketRow, sessionStarted: boolean, model: GapperModel | null, newsChecked: boolean): CandidateRow {
  const gapPct = r.pmChange / 100;
  const prevClose = r.pmClose / (1 + gapPct);
  const pmHighPct = Math.max(gapPct, r.pmHigh !== null ? r.pmHigh / prevClose - 1 : gapPct);
  const pmLowPct = r.pmLow !== null ? Math.min(gapPct, r.pmLow / prevClose - 1) : null;
  const avgVolume = average20(r, sessionStarted);
  const features: GapperFeatures = {
    gapPct,
    pmHighPct,
    pmLowPct,
    pmVolume: r.pmVolume,
    avgVolume,
    prevClose,
    floatShares: r.floatShares,
    marketCap: r.marketCap,
    sector: r.sector,
  };
  return {
    symbol: r.symbol,
    name: r.name,
    sector: r.sector,
    prevClose,
    pmPrice: r.pmClose,
    gapPct,
    pmHighPct,
    pmFadePct: (1 + gapPct) / (1 + pmHighPct) - 1,
    pmVolume: r.pmVolume,
    avgVolume,
    pmVolumeMultiple: avgVolume ? r.pmVolume / avgVolume : null,
    floatShares: r.floatShares,
    marketCap: r.marketCap,
    odds: model ? model.predict(features, { keepNeighbours: NEIGHBOURS_SHOWN }) : null,
    since: sinceOpen(r, prevClose, sessionStarted),
    newsChecked,
  };
}

export interface ModelInfo {
  n: number; // gapper-days the neighbours are drawn from
  k: number;
  shrink: number;
  /** Set when a past session is being replayed: only gapper-days before this date were used. */
  fittedBefore: string | null;
}

function modelInfo(data: OddsData, fitted: { model: GapperModel; fittedBefore: string | null }): ModelInfo {
  return { n: fitted.model.n, k: Math.min(data.config.k, fitted.model.n), shrink: data.config.shrink, fittedBefore: fitted.fittedBefore };
}

// ---------------------------------------------------------------------------------------------
// The table

export interface NewsRead {
  status: "ok" | "failed";
  label: SignalLabel | null;
  warnings: string[]; // dilution / delisting / bankruptcy flags found in the headlines
  reasons: string[]; // what the scored headlines matched
  considered: number; // headlines from the last 14 days that were read
  /**
   * Items of any age the sources returned. Zero is suspicious: a failed source looks the same
   * as a source with nothing, so "Unexplained move" on zero items may just be a failed lookup.
   */
  found: number;
  /** The freshest headline that is not a market roundup. */
  headline: { headline: string; url: string; source: string; publishedAt: string; fresh: boolean } | null;
}

export interface CandidatesTable {
  phase: Phase;
  /** Eastern date of the session the rows belong to (null when there are no rows). */
  sessionDate: string | null;
  /** True when at least one row's regular-session numbers are from `sessionDate`. */
  sessionInFeed: boolean;
  fetchedAt: string; // ISO
  clock: EasternClock; // Eastern time when fetched
  sector: string | null;
  rows: CandidateRow[];
  matching: number; // how many stocks matched the scan before the row limit
  error: string | null;
  /** Null when the history file is missing. */
  model: ModelInfo | null;
}

export interface CandidatesResult {
  table: CandidatesTable;
  /** One promise per news-checked symbol. They never reject. */
  news: Record<string, Promise<NewsRead>>;
}

function mostCommon(values: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | null = null;
  for (const [v, c] of counts) if (best === null || c > (counts.get(best) ?? 0)) best = v;
  return best;
}

async function buildTable(sectorFilter: string | null): Promise<{ table: CandidatesTable; scanned: Map<string, PremarketRow> }> {
  const now = new Date();
  const clock = easternClock(now);
  const data = await loadOddsData();
  const empty = (error: string | null, phase: Phase): CandidatesTable => ({
    phase,
    sessionDate: null,
    sessionInFeed: false,
    fetchedAt: now.toISOString(),
    clock,
    sector: sectorFilter,
    rows: [],
    matching: 0,
    error,
    model: null,
  });

  let found: { rows: PremarketRow[]; total: number };
  try {
    found = await scanGappers(sectorFilter);
  } catch (err) {
    console.error("[gapper-live] scan failed:", err);
    return { table: empty(err instanceof Error ? err.message : "TradingView scan failed", phaseFromClock(clock)), scanned: new Map() };
  }

  // The session the table is about: the newest pre-market in the feed. Rows still carrying an
  // older pre-market (a stock that has not traded yet today) are dropped.
  const sessionDate = found.rows.reduce<string | null>((max, r) => (r.pmDate && (max === null || r.pmDate > max) ? r.pmDate : max), null);
  if (sessionDate === null) return { table: empty(null, phaseFromClock(clock)), scanned: new Map() };
  const ofSession = found.rows.filter((r) => r.pmDate === sessionDate);
  const current = ofSession.slice(0, LIVE_RULE.rows);

  let phase: Phase;
  if (sessionDate !== clock.date) phase = "closed";
  else if (clock.minutes < OPEN_M) phase = "premarket";
  else if (clock.minutes < CLOSE_M) phase = "open";
  else phase = "closed";
  // Early closes (1pm): the clock says "open" but the exchange says otherwise.
  if (phase === "open" && exchangeShut(mostCommon(current.map((r) => r.currentSession)))) phase = "closed";

  const fitted = data ? modelFor(data, phase === "closed" ? sessionDate : null) : null;
  const rows = current.map((r, i) => toCandidate(r, r.barDate === sessionDate, fitted?.model ?? null, i < LIVE_RULE.newsTopN));

  return {
    table: {
      phase,
      sessionDate,
      sessionInFeed: rows.some((r) => r.since !== null),
      fetchedAt: now.toISOString(),
      clock,
      sector: sectorFilter,
      rows,
      matching: Math.max(current.length, found.total - (found.rows.length - ofSession.length)),
      error: null,
      model: fitted && data ? modelInfo(data, fitted) : null,
    },
    scanned: new Map(current.map((r) => [r.symbol, r])),
  };
}

// ---------------------------------------------------------------------------------------------
// News read (top names only: each lookup hits six or seven sources)

/** Same test as news/signal.ts uses internally: market recaps that list many tickers. */
const ROUNDUP =
  /\b(?:top (?:premarket |midday |after-hours )?(?:gainers|losers|movers)|stocks moving|stocks to watch|movers? (?:and|&) shakers|biggest (?:gainers|losers|movers)|mid-day movers|premarket movers)\b/i;
const FRESH_MS = 30 * 3_600_000; // the window signal.ts treats as "explains today's move"

let newsRunning = 0;
const newsQueue: (() => void)[] = [];

/** Runs at most NEWS_CONCURRENCY tasks at once; a finished task hands its slot to the next waiter. */
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (newsRunning >= NEWS_CONCURRENCY) await new Promise<void>((resolve) => newsQueue.push(resolve));
  else newsRunning++;
  try {
    return await task();
  } finally {
    const next = newsQueue.shift();
    if (next) next();
    else newsRunning--;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const FAILED_NEWS: NewsRead = { status: "failed", label: null, warnings: [], reasons: [], considered: 0, found: 0, headline: null };
const newsMemo = new Map<string, { at: number; read: Promise<NewsRead> }>();

/**
 * `asOf` is "now" while the session is live. For a finished session it is that day's close, and
 * later headlines are ignored, so a weekend view reads the news the way Friday would have.
 */
function readNews(row: PremarketRow, asOf: number | null): Promise<NewsRead> {
  const key = `${row.symbol}:${asOf ?? "live"}`;
  const hit = newsMemo.get(key);
  if (hit && Date.now() - hit.at < NEWS_TTL_MS) return hit.read;
  const read = limited(async (): Promise<NewsRead> => {
    try {
      const all = await withTimeout(getTickerNews(row.symbol, 15), NEWS_TIMEOUT_MS);
      const at = asOf ?? Date.now();
      const news = all.filter((n) => new Date(n.publishedAt).getTime() <= at);
      const marketRow: MarketRow = {
        symbol: row.symbol,
        name: row.name,
        exchange: row.exchange,
        sector: row.sector,
        price: row.close ?? row.pmClose,
        changePct: row.change !== null ? row.change / 100 : 0,
        volume: row.volume ?? 0,
        relativeVolume: row.relativeVolume,
        avgVolume30d: row.avgVolume30d,
        marketCap: row.marketCap,
        premarketChangePct: row.pmChange / 100,
        floatShares: row.floatShares,
        premarketPrice: row.pmClose,
        premarketVolume: row.pmVolume,
      };
      const signal = computeHeadlineSignal(news, marketRow, at);
      const freshest = [...news]
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        .find((n) => !ROUNDUP.test(n.headline));
      return {
        status: "ok",
        label: signal.label,
        warnings: signal.warnings,
        reasons: [...new Set(signal.headlines.flatMap((h) => h.reasons))].slice(0, 4),
        considered: signal.considered,
        found: all.length,
        headline: freshest
          ? {
              headline: freshest.headline,
              url: freshest.url,
              source: freshest.source,
              publishedAt: freshest.publishedAt,
              fresh: at - new Date(freshest.publishedAt).getTime() <= FRESH_MS,
            }
          : null,
      };
    } catch (err) {
      console.error(`[gapper-live] news read failed for ${row.symbol}:`, err instanceof Error ? err.message : err);
      return FAILED_NEWS;
    }
  });
  newsMemo.set(key, { at: Date.now(), read });
  // A failed read should not be reused for four minutes.
  void read.then((r) => {
    if (r.status === "failed" && newsMemo.get(key)?.read === read) newsMemo.delete(key);
  });
  if (newsMemo.size > 400) {
    const cutoff = Date.now() - NEWS_TTL_MS;
    for (const [k, v] of newsMemo) if (v.at < cutoff) newsMemo.delete(k);
  }
  return read;
}

// ---------------------------------------------------------------------------------------------
// The table's entry point, cached ~60 s per sector filter so page refreshes are fast

const tableMemo = new Map<string, { at: number; result: Promise<CandidatesResult> }>();

/**
 * The current gappers table. `sector`: a TradingView sector name, "Health (all)", or null.
 * The table (scan + odds) resolves quickly; `news` holds one promise per news-checked symbol,
 * already running with limited concurrency, so a page can show the odds first and let the
 * news cells fill in.
 */
export function getCandidates(sector?: string | null): Promise<CandidatesResult> {
  const filter = sector || null;
  const key = filter ?? "";
  const hit = tableMemo.get(key);
  if (hit && Date.now() - hit.at < TABLE_TTL_MS) return hit.result;
  const result = (async (): Promise<CandidatesResult> => {
    const { table, scanned } = await buildTable(filter);
    const asOf = table.phase === "closed" && table.sessionDate ? easternInstant(table.sessionDate, CLOSE_M) : null;
    const news: Record<string, Promise<NewsRead>> = {};
    for (const row of table.rows) {
      const raw = scanned.get(row.symbol);
      if (row.newsChecked && raw) news[row.symbol] = readNews(raw, asOf);
    }
    return { table, news };
  })();
  tableMemo.set(key, { at: Date.now(), result });
  result.then(
    (r) => {
      // Don't hold on to a failed scan for a minute.
      if (r.table.error && tableMemo.get(key)?.result === result) tableMemo.delete(key);
    },
    () => tableMemo.delete(key)
  );
  if (tableMemo.size > 50) {
    const cutoff = Date.now() - TABLE_TTL_MS;
    for (const [k, v] of tableMemo) if (v.at < cutoff) tableMemo.delete(k);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// One ticker: is it gapping, and what does the model say (for the ticker page's panel)

export type TickerState =
  /** It has traded pre-market in the session and the feed has not reached that session's open. */
  | { kind: "premarket"; gapPct: number; pmVolume: number; pmPrice: number }
  /** Before the open, with no pre-market trades in the feed. */
  | { kind: "no-premarket" }
  /** The session's open is in the feed. The pre-market numbers are null if it had no pre-market trades. */
  | { kind: "opened"; openGapPct: number; open: number; pmGapPct: number | null; pmVolume: number | null }
  /** Nothing usable for the session. */
  | { kind: "none" };

export interface TickerRead {
  symbol: string;
  /** False when the scanner has no US common stock under this symbol, or the request failed. */
  found: boolean;
  error: string | null;
  fetchedAt: string;
  clock: EasternClock;
  phase: Phase;
  /** The session the read describes: today, or the most recent one when the market is closed. */
  sessionDate: string | null;
  isToday: boolean;
  state: TickerState;
  /**
   * The live rule: before the open, up at least +10% pre-market on 50k+ pre-market shares;
   * once the open is in the feed, opened at least +10% above the prior close.
   */
  gapping: boolean;
  /** Why a mover gets no odds (outside what the history covers) or is not counted as gapping. */
  note: string | null;
  /** Pre-market inputs, with odds when the stock is gapping and inside the history's range. */
  inputs: CandidateRow | null;
  /** False when the scanner had no pre-market high and the last pre-market price stands in for it. */
  pmHighKnown: boolean;
  since: SinceOpen | null;
  model: ModelInfo | null;
}

async function buildTickerRead(symbol: string): Promise<TickerRead> {
  const now = new Date();
  const clock = easternClock(now);
  const blank = (error: string | null): TickerRead => ({
    symbol,
    found: false,
    error,
    fetchedAt: now.toISOString(),
    clock,
    phase: phaseFromClock(clock),
    sessionDate: null,
    isToday: false,
    state: { kind: "none" },
    gapping: false,
    note: null,
    inputs: null,
    pmHighKnown: false,
    since: null,
    model: null,
  });

  let row: ScanRow | null;
  try {
    row = await scanSymbol(symbol);
  } catch (err) {
    console.error(`[gapper-live] scan failed for ${symbol}:`, err instanceof Error ? err.message : err);
    return blank(err instanceof Error ? err.message : "TradingView scan failed");
  }
  if (!row) return blank(null);

  // Which session do the row's numbers describe?
  const today = clock.date;
  const pmDate = hasPremarket(row) ? row.pmDate : null;
  let phase: Phase;
  let sessionDate: string | null;
  if (pmDate === today || row.barDate === today) {
    sessionDate = today;
    phase = clock.minutes < OPEN_M ? "premarket" : clock.minutes < CLOSE_M ? "open" : "closed";
    if (phase === "open" && exchangeShut(row.currentSession)) phase = "closed";
  } else if (phaseFromClock(clock) !== "closed" && !exchangeShut(row.currentSession)) {
    // A trading day by the clock, with nothing for today in the delayed feed yet.
    sessionDate = today;
    phase = phaseFromClock(clock);
  } else {
    phase = "closed";
    sessionDate = pmDate !== null && (row.barDate === null || pmDate > row.barDate) ? pmDate : row.barDate;
  }

  const pm = hasPremarket(row) && row.pmDate === sessionDate ? row : null;
  const sessionStarted = sessionDate !== null && row.barDate === sessionDate;
  const prevClose = pm
    ? pm.pmClose / (1 + pm.pmChange / 100)
    : sessionStarted && row.close !== null && row.change !== null && row.change > -100
      ? row.close / (1 + row.change / 100)
      : null;
  const since = prevClose !== null && prevClose > 0 ? sinceOpen(row, prevClose, sessionStarted) : null;

  const min = LIVE_RULE.minPremarketChangePct / 100;
  const floor = LIVE_RULE.minPremarketVolume.toLocaleString("en-US");
  let state: TickerState;
  let gapping = false;
  let insideSample = false;
  let note: string | null = null;
  if (since) {
    state = { kind: "opened", openGapPct: since.openGapPct, open: since.open, pmGapPct: pm ? pm.pmChange / 100 : null, pmVolume: pm ? pm.pmVolume : null };
    gapping = since.openGapPct >= min;
    if (gapping) {
      if (!pm || pm.pmVolume < LIVE_RULE.minPremarketVolume) {
        note = `It opened up on fewer than ${floor} pre-market shares. The history only covers gappers with ${floor} or more, so there are no odds for it.`;
      } else if (since.open < LIVE_RULE.minPrice) {
        note = `It opened under $${LIVE_RULE.minPrice.toFixed(2)}, below the cheapest stocks in the history, so there are no odds for it.`;
      } else insideSample = true;
    } else if (pm && pm.pmChange / 100 >= min && pm.pmVolume >= LIVE_RULE.minPremarketVolume) {
      note = "It was up 10%+ pre-market but opened lower than that. The history only has stocks that OPENED at least +10% up, so it has no counterpart there.";
    }
  } else if (pm) {
    const gapPct = pm.pmChange / 100;
    state = { kind: "premarket", gapPct, pmVolume: pm.pmVolume, pmPrice: pm.pmClose };
    gapping = gapPct >= min && pm.pmVolume >= LIVE_RULE.minPremarketVolume;
    if (gapping) {
      if (pm.pmClose < LIVE_RULE.minPrice) {
        note = `It trades under $${LIVE_RULE.minPrice.toFixed(2)}, below the cheapest stocks in the history, so there are no odds for it.`;
      } else insideSample = true;
    } else if (gapPct >= min) {
      note = `Under ${floor} pre-market shares so far, which is the floor for counting a stock as a gapper here.`;
    }
  } else {
    state = phase === "premarket" ? { kind: "no-premarket" } : { kind: "none" };
  }

  const data = await loadOddsData();
  const fitted = data && gapping && insideSample ? modelFor(data, phase === "closed" ? sessionDate : null) : null;
  return {
    symbol,
    found: true,
    error: null,
    fetchedAt: now.toISOString(),
    clock,
    phase,
    sessionDate,
    isToday: sessionDate === today,
    state,
    gapping,
    note,
    inputs: pm ? toCandidate(pm, sessionStarted, fitted?.model ?? null, false) : null,
    pmHighKnown: pm !== null && pm.pmHigh !== null,
    since,
    model: fitted && data ? modelInfo(data, fitted) : null,
  };
}

const tickerMemo = new Map<string, { at: number; read: Promise<TickerRead> }>();
/** Below this pre-market gain a stock cannot plausibly have opened +10% up, so no request is made. */
const PRECHECK_MIN_MOVE = 0.03;

/**
 * Could this stock be a gapper in the session the scanner is showing? Decided from the lookup
 * the ticker page has already made (memoized for a minute in tradingview.ts), so it costs no
 * request: it needs 50k+ pre-market shares and a pre-market gain of a few percent at least.
 * False when the lookup fails. Never rejects.
 */
export async function mayBeGapping(symbol: string): Promise<boolean> {
  const sym = symbol.trim().toUpperCase();
  try {
    const rows = await lookupSymbols([sym]);
    const row = rows.find((r) => r.symbol === sym);
    return (
      row !== undefined &&
      (row.premarketVolume ?? 0) >= LIVE_RULE.minPremarketVolume &&
      (row.premarketChangePct ?? 0) >= PRECHECK_MIN_MOVE
    );
  } catch {
    return false;
  }
}

/**
 * What the scanner and the odds model say about one symbol right now, for the ticker page.
 * Null when the stock cannot be a gapper (see mayBeGapping), so most tickers cost no request at
 * all. Otherwise one TradingView request, shared for a minute. Never rejects.
 */
export async function getTickerOdds(symbol: string): Promise<TickerRead | null> {
  const sym = symbol.trim().toUpperCase();
  if (!(await mayBeGapping(sym))) return null;
  const hit = tickerMemo.get(sym);
  if (hit && Date.now() - hit.at < TABLE_TTL_MS) return hit.read;
  const read = buildTickerRead(sym);
  tickerMemo.set(sym, { at: Date.now(), read });
  void read.then(
    (r) => {
      if (r.error && tickerMemo.get(sym)?.read === read) tickerMemo.delete(sym);
    },
    () => tickerMemo.delete(sym)
  );
  if (tickerMemo.size > 300) {
    const cutoff = Date.now() - TABLE_TTL_MS;
    for (const [k, v] of tickerMemo) if (v.at < cutoff) tickerMemo.delete(k);
  }
  return read;
}
