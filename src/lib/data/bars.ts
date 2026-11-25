import type { Bar } from "@/types/market";
import { fetchTwelveDataDailyBars } from "./twelvedata";
import { readCache, writeCache } from "./cache";

// Twelve Data's free tier caps at 8 requests/minute (confirmed live — a burst of 9 requests in
// under a minute got a 429). 7.5s is the exact average spacing for 8/min; round up for margin.
const MIN_REQUEST_INTERVAL_MS = 8000;
let lastRequestAt = 0;

async function throttle() {
  const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
}

/**
 * Gets daily bars for a symbol, using the on-disk cache when present. Real historical data
 * doesn't change for past dates, so caching is safe and avoids re-hitting the API (and its
 * 8 req/min free-tier cap) on every request. Pass `forceRefresh` to re-fetch (e.g. to pull the
 * latest day for the forward scanner).
 */
export async function getDailyBars(symbol: string, forceRefresh = false): Promise<Bar[]> {
  if (!forceRefresh) {
    const cached = await readCache<Bar[]>(symbol);
    if (cached) return cached;
  }

  await throttle();
  const bars = await fetchTwelveDataDailyBars(symbol);
  if (bars.length > 0) {
    await writeCache(symbol, bars);
  }
  return bars;
}
