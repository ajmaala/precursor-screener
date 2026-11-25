import type { NewsHeadline } from "@/types/news";
import { tagHeadline } from "./keywords";
import { finnhubGet } from "@/lib/finnhub/client";
import { readCache, writeCache } from "@/lib/data/cache";

interface FinnhubGeneralNewsItem {
  headline: string;
  source: string;
  url: string;
  datetime: number;
}

/**
 * Fetches general market/macro news (Fed, inflation, geopolitical, broad market moves) via
 * Finnhub's general news category. Confirmed live: this endpoint ignores `from`/`to` params
 * entirely and always returns only the last few days — there is no historical range here, so
 * this can only ever represent "current" macro context, never a past date. That's why macro
 * context is wired into the forward scanner (today's scoring) and not retrofitted into
 * historical gainer events, which would require macro data for arbitrary past dates that this
 * free tier simply doesn't provide.
 */
async function fetchMacroNews(): Promise<NewsHeadline[]> {
  const json = await finnhubGet<FinnhubGeneralNewsItem[]>("news", { category: "general" });

  return json
    .filter((item) => item.headline && item.url)
    .map((item) => ({
      headline: item.headline,
      source: item.source,
      url: item.url,
      publishedAt: new Date(item.datetime * 1000).toISOString(),
      tags: tagHeadline(item.headline),
    }))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/** Cached per hour — this is "current" news, not a stable historical fetch, so it shouldn't be cached indefinitely like company headlines are. */
export async function getMacroNews(): Promise<NewsHeadline[]> {
  const hourBucket = new Date().toISOString().slice(0, 13);
  const cacheKey = `macro_news_${hourBucket}`;
  const cached = await readCache<NewsHeadline[]>(cacheKey);
  if (cached) return cached;

  const headlines = await fetchMacroNews();
  await writeCache(cacheKey, headlines);
  return headlines;
}
