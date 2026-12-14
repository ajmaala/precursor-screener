import { promises as fs } from "fs";
import path from "path";
import { readCache, writeCache } from "@/lib/data/cache";
import { fetchBarsMany, type RawBar } from "@/lib/data/alpaca-history";
import { scanMarket } from "@/lib/data/tradingview";
import { getUniverse } from "@/lib/data/tickers";
import { findGainerEvents } from "@/lib/precursor/events";
import { defaultPrecursorConfig } from "@/lib/precursor/config";
import { computeHeadlineSignal } from "@/lib/news/signal";
import type { Bar } from "@/types/market";
import {
  BIG_PHARMA_RE,
  CATEGORIES,
  CATEGORY_BY_ID,
  REACTION,
  classifyArticle,
  cleanArticle,
  normalizeTags,
  primaryCategory,
} from "./catalyst-taxonomy";
import type {
  CatalystStudy,
  CatalystTiming,
  CategoryStats,
  Contrast,
  ControlExample,
  ExampleEvent,
  FollowGroup,
  PhraseStat,
} from "./catalyst-types";

/**
 * Health-stock catalyst study. Reruns entirely from data/cache once fetched:
 *   node scripts/catalyst-study.mjs            (fetch what's missing, then build)
 *   node scripts/catalyst-study.mjs --offline  (cache only)
 *
 * 1. Universe: TradingView health names (Health Technology + Health Services, close >= $0.50)
 *    plus health names from getUniverse().
 * 2. Daily SIP bars (split-adjusted) for the study window.
 * 3. Alpaca news per symbol for the whole window (headline + summary + content), cached per
 *    symbol. Each article is assigned to the trading day whose catalyst window
 *    (prior close 16:00 ET, that day's close 16:00 ET] contains it.
 * 4. Every ticker-day with >=1 primary (non-roundup, non-reaction) article is a "news day";
 *    the same-day close/prev-close move decides boom (>= +40%), control (< +5%) or mid.
 *    Because every news day is counted (not a sample), hit rate = P(boom | tag) directly.
 */

const ROOT = process.cwd();
const VERSION = "v1";
const UNIVERSE_VERSION = "v2";
/** Booms are a small-cap phenomenon; mega-cap news days only dilute the categories. */
const MAX_MARKET_CAP = 2e9;
const BOOM = 0.4;
const CONTROL_MAX = 0.05;
const POP = 0.15;
const DROP = -0.2;
const MIN_PREV_CLOSE = 0.2;
const MAX_SYMBOLS_PER_ITEM = 5;
const SHRINK_PSEUDO_BOOMS = 2;
const HEALTH_SECTORS = ["Health Technology", "Health Services"];
/** Alpaca's current news feed (fiscal.ai) starts 2026-04-29 02:31 UTC; first full window is 04-30. */
const NEWS_START = "2026-04-29T00:00:00Z";
const STUDY_START = "2026-04-30";
const BARS_START = "2026-03-15T00:00:00Z";

// ---------------- time helpers ----------------

function nyOffsetMinutes(date: string): number {
  const noonUtc = new Date(`${date}T12:00:00Z`);
  const nyHour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(noonUtc)
  );
  return (12 - nyHour) * 60;
}
const etMs = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00Z`) + nyOffsetMinutes(date) * 60_000;

export function formatEt(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso)) + " ET";
}

// ---------------- Alpaca news (throttled, cached per symbol) ----------------

interface RawNews {
  id: number;
  created_at: string;
  headline: string;
  summary: string;
  content: string;
  symbols: string[];
  source: string;
  url: string;
}

export interface CachedArticle {
  id: number;
  createdAt: string;
  headline: string;
  summary: string;
  text: string; // cleaned content, boilerplate cut, max 4000 chars
  symbols: string[];
  source: string;
  url: string;
}

interface NewsCacheEntry {
  start: string;
  end: string;
  fetchedAt: string;
  items: CachedArticle[];
}

const MIN_INTERVAL_MS = Math.ceil(60_000 / 180);
let nextSlot = 0;
let requests = 0;
async function throttle() {
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + MIN_INTERVAL_MS;
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

async function alpacaNews(params: Record<string, string>): Promise<{ news: RawNews[]; next_page_token: string | null }> {
  const qs = new URLSearchParams(params);
  for (let attempt = 0; ; attempt++) {
    await throttle();
    requests++;
    const res = await fetch(`https://data.alpaca.markets/v1beta1/news?${qs.toString()}`, {
      headers: {
        "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID ?? "",
        "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET_KEY ?? "",
      },
      cache: "no-store",
    });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 5_000 * (attempt + 1)));
      continue;
    }
    throw new Error(`Alpaca news HTTP ${res.status}: ${await res.text()}`);
  }
}

const newsKey = (sym: string) => `catalyst-news-${VERSION}-${sym}`;

async function loadNews(symbols: string[], end: string, offline: boolean, log: (s: string) => void): Promise<Map<string, CachedArticle[]>> {
  const out = new Map<string, CachedArticle[]>();
  const missing: string[] = [];
  for (const s of symbols) {
    const hit = await readCache<NewsCacheEntry>(newsKey(s));
    if (hit && hit.end >= end.slice(0, 10)) out.set(s, hit.items);
    else if (hit && offline) out.set(s, hit.items);
    else missing.push(s);
  }
  if (offline || missing.length === 0) return out;
  log(`news: ${out.size} symbols cached, fetching ${missing.length}`);
  const BATCH = 10;
  for (let i = 0; i < missing.length; i += BATCH) {
    const chunk = missing.slice(i, i + BATCH);
    const per = new Map<string, CachedArticle[]>(chunk.map((s) => [s, []]));
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = {
        symbols: chunk.join(","),
        start: NEWS_START,
        end,
        limit: "50",
        include_content: "true",
        sort: "desc",
      };
      if (pageToken) params.page_token = pageToken;
      const json = await alpacaNews(params);
      for (const n of json.news ?? []) {
        const art: CachedArticle = {
          id: n.id,
          createdAt: n.created_at,
          headline: n.headline ?? "",
          summary: n.summary ?? "",
          text: cleanArticle(n.content).slice(0, 4000),
          symbols: n.symbols ?? [],
          source: n.source,
          url: n.url,
        };
        for (const s of art.symbols) per.get(s)?.push(art);
      }
      pageToken = json.next_page_token ?? undefined;
    } while (pageToken);
    for (const [s, items] of per) {
      await writeCache<NewsCacheEntry>(newsKey(s), { start: NEWS_START, end: end.slice(0, 10), fetchedAt: new Date().toISOString(), items });
      out.set(s, items);
    }
    if ((i / BATCH) % 10 === 0) log(`news: ${Math.min(i + BATCH, missing.length)}/${missing.length} symbols, ${requests} requests`);
  }
  return out;
}

// ---------------- universe + bars ----------------

interface UniverseEntry {
  symbol: string;
  name: string;
  sector: string;
  marketCap: number | null;
}

async function loadUniverse(offline: boolean, maxTickers: number): Promise<UniverseEntry[]> {
  const key = `catalyst-universe-${UNIVERSE_VERSION}`;
  const cached = await readCache<UniverseEntry[]>(key);
  const small = (l: UniverseEntry[]) => l.filter((u) => u.marketCap == null || u.marketCap < MAX_MARKET_CAP);
  if (cached && (offline || cached.length > 0)) return small(cached).slice(0, maxTickers);
  const filters = [
    { left: "sector", operation: "in_range", right: HEALTH_SECTORS },
    { left: "close", operation: "egreater", right: 0.5 },
  ];
  const [byVolume, byVol] = await Promise.all([
    scanMarket({ filters: [...filters, { left: "average_volume_30d_calc", operation: "egreater", right: 50_000 }], sortBy: "average_volume_30d_calc", sortOrder: "desc", limit: 1000 }),
    scanMarket({ filters, sortBy: "Volatility.M", sortOrder: "desc", limit: 250 }),
  ]);
  const merged = new Map<string, UniverseEntry>();
  // Volatile names first so a --max cap keeps the most boom-prone ones.
  for (const r of [...byVol, ...byVolume]) merged.set(r.symbol, { symbol: r.symbol, name: r.name, sector: r.sector, marketCap: r.marketCap });
  try {
    for (const t of await getUniverse()) {
      if (HEALTH_SECTORS.includes(t.sector) || /biotech|pharma|health|medic/i.test(t.sector)) {
        if (!merged.has(t.symbol)) merged.set(t.symbol, { symbol: t.symbol, name: t.name, sector: t.sector, marketCap: t.marketCap ?? null });
      }
    }
  } catch {
    // core list unavailable: TradingView rows already cover the sector
  }
  const list = [...merged.values()].filter((u) => /^[A-Z][A-Z0-9.]*$/.test(u.symbol));
  await writeCache(key, list);
  return small(list).slice(0, maxTickers);
}

async function loadBars(symbols: string[], end: string, offline: boolean): Promise<Map<string, Bar[]>> {
  const key = `catalyst-bars-${VERSION}`;
  const cached = await readCache<{ end: string; bars: Record<string, Bar[]> }>(key);
  const have = new Map<string, Bar[]>(Object.entries(cached?.bars ?? {}));
  const fresh = cached && cached.end >= end.slice(0, 10);
  const needed = offline ? [] : fresh ? symbols.filter((s) => !have.has(s)) : symbols;
  if (!offline && needed.length > 0) {
    const raw = await fetchBarsMany(needed, "1Day", BARS_START, end);
    const toBar = (b: RawBar): Bar => ({ date: b.t.slice(0, 10), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
    for (const s of needed) have.set(s, (raw.get(s) ?? []).map(toBar));
    await writeCache(key, { end: end.slice(0, 10), bars: Object.fromEntries(have) });
  }
  return have;
}

// ---------------- per-day records ----------------

interface DayArticle {
  art: CachedArticle;
  timing: CatalystTiming;
  tags: string[]; // normalized, headline + body
  headTags: string[];
  sigAny: string[];
  sigHead: string[];
}

interface DayRec {
  ticker: string;
  name: string;
  date: string;
  move: number;
  prevClose: number;
  close: number;
  primary: DayArticle[];
  reactionCount: number;
  tags: Set<string>;
  headTags: Set<string>;
  sigAny: Set<string>;
  sigHead: Set<string>;
  offeringWithin3d: boolean | null;
  next1Close: number | null;
  next1High: number | null;
  close3: number | null;
  /** Context flags evaluated over all ticker-days (see CONTEXTS). */
  ctx: Set<string>;
  prevVolume: number;
  /** Category tags of headlines published after this close but before 09:30 ET next session. */
  nextMorningTags: string[];
  nextMorningHeadline: string | null;
}

const CONTEXTS: { id: string; label: string }[] = [
  { id: "ctx_post_rs", label: "0-10 sessions after a reverse-split headline" },
  { id: "ctx_post_offering", label: "1-5 sessions after an offering headline" },
  { id: "ctx_crash_prior", label: "Prior session fell 30%+ (bounce setup)" },
  { id: "ctx_halt_resume", label: "Prior bar had zero volume (halt / no trades)" },
  { id: "ctx_sub_dollar", label: "Previous close under $1" },
  { id: "ctx_no_news", label: "No primary headline that day" },
  { id: "ctx_any_news", label: "At least one primary headline that day" },
];

function signalReasons(a: CachedArticle): { any: string[]; head: string[] } {
  const t = Date.parse(a.createdAt);
  const res = computeHeadlineSignal(
    [{ headline: a.headline, source: a.source, url: a.url, publishedAt: a.createdAt, tags: [], summary: a.summary, content: a.text }],
    null,
    t + 1000
  );
  const reasons = res.headlines[0]?.reasons ?? [];
  const head = reasons.filter((r) => !r.endsWith("(in article)"));
  const any = [...new Set(reasons.map((r) => r.replace(/ \(in article\)$/, "")))];
  return { any, head };
}

/** "X to acquire Y" fetched for Y's symbol: the subject is the buyer, Y is the target. */
function fixAcquirer(tags: Set<string>, headline: string, name: string) {
  if (!tags.has("acquirer")) return;
  const word = name.split(/[\s,.]+/).find((w) => w.length >= 3 && !/^(the|inc|corp)$/i.test(w));
  if (!word) return;
  const h = headline.toLowerCase();
  const nameAt = h.indexOf(word.toLowerCase());
  const acqAt = h.search(/\b(?:acquires?|to acquire|acquisition of|agrees to acquire|buys)\b/);
  if (nameAt > acqAt && acqAt >= 0) {
    tags.delete("acquirer");
    tags.add("buyout_target");
  }
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const pct = (k: number, n: number) => (n > 0 ? k / n : 0);

// ---------------- main ----------------

export interface RunOptions {
  offline?: boolean;
  maxTickers?: number;
  log?: (s: string) => void;
}

export async function runCatalystStudy(opts: RunOptions = {}): Promise<CatalystStudy> {
  const log = opts.log ?? ((s: string) => console.log(`[catalyst] ${s}`));
  const offline = Boolean(opts.offline);
  // End at the most recent completed session's close (the run date's midnight UTC).
  const end = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;

  const universe = await loadUniverse(offline, opts.maxTickers ?? 2000);
  log(`universe: ${universe.length} health tickers`);
  const symbols = universe.map((u) => u.symbol);
  const barsMap = await loadBars(symbols, end, offline);
  log(`bars: ${[...barsMap.values()].filter((b) => b.length > 0).length} symbols with bars`);
  const newsMap = await loadNews(symbols, end, offline, log);
  log(`news loaded (${requests} Alpaca requests this run)`);

  const days: DayRec[] = [];
  const allDays: DayRec[] = [];
  const boomDays: DayRec[] = [];
  let articles = 0;
  let primaryArticles = 0;
  let reactionArticles = 0;
  let tradingDays = 0;
  const perMonth: Record<string, number> = {};
  let studyEnd = STUDY_START;

  for (const u of universe) {
    const bars = (barsMap.get(u.symbol) ?? []).filter((b) => b.close > 0);
    if (bars.length < 5) continue;
    const closeMs = bars.map((b) => etMs(b.date, "16:00"));
    const items = (newsMap.get(u.symbol) ?? []).filter((a) => a.headline);
    const byDay = new Map<number, CachedArticle[]>();
    for (const a of items) {
      articles++;
      perMonth[a.createdAt.slice(0, 7)] = (perMonth[a.createdAt.slice(0, 7)] ?? 0) + 1;
      const t = Date.parse(a.createdAt);
      // first bar whose close >= t
      let lo = 0;
      let hi = closeMs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (closeMs[mid] >= t) hi = mid;
        else lo = mid + 1;
      }
      if (lo >= bars.length || lo === 0) continue;
      const list = byDay.get(lo) ?? [];
      list.push(a);
      byDay.set(lo, list);
    }

    const boomSet = new Set(
      findGainerEvents(u.symbol, bars, { ...defaultPrecursorConfig, gainThresholds: { notable: BOOM, big: 0.75, monster: 1.0 } }).map((e) => e.date)
    );
    const recs: (DayRec | null)[] = bars.map(() => null);
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i];
      const p = bars[i - 1];
      if (b.date < STUDY_START) continue;
      if (p.close < MIN_PREV_CLOSE) continue;
      if (Date.parse(b.date) - Date.parse(p.date) > 7 * 86_400_000) continue; // halt/gap
      tradingDays++;
      if (b.date > studyEnd) studyEnd = b.date;
      const dayItems = byDay.get(i) ?? [];
      const primary: DayArticle[] = [];
      let reactionCount = 0;
      for (const a of dayItems) {
        if (a.symbols.length > MAX_SYMBOLS_PER_ITEM || REACTION.test(a.headline)) {
          reactionCount++;
          reactionArticles++;
          continue;
        }
        primaryArticles++;
        const lede = `${a.summary} ${a.text}`.trim();
        const c = classifyArticle(a.headline, lede);
        const head = new Set(c.headline);
        fixAcquirer(head, a.headline, u.name);
        if (BIG_PHARMA_RE.test(u.name)) {
          // A big pharma's own partnership news is not "partnering with big pharma".
          for (const set of [head]) if (set.delete("licensing_bigpharma")) set.add("licensing_other");
          if (c.body.includes("licensing_bigpharma")) c.body.splice(c.body.indexOf("licensing_bigpharma"), 1, "licensing_other");
        }
        const all = new Set([...head, ...c.body]);
        normalizeTags(head);
        normalizeTags(all);
        const t = Date.parse(a.createdAt);
        const timing: CatalystTiming = t <= closeMs[i - 1] + 4 * 3_600_000 ? "prior-evening" : t < etMs(b.date, "09:30") ? "pre-market" : "intraday";
        const sig = signalReasons(a);
        primary.push({ art: a, timing, tags: [...all], headTags: [...head], sigAny: sig.any, sigHead: sig.head });
      }
      const n1 = bars[i + 1];
      const n3 = bars[i + 3];
      const rec: DayRec = {
        ticker: u.symbol,
        name: u.name,
        date: b.date,
        move: b.close / p.close - 1,
        prevClose: p.close,
        close: b.close,
        primary,
        reactionCount,
        tags: new Set(primary.flatMap((x) => x.tags)),
        headTags: new Set(primary.flatMap((x) => x.headTags)),
        sigAny: new Set(primary.flatMap((x) => x.sigAny)),
        sigHead: new Set(primary.flatMap((x) => x.sigHead)),
        offeringWithin3d: null,
        next1Close: n1 ? n1.close / b.close - 1 : null,
        next1High: n1 ? n1.high / b.close - 1 : null,
        close3: n3 ? n3.close / b.close - 1 : null,
        ctx: new Set<string>(),
        prevVolume: p.volume,
        nextMorningTags: [],
        nextMorningHeadline: null,
      };
      if (n1 && boomSet.has(b.date)) {
        const openNext = etMs(n1.date, "09:30");
        for (const a of byDay.get(i + 1) ?? []) {
          if (Date.parse(a.createdAt) >= openNext || REACTION.test(a.headline)) continue;
          const tags = [...normalizeTags(new Set(classifyArticle(a.headline, `${a.summary} ${a.text}`).headline))];
          if (tags.length > 0 && !rec.nextMorningHeadline) rec.nextMorningHeadline = a.headline;
          rec.nextMorningTags.push(...tags);
        }
      }
      recs[i] = rec;
      allDays.push(rec);
      if (primary.length > 0) days.push(rec);
      if (boomSet.has(b.date)) boomDays.push(rec);
    }
    // Context flags: look back over raw headlines (any day, evaluated or not).
    const rawHas = (k: number, id: string) =>
      k >= 1 && (recs[k]?.tags.has(id) || (byDay.get(k) ?? []).some((a) => classifyArticle(a.headline, "").headline.includes(id)));
    for (let i = 1; i < bars.length; i++) {
      const rec = recs[i];
      if (!rec) continue;
      if ([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].some((k) => rawHas(i - k, "reverse_split"))) rec.ctx.add("ctx_post_rs");
      if ([1, 2, 3, 4, 5].some((k) => rawHas(i - k, "offering"))) rec.ctx.add("ctx_post_offering");
      if (i >= 2 && bars[i - 1].close / bars[i - 2].close - 1 <= -0.3) rec.ctx.add("ctx_crash_prior");
      if (rec.prevVolume === 0) rec.ctx.add("ctx_halt_resume");
      if (rec.prevClose < 1) rec.ctx.add("ctx_sub_dollar");
      rec.ctx.add(rec.primary.length > 0 ? "ctx_any_news" : "ctx_no_news");
    }
    // Offering headline in any of the next 1-3 trading days' windows (null if not observable).
    for (let i = 1; i < bars.length; i++) {
      const rec = recs[i];
      if (!rec) continue;
      if (i + 3 >= bars.length) {
        // partial look-ahead: only count a positive
        const seen = [1, 2, 3].some((k) => recs[i + k]?.tags.has("offering"));
        rec.offeringWithin3d = seen ? true : null;
        continue;
      }
      rec.offeringWithin3d = [1, 2, 3].some((k) => {
        const r = recs[i + k];
        if (r) return r.tags.has("offering");
        // day outside the evaluated set (e.g. tiny prev close): use raw news
        return (byDay.get(i + k) ?? []).some((a) => classifyArticle(a.headline, "").headline.includes("offering"));
      });
    }
  }

  const isBoom = (d: DayRec) => d.move >= BOOM;
  const isControl = (d: DayRec) => d.move < CONTROL_MAX;
  const newsBooms = days.filter(isBoom);
  const base = pct(newsBooms.length, days.length);
  const dropBase = pct(days.filter((d) => d.move <= DROP).length, days.length);
  const anyBase = pct(allDays.filter(isBoom).length, allDays.length);
  const anyDropBase = pct(allDays.filter((d) => d.move <= DROP).length, allDays.length);

  const toExample = (d: DayRec, preferTag?: string): ExampleEvent => {
    const prim = primaryCategory(d.tags);
    const tag = preferTag ?? prim;
    const art =
      d.primary.find((x) => tag && x.headTags.includes(tag)) ??
      d.primary.find((x) => tag && x.tags.includes(tag)) ??
      d.primary[0] ??
      null;
    const excerptSrc = art ? (art.art.text || art.art.summary) : "";
    return {
      ticker: d.ticker,
      date: d.date,
      gain: d.move,
      headline: art?.art.headline ?? null,
      excerpt: excerptSrc ? excerptSrc.replace(/\s+/g, " ").slice(0, 320) + (excerptSrc.length > 320 ? "…" : "") : null,
      publishedEt: art ? formatEt(art.art.createdAt) : null,
      timing: art?.timing ?? null,
      category: prim,
      categoryLabel: prim ? CATEGORY_BY_ID.get(prim)?.label ?? prim : null,
      tags: [...d.tags],
      concurrentOffering: d.tags.has("offering"),
      offeringWithin3d: d.offeringWithin3d,
      next1Close: d.next1Close,
      next1High: d.next1High,
      close3: d.close3,
      url: art?.art.url ?? null,
    };
  };

  function stats(
    id: string,
    label: string,
    polarity: CategoryStats["polarity"],
    has: (d: DayRec) => boolean,
    hasHead: (d: DayRec) => boolean,
    pop: DayRec[] = days,
    popBase: number = base,
    popDropBase: number = dropBase
  ): CategoryStats {
    const base = popBase;
    const dropBase = popDropBase;
    const shrinkM = base > 0 ? SHRINK_PSEUDO_BOOMS / base : 0;
    const dropShrinkM = dropBase > 0 ? SHRINK_PSEUDO_BOOMS / dropBase : 0;
    const tagged = pop.filter(has);
    const booms = tagged.filter(isBoom);
    const n = tagged.length;
    const hitRate = pct(booms.length, n);
    const drops = tagged.filter((d) => d.move <= DROP).length;
    const lookN = booms.filter((d) => d.offeringWithin3d !== null).length;
    const head = pop.filter(hasHead);
    const headBooms = head.filter(isBoom).length;
    return {
      id,
      label,
      polarity,
      n,
      nBoom: booms.length,
      nControl: tagged.filter(isControl).length,
      nMid: tagged.filter((d) => !isBoom(d) && !isControl(d)).length,
      hitRate,
      lift: base > 0 ? hitRate / base : 0,
      shrunkLift: base > 0 ? (booms.length + shrinkM * base) / (n + shrinkM) / base : 0,
      medianBoomGain: median(booms.map((d) => d.move)),
      popRate: pct(tagged.filter((d) => d.move >= POP).length, n),
      dropRate: pct(drops, n),
      dropLift: dropBase > 0 ? pct(drops, n) / dropBase : 0,
      shrunkDropLift: dropBase > 0 ? (drops + dropShrinkM * dropBase) / (n + dropShrinkM) / dropBase : 0,
      dilutionAfterPct: lookN > 0 ? pct(booms.filter((d) => d.offeringWithin3d === true).length, lookN) : null,
      dilutionAfterN: lookN,
      concurrentOfferingPct: booms.length > 0 ? pct(booms.filter((d) => d.tags.has("offering")).length, booms.length) : null,
      headlineOnly: { n: head.length, nBoom: headBooms, hitRate: pct(headBooms, head.length), lift: base > 0 ? pct(headBooms, head.length) / base : 0 },
      examples: booms
        .sort((a, b) => b.move - a.move)
        .slice(0, 4)
        .map((d) => toExample(d, id)),
    };
  }

  const categories = CATEGORIES.map((c) =>
    stats(c.id, c.label, c.polarity, (d) => d.tags.has(c.id), (d) => d.headTags.has(c.id))
  )
    .filter((c) => c.n > 0)
    .sort((a, b) => b.lift - a.lift || b.n - a.n);

  const currentWeights = await readSignalWeights();
  const sigReasons = [...new Set([...currentWeights.keys(), ...days.flatMap((d) => [...d.sigAny])])];
  const signalRules = sigReasons
    .map((r) =>
      stats(r, r, (currentWeights.get(r) ?? 0) < 0 ? "bear" : "bull", (d) => d.sigAny.has(r), (d) => d.sigHead.has(r))
    )
    .sort((a, b) => b.lift - a.lift || b.n - a.n);

  const contexts = CONTEXTS.map((c) =>
    stats(c.id, c.label, "neutral", (d) => d.ctx.has(c.id), (d) => d.ctx.has(c.id), allDays, anyBase, anyDropBase)
  ).sort((a, b) => b.lift - a.lift);

  const noCat = days.filter((d) => d.tags.size === 0);
  const noCatBooms = noCat.filter(isBoom).length;

  // ---- dilution ----
  const boomsLook = boomDays.filter((d) => d.offeringWithin3d !== null);
  const midDays = days.filter((d) => !isBoom(d) && !isControl(d));
  const dilution = {
    boomsWithLookahead: boomsLook.length,
    boomOfferingWithin3dPct: pct(boomsLook.filter((d) => d.offeringWithin3d).length, boomsLook.length),
    boomConcurrentOfferingPct: pct(boomDays.filter((d) => d.tags.has("offering")).length, boomDays.length),
    baselineOfferingWithin3dPct: pct(days.filter((d) => d.offeringWithin3d).length, days.filter((d) => d.offeringWithin3d !== null).length),
    midOfferingWithin3dPct: pct(midDays.filter((d) => d.offeringWithin3d).length, midDays.filter((d) => d.offeringWithin3d !== null).length),
    note: "Offering = a primary headline matching the offering rule (public/registered direct/private placement/ATM/pricing/convertible/warrant inducement) in the catalyst windows of the next 1-3 trading days. Baseline = same check after every news day.",
  };

  // ---- follow-through (from the boom day's close) ----
  const follow = (key: string, label: string, list: DayRec[]): FollowGroup => {
    const c3 = list.filter((d) => d.close3 !== null);
    const n1 = list.filter((d) => d.next1Close !== null);
    return {
      key,
      label,
      n: list.length,
      medianGain: median(list.map((d) => d.move)),
      medianNext1Close: median(n1.map((d) => d.next1Close!)),
      pctNext1Green: n1.length ? pct(n1.filter((d) => d.next1Close! > 0).length, n1.length) : null,
      medianNext1High: median(list.filter((d) => d.next1High !== null).map((d) => d.next1High!)),
      medianClose3: median(c3.map((d) => d.close3!)),
      pctClose3DownBig: c3.length ? pct(c3.filter((d) => d.close3! <= DROP).length, c3.length) : null,
      nWithClose3: c3.length,
    };
  };
  const bullIds = new Set(CATEGORIES.filter((c) => c.polarity === "bull").map((c) => c.id));
  const noNewsAtAll = boomDays.filter((d) => d.primary.length === 0 && d.reactionCount === 0);
  const reactionOnly = boomDays.filter((d) => d.primary.length === 0 && d.reactionCount > 0);
  const lateExplained = [...noNewsAtAll, ...reactionOnly].filter((d) =>
    d.nextMorningTags.some((t) => bullIds.has(t) || t === "merger_other" || t === "acquirer")
  );
  const lateSet = new Set(lateExplained);
  const explained = boomDays.filter((d) => d.primary.length > 0);
  const groups = [
    follow("all", "All booms", boomDays),
    follow("news", "News-explained (>=1 primary headline)", explained),
    follow("bull", "…with a bullish-category headline", explained.filter((d) => [...d.tags].some((t) => bullIds.has(t)))),
    follow("news-nobull", "…news but no bullish category", explained.filter((d) => ![...d.tags].some((t) => bullIds.has(t)))),
    follow("nonews", "No news in any form", noNewsAtAll),
    follow("nonews-strict", "No news, not even a next-morning headline", noNewsAtAll.filter((d) => !lateSet.has(d))),
    follow("late", "No same-day news, explaining headline next morning (feed lag?)", lateExplained),
    follow("unexplained", "No primary headline (no news + reaction-only)", [...noNewsAtAll, ...reactionOnly]),
    follow("concurrent-offering", "Boom day also had an offering headline", boomDays.filter((d) => d.tags.has("offering"))),
  ];
  const byPrimary = new Map<string, DayRec[]>();
  for (const d of explained) {
    const p = primaryCategory(d.tags) ?? "uncategorized";
    byPrimary.set(p, [...(byPrimary.get(p) ?? []), d]);
  }
  const byCategory = [...byPrimary.entries()]
    .map(([id, list]) => follow(id, CATEGORY_BY_ID.get(id)?.label ?? "News, no category matched", list))
    .sort((a, b) => b.n - a.n);
  const timingOf = (d: DayRec): CatalystTiming | null => {
    const withCat = d.primary.filter((x) => x.tags.some((t) => bullIds.has(t)));
    const pick = (withCat.length ? withCat : d.primary).sort((a, b) => a.art.createdAt.localeCompare(b.art.createdAt))[0];
    return pick?.timing ?? null;
  };
  const byTiming = (["prior-evening", "pre-market", "intraday"] as CatalystTiming[]).map((t) =>
    follow(t, t === "prior-evening" ? "Catalyst after prior close (16:00-20:00 ET)" : t === "pre-market" ? "Catalyst overnight / pre-market (before 09:30 ET)" : "Catalyst during the session", explained.filter((d) => timingOf(d) === t))
  );

  // ---- doesn't boom ----
  const doesntBoom = categories
    .filter((c) => c.polarity === "bull" && c.n >= 15 && c.shrunkLift <= 1.1)
    .sort((a, b) => a.shrunkLift - b.shrunkLift)
    .slice(0, 10)
    .map((c) => ({
      category: c,
      controlExamples: days
        .filter((d) => d.tags.has(c.id) && isControl(d))
        .sort((a, b) => a.move - b.move)
        .filter((_, i, arr) => i % Math.max(1, Math.floor(arr.length / 4)) === 0)
        .slice(0, 4)
        .map(
          (d): ControlExample => ({
            ticker: d.ticker,
            date: d.date,
            move: d.move,
            headline: (d.primary.find((x) => x.tags.includes(c.id)) ?? d.primary[0]).art.headline,
            category: c.id,
          })
        ),
    }));

  // ---- contrasts ----
  const catById = new Map(categories.map((c) => [c.id, c] as const));
  const brief = (id: string) => {
    const c = catById.get(id);
    return { id, label: CATEGORY_BY_ID.get(id)?.label ?? id, n: c?.n ?? 0, nBoom: c?.nBoom ?? 0, hitRate: c?.hitRate ?? 0, lift: c?.lift ?? 0 };
  };
  const contrastPairs: [string, string, string][] = [
    ["Topline readout vs. conference presentation", "topline_positive", "data_presentation"],
    ["Topline readout vs. other 'positive data' wording", "topline_positive", "data_positive_other"],
    ["FDA approval vs. filing accepted / PDUFA set", "fda_approval", "filing_milestone"],
    ["FDA approval vs. FDA designation", "fda_approval", "fda_designation"],
    ["Buyout of the company vs. strategic review", "buyout_target", "strategic_review"],
    ["Big-pharma licensing vs. other partnership", "licensing_bigpharma", "licensing_other"],
    ["Government contract vs. grant", "contract_gov", "grant_funding"],
    ["Earnings beat vs. routine earnings report", "earnings_beat", "earnings_report"],
  ];
  const contrasts: Contrast[] = contrastPairs.map(([title, a, b]) => {
    const A = brief(a);
    const B = brief(b);
    const note =
      A.n === 0 || B.n === 0
        ? "One side has no observations in this sample."
        : `${A.label}: ${A.nBoom}/${A.n} boomed (lift ${A.lift.toFixed(1)}) vs ${B.label}: ${B.nBoom}/${B.n} (lift ${B.lift.toFixed(1)}).`;
    return { title, a: A, b: B, note };
  });

  // ---- phrases ----
  const phrases = minePhrases(days, isBoom, isControl);

  const topBooms = [...boomDays].sort((a, b) => b.move - a.move).slice(0, 40).map((d) => toExample(d));
  const noNewsBooms = [...noNewsAtAll, ...reactionOnly].sort((a, b) => b.move - a.move).slice(0, 20).map((d) => toExample(d));

  const study: CatalystStudy = {
    generatedAt: new Date().toISOString(),
    params: {
      boomThreshold: BOOM,
      controlMax: CONTROL_MAX,
      popThreshold: POP,
      dropThreshold: DROP,
      studyStart: STUDY_START,
      studyEnd,
      newsSource: "Alpaca /v1beta1/news (provider: fiscal.ai; history begins 2026-04-29)",
      minPrevClose: MIN_PREV_CLOSE,
      shrinkPseudoBooms: SHRINK_PSEUDO_BOOMS,
    },
    sample: {
      tickers: universe.length,
      tickersWithBars: [...barsMap.entries()].filter(([s, b]) => symbols.includes(s) && b.length > 0).length,
      tickersWithNews: [...newsMap.values()].filter((v) => v.length > 0).length,
      tradingDays,
      articles,
      primaryArticles,
      reactionArticles,
      newsDays: days.length,
      booms: boomDays.length,
      boomsWithPrimaryNews: explained.length,
      boomsNoNewsAtAll: noNewsAtAll.length,
      boomsReactionOnly: reactionOnly.length,
      boomsLateExplained: lateExplained.length,
      controls: days.filter(isControl).length,
      mids: midDays.length,
      baseRateNewsDay: base,
      baseRateAnyDay: pct(boomDays.length, tradingDays),
      dropBaseRate: dropBase,
      articlesPerMonth: Object.fromEntries(Object.entries(perMonth).sort()),
    },
    categories,
    signalRules,
    contexts,
    noCategoryNewsDays: { n: noCat.length, nBoom: noCatBooms, hitRate: pct(noCatBooms, noCat.length), lift: base > 0 ? pct(noCatBooms, noCat.length) / base : 0 },
    dilution,
    followThrough: {
      groups,
      byCategory,
      byTiming,
      note: "Follow-through is measured from the boom day's close: next-day close, next-day high, and the close 3 sessions later. Timing uses the earliest bullish-category headline (else the earliest primary headline); fiscal.ai timestamps lag the original wire by up to ~2h, so some pre-market releases show as intraday.",
    },
    doesntBoom,
    contrasts,
    phrases,
    topBooms,
    allBooms: [...boomDays].sort((a, b) => b.move - a.move).map((d) => toExample(d)),
    noNewsBooms,
    caveats: [
      `Alpaca's news history now starts 2026-04-29 (fiscal.ai feed), so the window is ${STUDY_START} to ${studyEnd}, about seven months, not three years. Booms are rare, so most categories have single-digit boom counts.`,
      "fiscal.ai sometimes publishes a release the morning after the move it explains (e.g. a merger agreement posted the day after a +374% day). 'No news' is therefore an upper bound; the follow-through table separates booms whose explanation only appeared before the next open.",
      `Universe is limited to current market cap < $${MAX_MARKET_CAP / 1e9}B (booms are a small-cap phenomenon; mega-cap news days would dilute every category).`,
      "Universe is today's listed health names (survivorship bias: names delisted since April are missing; those include some boom-then-collapse cases).",
      "Categories come from regex rules on rewritten fiscal.ai headlines plus a short article body; misclassification happens, especially for multi-topic releases.",
      "A news day carrying several tags counts toward each tag, so categories are not independent (e.g. topline data often arrives with an offering).",
      "Hit rates are historical frequencies in this sample, not forecasts. Lift on n < 20 is noise-dominated; the shrunk lift and the proposed weights pull small categories toward 1.",
      "Same-day attribution uses a prior-close-to-close window; articles published after the 16:00 ET close count toward the next session.",
    ],
    methodology: [
      `Universe: TradingView scan of sectors ${HEALTH_SECTORS.join(" + ")} with close >= $0.50 (top 250 by 1-month volatility plus every name with 30-day avg volume >= 50k), plus health names from getUniverse().`,
      `Bars: Alpaca SIP daily bars, split-adjusted. Boom = close / previous close - 1 >= +${BOOM * 100}% (findGainerEvents with a ${BOOM * 100}% threshold). Days with previous close < $${MIN_PREV_CLOSE} or a >7-day gap are skipped.`,
      "News: Alpaca news per symbol (headline, summary, content), cached per symbol in data/cache. HTML stripped; the text is cut at 'Forward-Looking Statements' / 'Safe Harbor' / 'About <Company>'.",
      `Each article belongs to the trading day whose window (previous close 16:00 ET, this close 16:00 ET] contains it. Articles tagging more than ${MAX_SYMBOLS_PER_ITEM} symbols, and reaction pieces ('shares soar', 'top gainers', 'why is X stock'), are excluded as catalysts.`,
      "News day = ticker-day with >= 1 primary article. Every news day in the window is counted (no sampling): boom >= +40%, control < +5%, mid in between. Hit rate = booms / news days with the tag; lift = hit rate / base rate over all news days.",
      `Shrunk lift = (booms + k*base) / (n + k) / base with k = ${SHRINK_PSEUDO_BOOMS}/base (a prior worth ${SHRINK_PSEUDO_BOOMS} pseudo-booms). Proposed weights use the shrunk lift.`,
      "Current signal.ts rules are evaluated as-is by running computeHeadlineSignal on each article individually (headline match vs '(in article)' body match).",
      "Dilution-after: an offering headline in the next 1-3 trading days' windows. Follow-through: from the boom day's close.",
    ],
  };

  await fs.mkdir(path.join(ROOT, "data"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "data", "catalyst-study.json"), JSON.stringify(study, null, 2), "utf-8");
  const weights = proposeWeights(study, currentWeights);
  await fs.writeFile(path.join(ROOT, "data", "proposed-signal-weights.json"), JSON.stringify(weights, null, 2), "utf-8");
  log(`done: ${days.length} news days, ${boomDays.length} booms, ${requests} Alpaca requests`);
  return study;
}

// ---------------- phrase mining ----------------

const STOP = new Set(
  "a an the of to for and in on at by with from its it is as be are was were this that into over after new inc corp ltd co plc company announces announce announced reports report update provides".split(" ")
);

function minePhrases(days: DayRec[], isBoom: (d: DayRec) => boolean, isControl: (d: DayRec) => boolean) {
  const counts = new Map<string, { b: number; c: number; n: number }>();
  let NB = 0;
  let NC = 0;
  for (const d of days) {
    const boom = isBoom(d);
    const ctrl = isControl(d);
    if (boom) NB++;
    if (ctrl) NC++;
    const nameWords = new Set(d.name.toLowerCase().split(/[^a-z0-9]+/).concat(d.ticker.toLowerCase()));
    const grams = new Set<string>();
    for (const a of d.primary) {
      const toks = a.art.headline
        .toLowerCase()
        .replace(/\$[\d.,]+\s*(?:million|billion|m|b)?/g, " $amt ")
        .replace(/\b\d+(?:\.\d+)?%/g, " pct ")
        .split(/[^a-z0-9$()-]+/)
        .filter((t) => t && !nameWords.has(t));
      for (let k = 1; k <= 3; k++) {
        for (let i = 0; i + k <= toks.length; i++) {
          const g = toks.slice(i, i + k);
          if (STOP.has(g[0]) || STOP.has(g[g.length - 1])) continue;
          if (k === 1 && (g[0].length < 4 || /^\d+$/.test(g[0]))) continue;
          grams.add(g.join(" "));
        }
      }
    }
    for (const g of grams) {
      const e = counts.get(g) ?? { b: 0, c: 0, n: 0 };
      e.n++;
      if (boom) e.b++;
      if (ctrl) e.c++;
      counts.set(g, e);
    }
  }
  const z = (b: number, c: number) => {
    const lor = Math.log((b + 0.5) / (NB - b + 0.5)) - Math.log((c + 0.5) / (NC - c + 0.5));
    const se = Math.sqrt(1 / (b + 0.5) + 1 / (NB - b + 0.5) + 1 / (c + 0.5) + 1 / (NC - c + 0.5));
    return lor / se;
  };
  const all: PhraseStat[] = [...counts.entries()].map(([phrase, e]) => ({
    phrase,
    boomDays: e.b,
    controlDays: e.c,
    newsDays: e.n,
    hitRate: pct(e.b, e.n),
    z: z(e.b, e.c),
  }));
  // Drop phrases fully contained in a longer phrase with the same counts.
  const dedupe = (list: PhraseStat[]) =>
    list.filter((p) => !list.some((q) => q !== p && q.phrase.includes(p.phrase) && q.boomDays === p.boomDays && q.newsDays === p.newsDays));
  const boomEnriched = dedupe(all.filter((p) => p.boomDays >= 3).sort((a, b) => b.z - a.z).slice(0, 60)).slice(0, 30);
  const GOOD = /\b(?:positive|fda|data|approv\w*|present\w*|partner\w*|collaborat\w*|grant\w*|designation|launch\w*|record|agreement|results|trial|phase|clearance|license|milestone|breakthrough|fast track|orphan|patent|contract|award\w*|enrollment|dosed|initiat\w*|upgrade\w*|buy rating)\b/;
  // Routine filings that only look good by keyword (Nasdaq 5635(c)(4) inducement grants, date notices).
  const NOT_GOOD = /\b(?:inducement|grants under|results on|results and (?:business|corporate)|initiates coverage|financial)\b/;
  const goodSoundingNonBoom = dedupe(
    all.filter((p) => GOOD.test(p.phrase) && !NOT_GOOD.test(p.phrase) && p.newsDays >= 25 && p.boomDays === 0).sort((a, b) => b.newsDays - a.newsDays).slice(0, 60)
  ).slice(0, 30);
  return { boomEnriched, goodSoundingNonBoom };
}

// ---------------- weights ----------------

/** Reads the current rule weights straight from signal.ts so the comparison never goes stale. */
async function readSignalWeights(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const src = await fs.readFile(path.join(ROOT, "src", "lib", "news", "signal.ts"), "utf-8");
    const re = /weight:\s*(-?\d+(?:\.\d+)?),\s*reason:\s*"([^"]+)"/g;
    for (const m of src.matchAll(re)) out.set(m[2], Number(m[1]));
  } catch {
    // signal.ts unreadable: comparison columns stay empty
  }
  return out;
}

const roundHalf = (x: number) => Math.round(x * 2) / 2;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

function weightFor(c: CategoryStats, bearish: boolean, net = false): number {
  if (net) {
    // Mixed-direction tags (PIPEs, mergers, reverse splits): excess boom lift net of excess
    // drop lift. Only lift above 1 counts, so a quiet tag (few booms AND few drops) scores 0.
    const up = Math.max(0, Math.log2(Math.max(c.shrunkLift, 1e-6)));
    const down = Math.max(0, Math.log2(Math.max(c.shrunkDropLift, 1e-6)));
    const v = 1.5 * (up - down);
    return clamp(roundHalf(v), -3, 4);
  }
  if (bearish) {
    // Bearish rules: a boom is the wrong yardstick, so use the >= 20% drop lift.
    return clamp(roundHalf(-1.5 * Math.log2(Math.max(c.shrunkDropLift, 1e-6))), -3, 0);
  }
  return clamp(roundHalf(1.5 * Math.log2(Math.max(c.shrunkLift, 1e-6))), -1.5, 4);
}

const fmtPct = (x: number) => `${(x * 100).toFixed(1)}%`;
const evidence = (c: CategoryStats) =>
  `n=${c.n} news days, ${c.nBoom} booms, hit ${fmtPct(c.hitRate)}, lift ${c.lift.toFixed(2)} (shrunk ${c.shrunkLift.toFixed(2)}), P(+15%) ${fmtPct(c.popRate)}, P(<=-20%) ${fmtPct(c.dropRate)} (lift ${c.dropLift.toFixed(2)}); headline-only ${c.headlineOnly.nBoom}/${c.headlineOnly.n}`;

function proposeWeights(study: CatalystStudy, current: Map<string, number>) {
  // Statistical power, not raw n: the larger of the events seen and the events the base rate
  // predicts (0 booms in 460 days is informative; 0 in 40 is not).
  const confidence = (c: CategoryStats, bearish: boolean) => {
    const observed = bearish ? Math.round(c.dropRate * c.n) : c.nBoom;
    const expected = c.n * (bearish ? study.sample.dropBaseRate : study.sample.baseRateNewsDay);
    const power = Math.max(observed, expected);
    return power >= 5 ? "medium" : power >= 2 ? "low" : "very low";
  };
  const rules = study.signalRules
    .filter((r) => current.has(r.id))
    .map((r) => {
      const cur = current.get(r.id)!;
      const bearish = cur < 0;
      let proposed = weightFor(r, bearish);
      const conf = confidence(r, bearish);
      // Conservative where n is small: move at most halfway from the current weight.
      if (conf === "very low") proposed = roundHalf(cur);
      else if (conf === "low") proposed = roundHalf((cur + proposed) / 2);
      return {
        rule: r.id,
        currentWeight: cur,
        proposedWeight: proposed,
        change: proposed - cur,
        confidence: conf,
        evidence: evidence(r),
        basis: bearish ? "drop lift (P(move <= -20%) vs base)" : "boom lift (P(move >= +40%) vs base)",
      };
    });
  const taxonomy = study.categories.map((c) => {
    const bearish = c.polarity === "bear";
    const raw = weightFor(c, bearish, c.polarity === "neutral");
    const conf = confidence(c, bearish);
    return {
      category: c.id,
      label: c.label,
      polarity: c.polarity,
      proposedWeight: conf === "very low" ? roundHalf(raw / 2) : conf === "low" ? roundHalf((raw * 2) / 3) : raw,
      confidence: conf,
      evidence: evidence(c),
      medianBoomGain: c.medianBoomGain,
      dilutionAfterPct: c.dilutionAfterPct,
    };
  });
  return {
    generatedAt: study.generatedAt,
    sample: {
      window: `${study.params.studyStart} to ${study.params.studyEnd}`,
      tickers: study.sample.tickers,
      newsDays: study.sample.newsDays,
      booms: study.sample.booms,
      baseRateNewsDay: study.sample.baseRateNewsDay,
    },
    method:
      "Bullish rules: weight = 1.5 * log2(shrunk boom lift), clamped to [-1.5, 4] and rounded to 0.5. Bearish rules: weight = -1.5 * log2(shrunk drop lift), clamped to [-3, 0]. Neutral-polarity taxonomy tags (PIPE, merger, reverse split...) use 1.5 * (max(0, log2 shrunk boom lift) - max(0, log2 shrunk drop lift)), since those days move both ways. Shrinkage prior = 2 pseudo-booms at the base rate. Confidence uses power = max(observed events, events expected at the base rate), where events are booms (bullish rules) or >=20% drops (bearish rules): >=5 medium, >=2 low, else very low. For current rules, 'very low' keeps the current weight and 'low' moves halfway. Taxonomy weights are scaled by 2/3 (low) or 1/2 (very low). Historical statistics on this sample, not predictions.",
    currentRules: rules,
    taxonomyCategories: taxonomy,
  };
}
