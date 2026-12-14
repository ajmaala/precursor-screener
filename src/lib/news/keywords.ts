/**
 * Deterministic keyword-matching catalyst tagger — not ML, not an LLM call. Whole-word
 * matching against a hand-written keyword list per category. This is a placeholder taxonomy,
 * the same spirit as the precursor engine's placeholder weights (see MASTER_PROMPT.md): a
 * starting point to make the pipeline work end to end, not a claim that this list is complete
 * or correctly weighted. Expect to refine categories/keywords once real headline volume from
 * real gainer events is visible.
 *
 * "Partnership/Contract" and "Product/Launch" keyword lists were expanded after a real test
 * against PLUG's actual Oct 2025 spike headlines ("Delivers First Electrolyzer...", "Ships
 * First Electrolyzer...") revealed the original lists missed common delivery/fulfillment
 * language — a good example of why this taxonomy needs iteration against real headlines rather
 * than being finalized by guesswork.
 */
export const CATALYST_CATEGORIES: Record<string, string[]> = {
  Earnings: ["earnings", "quarterly results", "revenue", "eps", "beats estimates", "misses estimates", "profit"],
  Guidance: ["guidance", "outlook", "forecast raised", "forecast cut", "raises guidance", "cuts guidance"],
  "FDA/Clinical": ["fda", "clinical trial", "phase 1", "phase 2", "phase 3", "approval", "breakthrough therapy", "trial results", "nda", "bla"],
  "M&A": ["acquire", "acquisition", "merger", "buyout", "takeover", "to be acquired", "deal to buy"],
  "Analyst Action": ["upgrade", "downgrade", "price target", "initiates coverage", "rating raised", "rating cut"],
  "Legal/Regulatory": ["lawsuit", "investigation", "settlement", "sec probe", "class action", "subpoena", "fined"],
  "Partnership/Contract": [
    "partnership", "contract awarded", "collaboration", "licensing deal", "joint venture",
    "supply agreement", "delivers", "delivery of", "ships first", "wins contract",
    "secures order", "receives order", "awarded contract",
  ],
  "Offering/Dilution": ["secondary offering", "stock offering", "dilution", "private placement", "convertible notes", "capital raise"],
  "Short Squeeze/Social": ["short squeeze", "reddit", "meme stock", "retail traders", "wallstreetbets", "short interest", "gamma squeeze"],
  "Product/Launch": ["launches", "unveils", "announces new", "release date", "debuts", "rolls out"],
  "Fed/Rates": ["federal reserve", "fed holds", "fed cuts", "fed raises", "interest rate", "rate decision", "fomc", "powell"],
  "Inflation/CPI": ["cpi", "inflation", "consumer price index", "ppi", "producer price"],
  "Jobs/Employment": ["jobs report", "unemployment", "nonfarm payroll", "jobless claims", "labor market"],
  Geopolitical: ["sanctions", "tariff", "trade war", "conflict", "geopolitical", "war", "ceasefire"],
  "Global Markets": ["global markets", "stocks tumble", "stocks rally", "market selloff", "wall street"],
};

/**
 * Whole-word match (with simple plural/past/-ing endings), not substring: plain `includes`
 * tagged "ZIM Integrated Shipping" as Inflation/CPI ("shi-PPI-ng") and "award" as war.
 */
export function keywordRegex(keyword: string): RegExp {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}(?:s|es|d|ed|ing)?\\b`, "i");
}

const CATEGORY_PATTERNS = Object.entries(CATALYST_CATEGORIES).map(
  ([category, keywords]) => [category, keywords.map(keywordRegex)] as const
);

export function tagHeadline(headline: string): string[] {
  const tags: string[] = [];
  for (const [category, patterns] of CATEGORY_PATTERNS) {
    if (patterns.some((re) => re.test(headline))) {
      tags.push(category);
    }
  }
  return tags;
}
