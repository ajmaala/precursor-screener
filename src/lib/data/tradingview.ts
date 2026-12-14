import type { Exchange, MarketRow } from "@/types/market";

/**
 * Whole-US-market scan via TradingView's screener endpoint (the one their website's stock
 * screener uses; see github.com/shner-elmo/TradingView-Screener). No API key. Without a login,
 * prices are 15 minutes delayed. One request returns any slice of ~5,700 NYSE/NASDAQ/AMEX
 * stocks with price, % change, relative volume, float, etc., which is what makes whole-market
 * mover detection possible on a free stack.
 *
 * Unofficial: it can change or start refusing heavy use without notice, so every caller
 * treats a failure here as "no data" rather than crashing the page.
 */

const SCAN_URL = "https://scanner.tradingview.com/america/scan";

const COLUMNS = [
  "name",
  "description",
  "exchange",
  "sector",
  "close",
  "change",
  "volume",
  "relative_volume_10d_calc",
  "average_volume_30d_calc",
  "market_cap_basic",
  "premarket_change",
  "float_shares_outstanding",
  "premarket_close",
  "premarket_volume",
] as const;

type Filter = { left: string; operation: string; right: unknown };

const BASE_FILTERS: Filter[] = [
  { left: "type", operation: "equal", right: "stock" },
  { left: "subtype", operation: "in_range", right: ["common", "foreign-issuer"] },
  { left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE", "AMEX"] },
];

export interface ScanOptions {
  filters?: Filter[];
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  limit?: number;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toRow(d: unknown[]): MarketRow | null {
  const [name, description, exchange, sector, close, change, volume, relVol, avgVol, mcap, pre, float, preClose, preVol] = d;
  const price = num(close);
  if (typeof name !== "string" || price === null) return null;
  const changePct = num(change);
  const premarket = num(pre);
  return {
    symbol: name,
    name: typeof description === "string" ? description : name,
    exchange: (exchange as Exchange) ?? "NASDAQ",
    sector: typeof sector === "string" && sector ? sector : "Unknown",
    price,
    changePct: changePct !== null ? changePct / 100 : 0,
    volume: num(volume) ?? 0,
    relativeVolume: num(relVol),
    avgVolume30d: num(avgVol),
    marketCap: num(mcap),
    premarketChangePct: premarket !== null ? premarket / 100 : null,
    floatShares: num(float),
    premarketPrice: num(preClose),
    premarketVolume: num(preVol),
  };
}

// Short in-memory cache so several pages/components rendering at once share one request.
const memo = new Map<string, { at: number; rows: Promise<MarketRow[]> }>();
const MEMO_TTL_MS = 60_000;

export function scanMarket(options: ScanOptions = {}): Promise<MarketRow[]> {
  const body = {
    columns: COLUMNS,
    filter: [...BASE_FILTERS, ...(options.filters ?? [])],
    sort: { sortBy: options.sortBy ?? "change", sortOrder: options.sortOrder ?? "desc" },
    range: [0, options.limit ?? 50],
  };
  const key = JSON.stringify(body);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.rows;

  const rows = (async () => {
    const res = await fetch(SCAN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: key,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`TradingView scan failed: HTTP ${res.status}`);
    const json = (await res.json()) as { data?: { d: unknown[] }[] };
    return (json.data ?? []).map((r) => toRow(r.d)).filter((r): r is MarketRow => r !== null);
  })();
  memo.set(key, { at: Date.now(), rows });
  rows.catch(() => memo.delete(key));
  return rows;
}

/** TradingView's sector names, for sector filter dropdowns on whole-market views. */
export const MARKET_SECTORS = [
  "Commercial Services",
  "Communications",
  "Consumer Durables",
  "Consumer Non-Durables",
  "Consumer Services",
  "Distribution Services",
  "Electronic Technology",
  "Energy Minerals",
  "Finance",
  "Health Services",
  "Health Technology",
  "Industrial Services",
  "Miscellaneous",
  "Non-Energy Minerals",
  "Process Industries",
  "Producer Manufacturing",
  "Retail Trade",
  "Technology Services",
  "Transportation",
  "Utilities",
] as const;

/**
 * Today's biggest % gainers or losers across the whole market, liquidity-filtered. Pass a
 * TradingView sector name (see MARKET_SECTORS) to rank within that sector only.
 */
export function getTopMovers(
  direction: "gainers" | "losers",
  limit = 20,
  minVolume = 500_000,
  sector?: string | null
) {
  return scanMarket({
    filters: [
      { left: "volume", operation: "egreater", right: minVolume },
      { left: "close", operation: "egreater", right: 0.5 },
      { left: "change", operation: direction === "gainers" ? "greater" : "less", right: 0 },
      ...(sector ? [{ left: "sector", operation: "equal", right: sector }] : []),
    ],
    sortBy: "change",
    sortOrder: direction === "gainers" ? "desc" : "asc",
    limit,
  });
}

/**
 * Today's biggest PRE-MARKET movers (04:00–09:30 ET), ranked by pre-market change vs the prior
 * close. Before the open, TradingView's `change` field still holds the previous session's move,
 * so this is the only "today" ranking available until 9:30.
 */
export function getPremarketMovers(
  direction: "gainers" | "losers",
  limit = 20,
  minPremarketVolume = 50_000,
  sector?: string | null
) {
  return scanMarket({
    filters: [
      { left: "premarket_volume", operation: "egreater", right: minPremarketVolume },
      { left: "close", operation: "egreater", right: 0.5 },
      // At least a 1% move, so a quiet morning doesn't list +0.1% names as "big" movers.
      { left: "premarket_change", operation: direction === "gainers" ? "greater" : "less", right: direction === "gainers" ? 1 : -1 },
      ...(sector ? [{ left: "sector", operation: "equal", right: sector }] : []),
    ],
    sortBy: "premarket_change",
    sortOrder: direction === "gainers" ? "desc" : "asc",
    limit,
  });
}

/**
 * The scanner's dynamic universe: the most volatile liquid names this month. Volatile because
 * that's the audience (big-gainer hunting); liquid ($1+, 1M+ avg shares, $50M+ cap) so the
 * daily history is clean enough to read patterns from.
 */
export function getVolatileUniverse(limit = 120) {
  return scanMarket({
    filters: [
      { left: "close", operation: "egreater", right: 1 },
      { left: "average_volume_30d_calc", operation: "egreater", right: 1_000_000 },
      { left: "market_cap_basic", operation: "egreater", right: 50_000_000 },
    ],
    sortBy: "Volatility.M",
    sortOrder: "desc",
    limit,
  });
}

/** Looks up specific symbols (e.g. the user's watchlist) in one request. */
export async function lookupSymbols(symbols: string[]): Promise<MarketRow[]> {
  if (symbols.length === 0) return [];
  return scanMarket({
    filters: [{ left: "name", operation: "in_range", right: symbols }],
    limit: symbols.length + 5,
  });
}
