import type { NewsHeadline } from "@/types/news";
import { fetchFinnhubNews } from "./finnhub";
import { readCache, writeCache } from "@/lib/data/cache";

/**
 * Gets headlines for a symbol within a date range, cached on disk (past date ranges never
 * change). Throttling happens in src/lib/finnhub/client.ts, shared across all Finnhub calls.
 */
export async function getHeadlines(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<NewsHeadline[]> {
  const cacheKey = `news_${symbol}_${fromDate}_${toDate}`;
  const cached = await readCache<NewsHeadline[]>(cacheKey);
  if (cached) return cached;

  const headlines = await fetchFinnhubNews(symbol, fromDate, toDate);
  await writeCache(cacheKey, headlines);
  return headlines;
}
