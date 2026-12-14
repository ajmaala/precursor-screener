import { promises as fs } from "fs";
import path from "path";
import { scanMarket } from "@/lib/data/tradingview";

/**
 * Shared market dataset for the intraday studies, so every analysis reads the SAME data and
 * nobody re-pulls it:
 *
 *   1. Candidates (data/cache/mkt-candidates-v1.json): every US stock-day in the lookback
 *      window that either GAPPED (open >= +10% vs the prior close; knowable at 9:30) or RAN
 *      (regular-session high >= +30% above the open; an outcome, only for describing winners),
 *      with a liquidity floor. Built from split-adjusted daily bars for the whole market.
 *   2. Minute bars (data/cache/mkt-min1-v1-YYYY-MM-DD.json): 1-minute SIP bars, 04:00–20:00
 *      ET, for each day's candidates. Minutes are stored as minutes since midnight Eastern.
 *
 * Built by `node scripts/market-minutes.mjs` (resumable; newest days first). Readers below.
 *
 * Known limits, to state wherever results are shown:
 *   - Survivorship: the universe is stocks listed today (TradingView scan); names that were
 *     delisted since are missing, which flatters results.
 *   - Daily bars are regular-session only, so a stock that spiked pre-market and gave it all
 *     back before the open (gap < +10%) is not a `gap10` candidate.
 *   - The day's total volume floor is not knowable at 9:30; filter on pre-market volume for
 *     anything presented as tradeable.
 *   - `marketCap` and `floatShares` are TODAY's values, not as of the event date.
 */

const CACHE_DIR = path.join(process.cwd(), "data", "cache");
const CANDIDATES_PATH = path.join(CACHE_DIR, "mkt-candidates-v1.json");
const minutePath = (date: string) => path.join(CACHE_DIR, `mkt-min1-v1-${date}.json`);

export const CANDIDATE_RULE = {
  minVolume: 300_000, // shares on the day, extended hours included
  minOpen: 0.5,
  minPrevClose: 0.2,
  gapMin: 0.1, // open / prevClose - 1
  runMin: 0.3, // high / open - 1
} as const;

export type CandidateReason = "gap10" | "run30";

export interface DayCandidate {
  date: string; // YYYY-MM-DD, Eastern trading date
  symbol: string;
  name: string;
  sector: string; // TradingView sector name ("Health Technology", "Finance", ...)
  exchange: string;
  marketCap: number | null; // USD, today's value
  floatShares: number | null; // today's value
  prevClose: number; // prior trading day's regular-session close (split-adjusted)
  open: number; // official regular-session open
  high: number;
  low: number;
  close: number;
  /** Shares on the day from the daily bar. It includes pre-market and after-hours trades. */
  volume: number;
  avgVol20: number | null; // mean daily volume over the 20 sessions before `date`
  gapPct: number; // open / prevClose - 1 (fraction)
  openToHighPct: number; // high / open - 1
  openToClosePct: number; // close / open - 1
  /** gap10 = knowable at the open; run30 = selected by outcome (never use to "predict"). */
  reasons: CandidateReason[];
}

export interface CandidateFile {
  builtAt: string;
  lookbackDays: number;
  tradingDates: string[]; // the study window, ascending
  symbolsScanned: number;
  rule: typeof CANDIDATE_RULE;
  candidates: DayCandidate[];
}

/** One 1-minute bar. `m` = minutes since midnight Eastern (570 = 09:30, 960 = 16:00). */
export interface MinuteBar {
  m: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const PRE_START_M = 240; // 04:00
export const OPEN_M = 570; // 09:30
export const CLOSE_M = 960; // 16:00

/**
 * Sessions that closed early, at 13:00 ET (the day after Thanksgiving and Christmas Eve).
 * Trades after that are after-hours and must not count toward the day's high, low or close.
 */
export const EARLY_CLOSES: Record<string, number> = {
  "2025-11-28": 780,
  "2025-12-24": 780,
  "2026-11-27": 780,
  "2026-12-24": 780,
};

/** The minute the regular session ended on `date` (960, or 780 on an early close). */
export function closeMinuteFor(date: string): number {
  return EARLY_CLOSES[date] ?? CLOSE_M;
}

// ---------------------------------------------------------------------------------------------
// Alpaca access (throttled, retries on 429/5xx). The account limit is 200 requests/minute and
// other jobs share it, so this process stays at `rpm` and backs off when told to.

let rpm = 100;
let nextSlot = 0;
let requests = 0;

export function setRequestsPerMinute(n: number) {
  rpm = Math.max(10, Math.min(190, n));
}
export function requestCount() {
  return requests;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function alpacaGet<T>(pathname: string, params: Record<string, string>): Promise<T> {
  const key = process.env.ALPACA_API_KEY_ID;
  const secret = process.env.ALPACA_API_SECRET_KEY;
  if (!key || !secret) throw new Error("ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY are not set.");
  const url = `https://data.alpaca.markets${pathname}?${new URLSearchParams(params).toString()}`;
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + 60_000 / rpm;
    if (at > now) await sleep(at - now);
    requests++;
    let res: Response;
    try {
      res = await fetch(url, { headers: { "APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret } });
    } catch (err) {
      if (attempt < 5) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw err;
    }
    if (res.status === 429 && attempt < 12) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const waitMs = Number.isFinite(reset) && reset > 0 ? reset * 1000 - Date.now() + 750 : 5000 * (attempt + 1);
      await sleep(Math.min(65_000, Math.max(1500, waitMs)));
      continue;
    }
    if (res.status >= 500 && attempt < 5) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`Alpaca ${pathname} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as T;
  }
}

interface RawBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

async function fetchBars(symbols: string[], params: Record<string, string>): Promise<Map<string, RawBar[]>> {
  const out = new Map<string, RawBar[]>();
  let pageToken: string | undefined;
  do {
    const query: Record<string, string> = {
      symbols: symbols.join(","),
      limit: "10000",
      adjustment: "split",
      feed: "sip",
      ...params,
    };
    if (pageToken) query.page_token = pageToken;
    const json = await alpacaGet<{ bars: Record<string, RawBar[]> | null; next_page_token: string | null }>(
      "/v2/stocks/bars",
      query
    );
    for (const [sym, bars] of Object.entries(json.bars ?? {})) {
      const list = out.get(sym);
      if (list) for (const b of bars) list.push(b);
      else out.set(sym, [...bars]);
    }
    pageToken = json.next_page_token ?? undefined;
  } while (pageToken);
  return out;
}

/** One unknown symbol can fail a whole multi-symbol request; bisect to isolate it. */
async function fetchBarsSafe(symbols: string[], params: Record<string, string>): Promise<Map<string, RawBar[]>> {
  try {
    return await fetchBars(symbols, params);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/HTTP 4\d\d/.test(message)) throw err;
    if (symbols.length === 1) return new Map();
    const mid = Math.ceil(symbols.length / 2);
    const [a, b] = await Promise.all([
      fetchBarsSafe(symbols.slice(0, mid), params),
      fetchBarsSafe(symbols.slice(mid), params),
    ]);
    for (const [k, v] of b) a.set(k, v);
    return a;
  }
}

async function pool<T>(items: T[], workers: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    })
  );
}

// ---------------------------------------------------------------------------------------------
// Time helpers

/** UTC offset of America/New_York on `date`, in minutes (-240 in summer, -300 in winter). */
export function etOffsetMinutes(date: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(`${date}T12:00:00Z`));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 8) % 24;
  return (hour - 12) * 60;
}

export function todayEastern(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

/** "09:50" style label for a minutes-since-midnight value. */
export function minuteLabel(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------
// Build: candidates from whole-market daily bars

interface UniverseSymbol {
  symbol: string;
  name: string;
  sector: string;
  exchange: string;
  marketCap: number | null;
  floatShares: number | null;
}

async function loadUniverse(): Promise<UniverseSymbol[]> {
  const rows = await scanMarket({ sortBy: "name", sortOrder: "asc", limit: 9000 });
  const seen = new Set<string>();
  const out: UniverseSymbol[] = [];
  for (const r of rows) {
    if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(r.symbol) || seen.has(r.symbol)) continue;
    seen.add(r.symbol);
    out.push({
      symbol: r.symbol,
      name: r.name,
      sector: r.sector,
      exchange: r.exchange,
      marketCap: r.marketCap,
      floatShares: r.floatShares,
    });
  }
  return out;
}

type Log = (message: string) => void;

export async function buildCandidates(lookbackDays: number, log: Log = () => {}): Promise<CandidateFile> {
  const universe = await loadUniverse();
  log(`universe: ${universe.length} US stocks`);
  const today = todayEastern();
  const start = new Date(Date.now() - Math.ceil((lookbackDays + 30) * 1.47 + 10) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const end = new Date(Date.now() - 20 * 60_000).toISOString(); // SIP needs > 15 minutes old
  const dailyParams = { timeframe: "1Day", start, end };

  // Trading calendar from SPY's bars: completed sessions only.
  const spy = (await fetchBars(["SPY"], dailyParams)).get("SPY") ?? [];
  const calendar = spy.map((b) => b.t.slice(0, 10)).filter((d) => d < today);
  const window = calendar.slice(-lookbackDays);
  const inWindow = new Set(window);
  const prevDate = new Map<string, string>();
  calendar.forEach((d, i) => {
    if (i > 0) prevDate.set(d, calendar[i - 1]);
  });

  const chunks: UniverseSymbol[][] = [];
  for (let i = 0; i < universe.length; i += 100) chunks.push(universe.slice(i, i + 100));
  const candidates: DayCandidate[] = [];
  let done = 0;

  await pool(chunks, 4, async (chunk) => {
    const bars = await fetchBarsSafe(
      chunk.map((u) => u.symbol),
      dailyParams
    );
    for (const u of chunk) {
      const list = bars.get(u.symbol);
      if (!list) continue;
      for (let i = 1; i < list.length; i++) {
        const b = list[i];
        const date = b.t.slice(0, 10);
        if (!inWindow.has(date)) continue;
        const p = list[i - 1];
        // The prior bar must be the prior SESSION, or the "gap" spans a halt/missing days.
        if (p.t.slice(0, 10) !== prevDate.get(date)) continue;
        if (b.v < CANDIDATE_RULE.minVolume || b.o < CANDIDATE_RULE.minOpen || p.c < CANDIDATE_RULE.minPrevClose) continue;
        const gapPct = b.o / p.c - 1;
        const openToHighPct = b.h / b.o - 1;
        const reasons: CandidateReason[] = [];
        if (gapPct >= CANDIDATE_RULE.gapMin) reasons.push("gap10");
        if (openToHighPct >= CANDIDATE_RULE.runMin) reasons.push("run30");
        if (reasons.length === 0) continue;
        if (gapPct > 9 || openToHighPct > 20) continue; // bad print / unadjusted corporate action
        const vols = list.slice(Math.max(0, i - 20), i).map((x) => x.v);
        candidates.push({
          date,
          symbol: u.symbol,
          name: u.name,
          sector: u.sector,
          exchange: u.exchange,
          marketCap: u.marketCap,
          floatShares: u.floatShares,
          prevClose: p.c,
          open: b.o,
          high: b.h,
          low: b.l,
          close: b.c,
          volume: b.v,
          avgVol20: vols.length >= 10 ? vols.reduce((a, x) => a + x, 0) / vols.length : null,
          gapPct,
          openToHighPct,
          openToClosePct: b.c / b.o - 1,
          reasons,
        });
      }
    }
    done++;
    if (done % 10 === 0 || done === chunks.length) {
      log(`daily bars: ${done}/${chunks.length} chunks, ${candidates.length} candidates, ${requests} requests`);
    }
  });

  candidates.sort((a, b) => (a.date === b.date ? a.symbol.localeCompare(b.symbol) : a.date.localeCompare(b.date)));
  const file: CandidateFile = {
    builtAt: new Date().toISOString(),
    lookbackDays,
    tradingDates: window,
    symbolsScanned: universe.length,
    rule: CANDIDATE_RULE,
    candidates,
  };
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.writeFile(CANDIDATES_PATH, JSON.stringify(file), "utf-8");
  return file;
}

// ---------------------------------------------------------------------------------------------
// Build: minute bars per day

interface MinuteDayFile {
  date: string;
  offsetMinutes: number;
  bars: Record<string, number[][]>; // symbol -> [m, o, h, l, c, v][]
}

async function readMinuteFile(date: string): Promise<MinuteDayFile | null> {
  try {
    return JSON.parse(await fs.readFile(minutePath(date), "utf-8")) as MinuteDayFile;
  } catch {
    return null;
  }
}

/** Fetches any symbols missing from the day's file. Returns how many symbols were fetched. */
export async function buildMinuteDay(date: string, symbols: string[]): Promise<number> {
  const existing = await readMinuteFile(date);
  const offset = etOffsetMinutes(date);
  const file: MinuteDayFile = existing ?? { date, offsetMinutes: offset, bars: {} };
  const missing = symbols.filter((s) => !(s in file.bars));
  if (missing.length === 0) return 0;

  const hh = String(Math.abs(offset) / 60).padStart(2, "0");
  const zone = `${offset < 0 ? "-" : "+"}${hh}:00`;
  const params = { timeframe: "1Min", start: `${date}T04:00:00${zone}`, end: `${date}T20:00:00${zone}` };
  for (let i = 0; i < missing.length; i += 25) {
    const chunk = missing.slice(i, i + 25);
    const got = await fetchBarsSafe(chunk, params);
    for (const sym of chunk) {
      file.bars[sym] = (got.get(sym) ?? []).map((b) => {
        const m = (((Math.round(Date.parse(b.t) / 60_000) + offset) % 1440) + 1440) % 1440;
        return [m, b.o, b.h, b.l, b.c, b.v];
      });
    }
  }
  await fs.writeFile(minutePath(date), JSON.stringify(file), "utf-8");
  return missing.length;
}

export async function buildAll(options: {
  lookbackDays?: number;
  refreshCandidates?: boolean;
  candidatesOnly?: boolean;
  log?: Log;
}): Promise<void> {
  const log = options.log ?? (() => {});
  const lookbackDays = options.lookbackDays ?? 250;
  let file = await loadCandidates();
  if (!file || options.refreshCandidates || file.lookbackDays < lookbackDays) {
    file = await buildCandidates(lookbackDays, log);
  } else {
    log(`candidates: reusing ${file.candidates.length} from ${file.builtAt}`);
  }
  if (options.candidatesOnly) return;

  const byDate = groupByDate(file.candidates);
  const dates = [...byDate.keys()].sort().reverse(); // newest first, so recent days are usable early
  let done = 0;
  await pool(dates, 3, async (date) => {
    const fetched = await buildMinuteDay(
      date,
      byDate.get(date)!.map((c) => c.symbol)
    );
    done++;
    if (fetched > 0 || done % 25 === 0 || done === dates.length) {
      log(`minutes: ${done}/${dates.length} days (${date}: ${fetched} symbols fetched), ${requests} requests`);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Readers

export function groupByDate(candidates: DayCandidate[]): Map<string, DayCandidate[]> {
  const byDate = new Map<string, DayCandidate[]>();
  for (const c of candidates) {
    const list = byDate.get(c.date);
    if (list) list.push(c);
    else byDate.set(c.date, [c]);
  }
  return byDate;
}

export async function loadCandidates(): Promise<CandidateFile | null> {
  try {
    return JSON.parse(await fs.readFile(CANDIDATES_PATH, "utf-8")) as CandidateFile;
  } catch {
    return null;
  }
}

/** Minute bars for one day, or null if that day hasn't been pulled yet. */
export async function loadMinuteDay(date: string): Promise<Map<string, MinuteBar[]> | null> {
  const file = await readMinuteFile(date);
  if (!file) return null;
  const out = new Map<string, MinuteBar[]>();
  for (const [sym, rows] of Object.entries(file.bars)) {
    out.set(
      sym,
      rows.map(([m, o, h, l, c, v]) => ({ m, o, h, l, c, v }))
    );
  }
  return out;
}

/** Dates (ascending) whose minute file exists. The pull runs newest-first, so this grows. */
export async function minuteDatesAvailable(): Promise<string[]> {
  const names = await fs.readdir(CACHE_DIR).catch(() => [] as string[]);
  return names
    .map((n) => n.match(/^mkt-min1-v1-(\d{4}-\d{2}-\d{2})\.json$/)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort();
}

export interface CandidateDay {
  candidate: DayCandidate;
  bars: MinuteBar[];
  session: SessionSummary;
}

/**
 * Every candidate-day that has usable minute data, with its session summary, oldest first.
 * This is the one call most analyses need. Days not pulled yet are skipped, so results cover
 * `datesCovered` only; report that count alongside any statistic.
 */
export async function loadCandidateDays(filter?: (c: DayCandidate) => boolean): Promise<{
  rows: CandidateDay[];
  datesCovered: string[];
  datesMissing: number;
  dropped: { noBars: number; thin: number; suspect: number };
}> {
  const file = await loadCandidates();
  if (!file) return { rows: [], datesCovered: [], datesMissing: 0, dropped: { noBars: 0, thin: 0, suspect: 0 } };
  const byDate = groupByDate(file.candidates);
  const rows: CandidateDay[] = [];
  const datesCovered: string[] = [];
  const dropped = { noBars: 0, thin: 0, suspect: 0 };
  let datesMissing = 0;
  for (const date of [...byDate.keys()].sort()) {
    const minutes = await loadMinuteDay(date);
    if (!minutes) {
      datesMissing++;
      continue;
    }
    datesCovered.push(date);
    for (const candidate of byDate.get(date)!) {
      if (filter && !filter(candidate)) continue;
      const bars = minutes.get(candidate.symbol);
      if (!bars || bars.length === 0) {
        dropped.noBars++;
        continue;
      }
      const session = summarizeSession(candidate, bars);
      if (!session) {
        dropped.thin++;
        continue;
      }
      if (session.suspect) {
        dropped.suspect++;
        continue;
      }
      rows.push({ candidate, bars, session });
    }
  }
  return { rows, datesCovered, datesMissing, dropped };
}

// ---------------------------------------------------------------------------------------------
// Standard session metrics, so every analysis uses the same definitions

/** Pass `closeMinuteFor(date)` as `closeMinute` so early-close days are split correctly. */
export function splitSessions(
  bars: MinuteBar[],
  closeMinute: number = CLOSE_M
): { pre: MinuteBar[]; rth: MinuteBar[]; post: MinuteBar[] } {
  return {
    pre: bars.filter((b) => b.m >= PRE_START_M && b.m < OPEN_M),
    rth: bars.filter((b) => b.m >= OPEN_M && b.m < closeMinute),
    post: bars.filter((b) => b.m >= closeMinute),
  };
}

export interface SessionSummary {
  // Pre-market (04:00–09:30). Null when there were no pre-market trades.
  pmHigh: number | null;
  pmHighMinute: number | null; // minutes since midnight ET
  pmLow: number | null;
  pmLast: number | null;
  pmVolume: number;
  pmHighPct: number | null; // vs prevClose, fraction
  pmLastPct: number | null;
  /** Where the last pre-market price sits in the pre-market range: 1 = at the PM high. */
  pmCloseLocation: number | null;
  // Regular session (09:30–16:00), all from the minute bars.
  open: number; // first regular-session bar's open: the 9:30 entry price used everywhere
  rthHigh: number;
  hodMinute: number; // minutes since midnight ET of the first bar that printed the high
  minutesToHod: number; // hodMinute - 570
  rthLow: number;
  lodMinute: number;
  close: number; // last regular-session bar's close
  rthVolume: number;
  rthBars: number;
  hodFromOpenPct: number; // rthHigh / open - 1: the best possible exit
  lodFromOpenPct: number; // rthLow / open - 1: the worst drawdown
  closeFromOpenPct: number;
  /** Lowest low before the high was printed, vs the open: the pain taken on the way to HOD. */
  lowBeforeHodPct: number;
  gapPct: number; // open / prevClose - 1, using the minute-bar open
  pmHighExceeded: boolean | null; // did the regular session trade above the pre-market high?
  /** Minute data disagrees with the daily bar (adjustment or bad prints); drop these. */
  suspect: boolean;
}

/** Null when the regular session is too thin to analyze (fewer than 30 one-minute bars). */
export function summarizeSession(c: DayCandidate, bars: MinuteBar[]): SessionSummary | null {
  const { pre, rth } = splitSessions(bars, closeMinuteFor(c.date));
  if (rth.length < 30 || rth[0].m > OPEN_M + 10) return null;
  const open = rth[0].o;
  if (!(open > 0)) return null;

  let rthHigh = -Infinity;
  let hodIndex = 0;
  let rthLow = Infinity;
  let lodIndex = 0;
  let rthVolume = 0;
  rth.forEach((b, i) => {
    if (b.h > rthHigh) {
      rthHigh = b.h;
      hodIndex = i;
    }
    if (b.l < rthLow) {
      rthLow = b.l;
      lodIndex = i;
    }
    rthVolume += b.v;
  });
  let lowBeforeHod = Infinity;
  for (let i = 0; i <= hodIndex; i++) lowBeforeHod = Math.min(lowBeforeHod, rth[i].l);

  let pmHigh: number | null = null;
  let pmHighMinute: number | null = null;
  let pmLow: number | null = null;
  let pmVolume = 0;
  for (const b of pre) {
    if (pmHigh === null || b.h > pmHigh) {
      pmHigh = b.h;
      pmHighMinute = b.m;
    }
    if (pmLow === null || b.l < pmLow) pmLow = b.l;
    pmVolume += b.v;
  }
  const pmLast = pre.length ? pre[pre.length - 1].c : null;
  const close = rth[rth.length - 1].c;

  return {
    pmHigh,
    pmHighMinute,
    pmLow,
    pmLast,
    pmVolume,
    pmHighPct: pmHigh !== null ? pmHigh / c.prevClose - 1 : null,
    pmLastPct: pmLast !== null ? pmLast / c.prevClose - 1 : null,
    pmCloseLocation:
      pmHigh !== null && pmLow !== null && pmLast !== null && pmHigh > pmLow ? (pmLast - pmLow) / (pmHigh - pmLow) : null,
    open,
    rthHigh,
    hodMinute: rth[hodIndex].m,
    minutesToHod: rth[hodIndex].m - OPEN_M,
    rthLow,
    lodMinute: rth[lodIndex].m,
    close,
    rthVolume,
    rthBars: rth.length,
    hodFromOpenPct: rthHigh / open - 1,
    lodFromOpenPct: rthLow / open - 1,
    closeFromOpenPct: close / open - 1,
    lowBeforeHodPct: lowBeforeHod / open - 1,
    gapPct: open / c.prevClose - 1,
    pmHighExceeded: pmHigh !== null ? rthHigh > pmHigh : null,
    suspect: Math.abs(open / c.open - 1) > 0.2 || Math.abs(rthHigh / c.high - 1) > 0.25,
  };
}

export interface PathPoint {
  minute: number; // minutes since midnight ET at the END of the bucket (575 = 09:35)
  pct: number; // last price at or before `minute`, vs the open (fraction)
  highPct: number; // running session high so far, vs the open
  lowPct: number; // running session low so far, vs the open
}

/**
 * The regular session as a fixed grid (default 5-minute steps: 78 points, 09:35..16:00), in %
 * from the 9:30 open. Buckets with no trades carry the last price forward. Use this to average
 * paths across stocks.
 */
export function pathFromOpen(bars: MinuteBar[], stepMinutes = 5, closeMinute: number = CLOSE_M): PathPoint[] {
  const { rth } = splitSessions(bars, closeMinute);
  if (rth.length === 0) return [];
  const open = rth[0].o;
  const points: PathPoint[] = [];
  let i = 0;
  let last = open;
  let high = open;
  let low = open;
  for (let minute = OPEN_M + stepMinutes; minute <= closeMinute; minute += stepMinutes) {
    while (i < rth.length && rth[i].m < minute) {
      last = rth[i].c;
      high = Math.max(high, rth[i].h);
      low = Math.min(low, rth[i].l);
      i++;
    }
    points.push({ minute, pct: last / open - 1, highPct: high / open - 1, lowPct: low / open - 1 });
  }
  return points;
}
