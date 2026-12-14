import type { Bar, LiveQuote } from "@/types/market";

/**
 * Alpaca market data (free with a paper-trading account; set ALPACA_API_KEY_ID and
 * ALPACA_API_SECRET_KEY). Free plan: 200 requests/min, daily history back to 2016 from the
 * full consolidated tape (SIP) for anything older than 15 minutes, and live quotes from the IEX
 * exchange only. A single bars request can cover many symbols, which is what lets the scanner
 * load a 100+ name universe in a few requests instead of one per ticker.
 */

const DATA_URL = "https://data.alpaca.markets";

export function alpacaConfigured(): boolean {
  return Boolean(process.env.ALPACA_API_KEY_ID && process.env.ALPACA_API_SECRET_KEY);
}

async function alpacaGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const qs = new URLSearchParams(params);
  const res = await fetch(`${DATA_URL}${path}?${qs.toString()}`, {
    headers: {
      "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID ?? "",
      "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET_KEY ?? "",
    },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Alpaca error (${path}): HTTP ${res.status} ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** Alpaca's symbol format uses a dot for share classes (BRK.B), same as TradingView. */
function toBar(b: AlpacaBar): Bar {
  // Daily bars are stamped at midnight New York time (04:00/05:00 UTC), so the UTC date is the
  // trading date.
  return { date: b.t.slice(0, 10), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v };
}

/**
 * Daily split-adjusted bars for many symbols at once (2016 to now). The free plan rejects SIP
 * queries that reach into the last 15 minutes, so the window ends 16 minutes ago.
 */
export async function fetchAlpacaDailyBarsMany(symbols: string[]): Promise<Map<string, Bar[]>> {
  const out = new Map<string, Bar[]>();
  // Alpaca's free history starts in 2016; going back that far keeps the 2021 meme-stock
  // squeezes (GME, AMC) in the gainer explorer.
  const start = new Date("2016-01-01T00:00:00Z");
  const end = new Date(Date.now() - 16 * 60_000);

  // Chunked so one bad symbol (delisted, unsupported) only costs its own chunk.
  for (let i = 0; i < symbols.length; i += 50) {
    const chunk = symbols.slice(i, i + 50);
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = {
        symbols: chunk.join(","),
        timeframe: "1Day",
        start: start.toISOString(),
        end: end.toISOString(),
        adjustment: "split",
        feed: "sip",
        limit: "10000",
      };
      if (pageToken) params.page_token = pageToken;
      const json = await alpacaGet<{ bars: Record<string, AlpacaBar[]> | null; next_page_token: string | null }>(
        "/v2/stocks/bars",
        params
      );
      for (const [sym, bars] of Object.entries(json.bars ?? {})) {
        const list = out.get(sym) ?? [];
        list.push(...bars.map(toBar));
        out.set(sym, list);
      }
      pageToken = json.next_page_token ?? undefined;
    } while (pageToken);
  }

  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

export interface IntradayBar {
  time: string; // ISO timestamp
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const INTRADAY_TIMEFRAMES = ["1Min", "5Min", "15Min", "30Min", "1Hour"] as const;
export type IntradayTimeframe = (typeof INTRADAY_TIMEFRAMES)[number];

/**
 * Intraday bars for the last `sessions` New York trading days (pre-market and after-hours
 * included) from the free real-time IEX feed. Volume is IEX-only, so it undercounts the whole
 * market; prices track the consolidated tape closely.
 */
export async function fetchAlpacaIntradayBars(
  symbol: string,
  timeframe: IntradayTimeframe = "5Min",
  sessions = 1
): Promise<IntradayBar[]> {
  // Calendar-day lookback with slack for weekends/holidays; trimmed to `sessions` below.
  const start = new Date(Date.now() - (Math.ceil(sessions * 1.5) + 4) * 86_400_000).toISOString();
  const bars: AlpacaBar[] = [];
  let pageToken: string | undefined;
  do {
    const params: Record<string, string> = {
      symbols: symbol,
      timeframe,
      start,
      feed: "iex",
      limit: "10000",
    };
    if (pageToken) params.page_token = pageToken;
    const json = await alpacaGet<{ bars: Record<string, AlpacaBar[]> | null; next_page_token: string | null }>(
      "/v2/stocks/bars",
      params
    );
    bars.push(...(json.bars?.[symbol] ?? []));
    pageToken = json.next_page_token ?? undefined;
  } while (pageToken && bars.length < 50_000);
  if (bars.length === 0) return [];

  const nyDay = (t: string) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const days = [...new Set(bars.map((b) => nyDay(b.t)))].slice(-sessions);
  const keep = new Set(days);
  return bars
    .filter((b) => keep.has(nyDay(b.t)))
    .map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
}

interface AlpacaSnapshot {
  latestTrade?: { t: string; p: number };
  dailyBar?: { c: number };
  prevDailyBar?: { c: number };
}

/** Real-time last-trade prices from the free IEX feed. */
export async function fetchAlpacaSnapshots(symbols: string[]): Promise<LiveQuote[]> {
  if (symbols.length === 0) return [];
  const json = await alpacaGet<Record<string, AlpacaSnapshot>>("/v2/stocks/snapshots", {
    symbols: symbols.join(","),
    feed: "iex",
  });
  const quotes: LiveQuote[] = [];
  for (const [symbol, snap] of Object.entries(json)) {
    const price = snap.latestTrade?.p ?? snap.dailyBar?.c;
    if (price == null) continue;
    const prev = snap.prevDailyBar?.c;
    quotes.push({
      symbol,
      price,
      changePct: prev ? price / prev - 1 : null,
      time: snap.latestTrade?.t ?? null,
      source: "alpaca-iex",
    });
  }
  return quotes;
}
