import type { InsiderRole } from "@/types/insider";
import { readCache, writeCache } from "@/lib/data/cache";

/**
 * Real insider titles from SEC EDGAR directly — Finnhub's insider-transactions endpoint has no
 * title/role field at all (confirmed live). Each Finnhub transaction does carry a real SEC
 * accession number, which lets us fetch the actual Form 4 XML filing and read its
 * <reportingOwnerRelationship> block. Confirmed live against PLUG: Andy Marsh's 2025-10-03
 * filing shows isOfficer=1, officerTitle=CEO, isDirector=1 — this is the real, legally-filed
 * title, not an inference.
 *
 * SEC asks that automated requests send a descriptive User-Agent with contact info
 * (configure SEC_EDGAR_USER_AGENT in .env.local for production use — this default is a
 * placeholder, not a real contact).
 */
const USER_AGENT = process.env.SEC_EDGAR_USER_AGENT || "Precursor-App (unconfigured-contact@example.com)";

async function getCikMap(): Promise<Record<string, string>> {
  const cached = await readCache<Record<string, string>>("sec_cik_map");
  if (cached) return cached;

  const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`SEC ticker list fetch failed: HTTP ${res.status}`);
  const json: Record<string, { cik_str: number; ticker: string; title: string }> = await res.json();

  const map: Record<string, string> = {};
  for (const entry of Object.values(json)) {
    map[entry.ticker] = String(entry.cik_str);
  }
  await writeCache("sec_cik_map", map);
  return map;
}

export async function getCikForSymbol(symbol: string): Promise<string | null> {
  try {
    const map = await getCikMap();
    return map[symbol] ?? null;
  } catch {
    return null;
  }
}

async function findFormXmlUrl(cik: string, accessionId: string): Promise<string | null> {
  const accessionNoDash = accessionId.replace(/-/g, "");
  const dirUrl = `https://www.sec.gov/Archives/edgar/data/${cik}/${accessionNoDash}/`;
  const res = await fetch(dirUrl, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) return null;
  const html = await res.text();
  const match = html.match(/href="([^"]+\.xml)"/);
  return match ? `https://www.sec.gov${match[1]}` : null;
}

/** Fetches and parses the real reporting-owner title/relationship for one Form 4 filing. Cached indefinitely — filings don't change. */
export async function getInsiderRole(symbol: string, accessionId: string): Promise<InsiderRole | null> {
  const cacheKey = `insider_role_${accessionId}`;
  const cached = await readCache<InsiderRole>(cacheKey);
  if (cached) return cached;

  try {
    const cik = await getCikForSymbol(symbol);
    if (!cik) return null;

    const xmlUrl = await findFormXmlUrl(cik, accessionId);
    if (!xmlUrl) return null;

    const res = await fetch(xmlUrl, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) return null;
    const xml = await res.text();

    const officerTitle = xml.match(/<officerTitle>([^<]*)<\/officerTitle>/)?.[1]?.trim();
    const isDirector = xml.match(/<isDirector>(\d)<\/isDirector>/)?.[1] === "1";
    const isOfficer = xml.match(/<isOfficer>(\d)<\/isOfficer>/)?.[1] === "1";
    const isTenPercentOwner = xml.match(/<isTenPercentOwner>(\d)<\/isTenPercentOwner>/)?.[1] === "1";

    const role: InsiderRole = {
      title: officerTitle || (isDirector ? "Director" : isTenPercentOwner ? "10% Owner" : "Insider"),
      isDirector,
      isOfficer,
      isTenPercentOwner,
    };
    await writeCache(cacheKey, role);
    return role;
  } catch {
    return null;
  }
}
