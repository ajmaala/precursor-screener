import type { NewsHeadline } from "@/types/news";
import { tagHeadline } from "./keywords";
import { finnhubGet } from "@/lib/finnhub/client";

/**
 * Fetches real company headlines from Finnhub's free-tier company-news endpoint. Free tier
 * covers roughly the trailing 12 months of headlines (confirmed live — GME's real May 2024
 * event returned nothing, while events within the last year returned real results). Requires
 * FINNHUB_API_KEY — sign up free at finnhub.io.
 */
export async function fetchFinnhubNews(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<NewsHeadline[]> {
  const json = await finnhubGet<Array<{ headline: string; source: string; url: string; datetime: number }>>(
    "company-news",
    { symbol, from: fromDate, to: toDate }
  );

  return json
    .filter((item) => item.headline && item.url)
    .map((item) => ({
      headline: item.headline,
      source: item.source,
      url: item.url,
      publishedAt: new Date(item.datetime * 1000).toISOString(),
      tags: tagHeadline(item.headline),
    }))
    .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}
