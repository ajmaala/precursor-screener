import type { NewsHeadline } from "@/types/news";

/**
 * Maps a ticker's sector to the macro categories most relevant to it, so macro news becomes a
 * sector-conditional signal rather than a flat constant applied identically to every ticker
 * (which wouldn't affect ranking at all — every score would shift by the same amount). Still a
 * placeholder heuristic, not validated against real outcomes, same spirit as every other
 * precursor weight — see MASTER_PROMPT.md.
 */
const SECTOR_MACRO_CATEGORIES: Record<string, string[]> = {
  Financials: ["Fed/Rates"],
  Energy: ["Geopolitical", "Global Markets"],
  "Mining (Gold)": ["Geopolitical", "Global Markets", "Inflation/CPI"],
  "Mining (Copper)": ["Geopolitical", "Global Markets", "Inflation/CPI"],
  Agriculture: ["Geopolitical", "Global Markets"],
};
const DEFAULT_CATEGORIES = ["Global Markets"];

/**
 * Counts today's macro headlines matching categories relevant to a ticker's sector, normalized
 * to a rough 0-1 scale (3+ relevant headlines = maxed out). Only meaningful for "today" — see
 * PrecursorFeatures.macroActivity for why this is never available for historical events.
 */
export function computeMacroActivity(sector: string, macroHeadlines: NewsHeadline[]): number {
  const relevantCategories = SECTOR_MACRO_CATEGORIES[sector] ?? DEFAULT_CATEGORIES;
  const count = macroHeadlines.filter((h) => h.tags.some((tag) => relevantCategories.includes(tag))).length;
  return Math.min(1, count / 3);
}
