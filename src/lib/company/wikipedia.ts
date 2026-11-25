/**
 * Fetches a company's plain-language description from Wikipedia's free, keyless REST summary
 * API. Chosen over inventing a description with the LLM (risk of hallucinated business facts,
 * especially for less-known names) and over Finnhub/Twelve Data's profile endpoints, neither of
 * which returns prose (Finnhub profile2 has structured fields only; Twelve Data's /profile is
 * paywalled on the free tier — confirmed live, same paywall pattern as its TSX data).
 *
 * Matching is best-effort by company name — some names won't resolve to the right page (or any
 * page). Returns null on any failure rather than guessing; the UI shows "description
 * unavailable" rather than silently omitting the section.
 */
export async function fetchWikipediaSummary(companyName: string): Promise<string | null> {
  const title = companyName
    .replace(/,?\s+(Inc\.?|Corp\.?|Corporation|Ltd\.?|LLC|Holdings|Co\.?|The)\s*$/i, "")
    .trim()
    .replace(/ /g, "_");

  try {
    const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
    if (!res.ok) return null;
    const json = await res.json();
    return json.extract ?? null;
  } catch {
    return null;
  }
}
