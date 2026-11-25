export interface CompanyProfile {
  name: string;
  description: string | null; // from Wikipedia; null if no page/match found
  industry: string | null; // Finnhub's official industry classification
  exchange: string | null;
  website: string | null;
  ipoDate: string | null;
  marketCapitalization: number | null; // millions USD, per Finnhub convention
}

/** Values are null where Finnhub has no data (e.g. PE is null for loss-making companies — a real "not applicable", not a fetch failure). */
export interface Fundamentals {
  peTTM: number | null;
  epsTTM: number | null;
  marketCapitalization: number | null; // millions USD
  week52High: number | null;
  week52Low: number | null;
  beta: number | null;
  dividendYieldTTM: number | null; // percent
  avgVolume10Day: number | null; // millions of shares
  avgVolume3Month: number | null; // millions of shares
}
