import type { Bar } from "@/types/market";

/**
 * Fetches real daily OHLCV history from Twelve Data's documented REST API (free tier: 800
 * requests/day, 8 requests/minute). Requires TWELVEDATA_API_KEY — sign up free at
 * twelvedata.com. Chosen after Stooq (blocked by a JS bot-challenge) and Yahoo's unofficial
 * chart API (rate-limited into uselessness under real sequential use) both failed in practice
 * — see MASTER_PROMPT.md data strategy notes.
 *
 * Confirmed live: Twelve Data auto-resolves US symbols (NASDAQ/NYSE) without needing an
 * exchange param, but its free tier paywalls non-US exchanges entirely (TSX/TSXV symbols
 * return a 404 pointing at a paid plan) — this is why the MVP universe is US-listed only.
 */
export async function fetchTwelveDataDailyBars(symbol: string): Promise<Bar[]> {
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) {
    throw new Error("TWELVEDATA_API_KEY is not set (see .env.example).");
  }

  const params = new URLSearchParams({
    symbol,
    interval: "1day",
    outputsize: "1250", // roughly 5 years of trading days
    apikey: apiKey,
  });

  const res = await fetch(`https://api.twelvedata.com/time_series?${params.toString()}`);
  const json = await res.json();

  if (json.status === "error" || json.code >= 400) {
    throw new Error(`Twelve Data error for ${symbol}: ${json.message ?? res.status}`);
  }

  const values: Array<{
    datetime: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume?: string;
  }> = json.values ?? [];

  // Spot forex/commodity instruments (e.g. XAU/USD) have NO volume field at all — it's an OTC
  // market, not an exchange with reported volume. Every bar was silently getting filtered out
  // here because Number(undefined) is NaN, which failed the finite-number check below. Only
  // price fields are required; volume defaults to 0 when genuinely absent (not a data error).
  const bars: Bar[] = values
    .map((v) => ({
      date: v.datetime,
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
      volume: v.volume != null ? Number(v.volume) : 0,
    }))
    .filter((bar) => [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite));

  return bars.sort((a, b) => a.date.localeCompare(b.date));
}
