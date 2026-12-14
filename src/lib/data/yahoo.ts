import type { Bar } from "@/types/market";

/**
 * Yahoo Finance's chart endpoint: no key, ~10 years of daily bars per request. Unofficial and it
 * blocks clients that hammer it, so requests go through a small concurrency limiter. Used as the
 * no-key fallback when Alpaca isn't configured or doesn't have a symbol.
 */

const MAX_CONCURRENT = 4;
let active = 0;
const queue: (() => void)[] = [];

async function withLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => queue.push(resolve));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

/** Yahoo writes share classes with a dash (BRK-B) where Alpaca/TradingView use a dot. */
function toYahooSymbol(symbol: string): string {
  if (symbol.includes("=") || symbol.startsWith("^")) return symbol; // futures/indices as-is
  return symbol.replace(/\./g, "-");
}

interface YahooChart {
  chart: {
    result?: {
      timestamp?: number[];
      meta?: { gmtoffset?: number };
      indicators: { quote: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }[] };
    }[];
    error?: { description?: string } | null;
  };
}

export function fetchYahooDailyBars(symbol: string): Promise<Bar[]> {
  return withLimit(async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      toYahooSymbol(symbol)
    )}?range=10y&interval=1d&events=split`;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, cache: "no-store" });
    if (!res.ok) throw new Error(`Yahoo error for ${symbol}: HTTP ${res.status}`);
    const json = (await res.json()) as YahooChart;
    const result = json.chart.result?.[0];
    if (!result?.timestamp) {
      throw new Error(`Yahoo error for ${symbol}: ${json.chart.error?.description ?? "no data"}`);
    }
    const q = result.indicators.quote[0];
    const offset = result.meta?.gmtoffset ?? 0;
    const bars: Bar[] = [];
    result.timestamp.forEach((ts, i) => {
      const [open, high, low, close] = [q.open[i], q.high[i], q.low[i], q.close[i]];
      // Missing days come back as nulls; drop them rather than interpolate (see events.ts).
      if (open == null || high == null || low == null || close == null) return;
      bars.push({
        date: new Date((ts + offset) * 1000).toISOString().slice(0, 10),
        open,
        high,
        low,
        close,
        volume: q.volume[i] ?? 0,
      });
    });
    return bars;
  });
}
