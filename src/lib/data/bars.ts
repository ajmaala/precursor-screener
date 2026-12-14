import type { Bar } from "@/types/market";
import { fetchTwelveDataDailyBars } from "./twelvedata";
import { alpacaConfigured, fetchAlpacaDailyBarsMany } from "./alpaca";
import { fetchYahooDailyBars } from "./yahoo";
import { readCache, writeCache } from "./cache";

/**
 * Daily bars with a provider chain and an on-disk cache:
 *   1. Alpaca (when keys are set): many symbols per request, full-market volume.
 *   2. Yahoo chart endpoint: no key, one symbol per request, concurrency-limited.
 *   3. Twelve Data (when key is set): last resort, 8 requests/min, so only for small batches.
 *
 * Cache entries older than CACHE_TTL_MS are refreshed so the scanner sees the latest day; if a
 * refresh fails, the stale copy is still returned rather than failing the page.
 */

const CACHE_TTL_MS = 4 * 60 * 60 * 1000;
const TWELVE_DATA_MAX_BATCH = 5;

interface CacheEntry {
  fetchedAt: number;
  source: string;
  bars: Bar[];
}

// Twelve Data's free tier caps at 8 requests/minute; 8s spacing keeps under it.
const TWELVE_DATA_INTERVAL_MS = 8000;
let lastTwelveDataAt = 0;
async function twelveDataThrottled(symbol: string): Promise<Bar[]> {
  const wait = lastTwelveDataAt + TWELVE_DATA_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastTwelveDataAt = Date.now();
  return fetchTwelveDataDailyBars(symbol);
}

/** Older cache files are a bare Bar[]; treat them as stale so they refresh once. */
async function readEntry(symbol: string): Promise<CacheEntry | null> {
  const raw = await readCache<CacheEntry | Bar[]>(symbol);
  if (!raw) return null;
  if (Array.isArray(raw)) return { fetchedAt: 0, source: "legacy", bars: raw };
  return raw;
}

function isFresh(entry: CacheEntry): boolean {
  return Date.now() - entry.fetchedAt < CACHE_TTL_MS;
}

/** Plain US stock/ETF tickers: the only symbols Alpaca serves. */
function isPlainTicker(symbol: string): boolean {
  return /^[A-Z][A-Z0-9.-]*$/.test(symbol);
}

/** Yahoo also serves futures like "SI=F" and indices like "^VIX"; "XAU/USD"-style pairs are Twelve Data only. */
function isYahooSymbol(symbol: string): boolean {
  return /^[A-Z0-9^][A-Z0-9.=^-]*$/.test(symbol);
}

async function fetchFromProviders(symbols: string[]): Promise<Map<string, { bars: Bar[]; source: string }>> {
  const found = new Map<string, { bars: Bar[]; source: string }>();
  const plain = symbols.filter(isPlainTicker);

  if (alpacaConfigured() && plain.length > 0) {
    try {
      const alpaca = await fetchAlpacaDailyBarsMany(plain);
      for (const [sym, bars] of alpaca) if (bars.length > 0) found.set(sym, { bars, source: "alpaca" });
    } catch (err) {
      console.error("[bars] Alpaca batch failed, falling back to Yahoo:", err);
    }
  }

  const needYahoo = symbols.filter((s) => isYahooSymbol(s) && !found.has(s));
  await Promise.all(
    needYahoo.map(async (sym) => {
      try {
        const bars = await fetchYahooDailyBars(sym);
        if (bars.length > 0) found.set(sym, { bars, source: "yahoo" });
      } catch (err) {
        console.error(`[bars] Yahoo failed for ${sym}:`, err instanceof Error ? err.message : err);
      }
    })
  );

  const remaining = symbols.filter((s) => !found.has(s));
  if (process.env.TWELVEDATA_API_KEY && remaining.length > 0 && remaining.length <= TWELVE_DATA_MAX_BATCH) {
    for (const sym of remaining) {
      try {
        const bars = await twelveDataThrottled(sym);
        if (bars.length > 0) found.set(sym, { bars, source: "twelvedata" });
      } catch (err) {
        console.error(`[bars] Twelve Data failed for ${sym}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  return found;
}

// Concurrent page renders asking for the same symbol share one in-flight fetch.
const inFlight = new Map<string, Promise<Bar[] | null>>();

/**
 * Bars for many symbols at once. Symbols with no data from any provider are absent from the
 * result map (never an exception), so one bad ticker can't break a whole scan.
 */
export async function getDailyBarsMany(symbols: string[], forceRefresh = false): Promise<Map<string, Bar[]>> {
  const unique = [...new Set(symbols)];
  const result = new Map<string, Bar[]>();
  const stale = new Map<string, CacheEntry>();
  const toFetch: string[] = [];
  const waiting: Promise<void>[] = [];

  for (const sym of unique) {
    const pending = inFlight.get(sym);
    if (pending) {
      waiting.push(pending.then((bars) => void (bars && result.set(sym, bars))));
      continue;
    }
    const entry = await readEntry(sym);
    if (entry && !forceRefresh && isFresh(entry)) {
      result.set(sym, entry.bars);
    } else {
      if (entry) stale.set(sym, entry);
      toFetch.push(sym);
    }
  }

  if (toFetch.length > 0) {
    const batch = fetchFromProviders(toFetch);
    for (const sym of toFetch) {
      const p = batch
        .then(async (found) => {
          const hit = found.get(sym);
          if (hit) {
            await writeCache<CacheEntry>(sym, { fetchedAt: Date.now(), source: hit.source, bars: hit.bars });
            return hit.bars;
          }
          return stale.get(sym)?.bars ?? null; // refresh failed: serve the stale copy
        })
        .catch(() => stale.get(sym)?.bars ?? null)
        .finally(() => inFlight.delete(sym));
      inFlight.set(sym, p);
      waiting.push(p.then((bars) => void (bars && result.set(sym, bars))));
    }
  }

  await Promise.all(waiting);
  return result;
}

/** Single-symbol convenience wrapper. Throws when no provider has data for the symbol. */
export async function getDailyBars(symbol: string, forceRefresh = false): Promise<Bar[]> {
  const bars = (await getDailyBarsMany([symbol], forceRefresh)).get(symbol);
  if (!bars) throw new Error(`No daily bars available for ${symbol} from any data source.`);
  return bars;
}
