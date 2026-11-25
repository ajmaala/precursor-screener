import type { Fundamentals } from "@/types/company";
import { finnhubGet } from "@/lib/finnhub/client";
import { readCache, writeCache } from "@/lib/data/cache";

interface FinnhubMetric {
  peTTM?: number | null;
  epsTTM?: number | null;
  marketCapitalization?: number | null;
  "52WeekHigh"?: number | null;
  "52WeekLow"?: number | null;
  beta?: number | null;
  currentDividendYieldTTM?: number | null;
  "10DayAverageTradingVolume"?: number | null;
  "3MonthAverageTradingVolume"?: number | null;
}

async function fetchFundamentals(symbol: string): Promise<Fundamentals> {
  const json = await finnhubGet<{ metric: FinnhubMetric }>("stock/metric", { symbol, metric: "all" });
  const m = json.metric ?? {};

  return {
    peTTM: m.peTTM ?? null,
    epsTTM: m.epsTTM ?? null,
    marketCapitalization: m.marketCapitalization ?? null,
    week52High: m["52WeekHigh"] ?? null,
    week52Low: m["52WeekLow"] ?? null,
    beta: m.beta ?? null,
    dividendYieldTTM: m.currentDividendYieldTTM ?? null,
    avgVolume10Day: m["10DayAverageTradingVolume"] ?? null,
    avgVolume3Month: m["3MonthAverageTradingVolume"] ?? null,
  };
}

/**
 * Cached for a day — fundamentals shift slowly but do move (e.g. market cap with price), unlike
 * historical bars/profile which are cached indefinitely once fetched.
 */
export async function getFundamentals(symbol: string): Promise<Fundamentals | null> {
  const cacheKey = `fundamentals_${symbol}_${new Date().toISOString().slice(0, 10)}`;
  const cached = await readCache<Fundamentals>(cacheKey);
  if (cached) return cached;

  try {
    const fundamentals = await fetchFundamentals(symbol);
    await writeCache(cacheKey, fundamentals);
    return fundamentals;
  } catch {
    return null;
  }
}
