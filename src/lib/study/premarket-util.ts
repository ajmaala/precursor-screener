/**
 * Shared helpers for the pre-market study (New York time conversion, overnight news matching,
 * catalyst tagging). Used by the historical builder and the live candidates/forecast code.
 */
import { tagHeadline } from "@/lib/news/keywords";
import type { NewsItem } from "@/lib/data/alpaca-history";

// ---------- New York time helpers ----------

/** Minutes New York is behind UTC on a date (240 in EDT, 300 in EST). */
export function nyOffsetMinutes(date: string): number {
  const noonUtc = new Date(`${date}T12:00:00Z`);
  const nyHour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(noonUtc)
  );
  return (12 - nyHour) * 60;
}

export function etToIso(date: string, hhmm: string): string {
  return new Date(Date.parse(`${date}T${hhmm}:00Z`) + nyOffsetMinutes(date) * 60_000).toISOString();
}

/** Minutes after midnight New York time on `date`. */
export function etMinutes(iso: string, date: string): number {
  return (Date.parse(iso) - Date.parse(`${date}T00:00:00Z`)) / 60_000 - nyOffsetMinutes(date);
}

export const hhmmToMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function nyToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}


export const US_SYMBOL = /^[A-Z]{1,5}(\.[A-Z])?$/;

export interface SymbolNews {
  items: NewsItem[]; // oldest first
}

export function collectNews(news: NewsItem[], maxSymbolsPerItem: number): Map<string, SymbolNews> {
  const map = new Map<string, SymbolNews>();
  const sorted = [...news].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const item of sorted) {
    if (item.symbols.length === 0 || item.symbols.length > maxSymbolsPerItem) continue;
    for (const sym of item.symbols) {
      if (!US_SYMBOL.test(sym)) continue;
      const entry = map.get(sym) ?? { items: [] };
      entry.items.push(item);
      map.set(sym, entry);
    }
  }
  return map;
}

const NAME_STOP = new Set([
  "the", "inc", "corp", "corporation", "co", "company", "ltd", "limited", "plc", "holdings", "holding",
  "group", "class", "common", "stock", "shares", "ordinary", "adr", "ads", "sa", "ag", "nv", "se", "lp",
  "technologies", "technology", "international", "global", "and", "of", "new",
]);

/** First distinctive word of the company name, e.g. "Dogwood Therapeutics, Inc." -> "dogwood". */
export function nameKey(name: string): string | null {
  const words = name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  return words.find((w) => w.length >= 3 && !NAME_STOP.has(w)) ?? null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function mentionsCompany(item: NewsItem, symbol: string, name: string): boolean {
  const text = `${item.headline} ${item.summary ?? ""}`;
  const key = nameKey(name);
  if (key && new RegExp(`\\b${escapeRe(key)}`, "i").test(text)) return true;
  // Ticker in caps as a whole word, e.g. "(NASDAQ: DWTX)"; 1–2 letter tickers are too ambiguous.
  return symbol.length >= 3 && new RegExp(`\\b${escapeRe(symbol)}\\b`).test(text);
}

/**
 * Study-local supplements to tagHeadline (keywords.ts is shared, so not edited here): headline
 * wordings for results and reverse splits that its keyword list misses and that are common
 * among small-cap gappers.
 */
const EXTRA_TAGS: [string, RegExp][] = [
  [
    "Earnings",
    /\b(financial results|quarter(ly)? results|q[1-4]( \d{4})? results|(first|second|third|fourth)[- ]quarter|fiscal (year|q[1-4])|half[- ]year|interim results)\b/i,
  ],
  ["Reverse Split", /\breverse (stock )?split\b/i],
];

export function tagsFor(headline: string): string[] {
  const tags = tagHeadline(headline);
  for (const [tag, re] of EXTRA_TAGS) if (re.test(headline) && !tags.includes(tag)) tags.push(tag);
  return tags;
}
