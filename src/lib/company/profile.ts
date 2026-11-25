import type { CompanyProfile } from "@/types/company";
import { finnhubGet } from "@/lib/finnhub/client";
import { fetchWikipediaSummary } from "./wikipedia";
import { readCache, writeCache } from "@/lib/data/cache";

interface FinnhubProfile2 {
  name?: string;
  exchange?: string;
  ipo?: string;
  marketCapitalization?: number;
  finnhubIndustry?: string;
  weburl?: string;
}

async function fetchCompanyProfile(symbol: string, displayName: string): Promise<CompanyProfile> {
  const [finnhub, description] = await Promise.all([
    finnhubGet<FinnhubProfile2>("stock/profile2", { symbol }),
    fetchWikipediaSummary(displayName),
  ]);

  return {
    name: finnhub.name ?? displayName,
    description,
    industry: finnhub.finnhubIndustry ?? null,
    exchange: finnhub.exchange ?? null,
    website: finnhub.weburl ?? null,
    ipoDate: finnhub.ipo ?? null,
    marketCapitalization: finnhub.marketCapitalization ?? null,
  };
}

/** Cached indefinitely per symbol — profile/description data changes rarely enough that this is fine for an MVP. */
export async function getCompanyProfile(symbol: string, displayName: string): Promise<CompanyProfile | null> {
  const cacheKey = `profile_${symbol}`;
  const cached = await readCache<CompanyProfile>(cacheKey);
  if (cached) return cached;

  try {
    const profile = await fetchCompanyProfile(symbol, displayName);
    await writeCache(cacheKey, profile);
    return profile;
  } catch {
    return null;
  }
}
