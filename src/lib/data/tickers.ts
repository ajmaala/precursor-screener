import type { Ticker } from "@/types/market";
import { getVolatileUniverse, lookupSymbols } from "./tradingview";

/**
 * Core names that always stay in the universe: they have real, well-known historical spikes
 * (GME, AMC in particular), so the gainer explorer always has material even if the dynamic part
 * of the universe can't be loaded. Safe to import from client components (no server calls).
 */
export const coreUniverse: Ticker[] = [
  { symbol: "TSLA", name: "Tesla", exchange: "NASDAQ", sector: "Technology/EV" },
  { symbol: "GME", name: "GameStop", exchange: "NYSE", sector: "Retail" },
  { symbol: "AMC", name: "AMC Entertainment", exchange: "NYSE", sector: "Entertainment" },
  { symbol: "MARA", name: "MARA Holdings", exchange: "NASDAQ", sector: "Bitcoin Mining" },
  { symbol: "PLUG", name: "Plug Power", exchange: "NASDAQ", sector: "Clean Energy", benchmarkSymbol: "ICLN" },
  { symbol: "SNDL", name: "SNDL Inc.", exchange: "NASDAQ", sector: "Cannabis" },
  { symbol: "NVAX", name: "Novavax", exchange: "NASDAQ", sector: "Biotech", benchmarkSymbol: "XBI" },
  { symbol: "MRNA", name: "Moderna", exchange: "NASDAQ", sector: "Biotech", benchmarkSymbol: "XBI" },
  { symbol: "CVNA", name: "Carvana", exchange: "NYSE", sector: "Auto Retail" },
  { symbol: "OXY", name: "Occidental Petroleum", exchange: "NYSE", sector: "Energy", benchmarkSymbol: "XLE" },
  { symbol: "FCX", name: "Freeport-McMoRan", exchange: "NYSE", sector: "Mining (Copper)", benchmarkSymbol: "COPX" },
  { symbol: "NEM", name: "Newmont", exchange: "NYSE", sector: "Mining (Gold)", benchmarkSymbol: "GDX" },
  { symbol: "MOS", name: "The Mosaic Company", exchange: "NYSE", sector: "Agriculture", benchmarkSymbol: "MOO" },
  { symbol: "JPM", name: "JPMorgan Chase", exchange: "NYSE", sector: "Financials", benchmarkSymbol: "XLF" },
];

/** TradingView sector names → a sector ETF for the benchmark-correlation feature. */
const SECTOR_BENCHMARKS: Record<string, string> = {
  "Health Technology": "XBI",
  "Health Services": "XLV",
  "Energy Minerals": "XLE",
  "Industrial Services": "XLE",
  Finance: "XLF",
  "Technology Services": "XLK",
  "Electronic Technology": "SMH",
  "Non-Energy Minerals": "XME",
  "Retail Trade": "XRT",
  Utilities: "XLU",
  "Consumer Durables": "XLY",
  "Consumer Services": "XLY",
  "Producer Manufacturing": "XLI",
  Transportation: "IYT",
  Communications: "XLC",
  "Process Industries": "XLB",
};

const DYNAMIC_UNIVERSE_SIZE = 120;
const UNIVERSE_TTL_MS = 10 * 60 * 1000;
let universeMemo: { at: number; tickers: Promise<Ticker[]> } | null = null;

/**
 * Full scan universe: the core list plus this month's most volatile liquid US names from the
 * TradingView market scan. Falls back to just the core list if the scan is unavailable.
 */
export function getUniverse(): Promise<Ticker[]> {
  if (universeMemo && Date.now() - universeMemo.at < UNIVERSE_TTL_MS) return universeMemo.tickers;
  const tickers = (async () => {
    // Copies, so filling in market caps never mutates the shared core list.
    const merged = new Map<string, Ticker>(coreUniverse.map((t) => [t.symbol, { ...t }]));
    try {
      const coreRows = await lookupSymbols(coreUniverse.map((t) => t.symbol));
      for (const r of coreRows) {
        const t = merged.get(r.symbol);
        if (t) t.marketCap = r.marketCap;
      }
    } catch (err) {
      console.error("[universe] core market-cap lookup failed:", err);
    }
    try {
      const rows = await getVolatileUniverse(DYNAMIC_UNIVERSE_SIZE);
      for (const r of rows) {
        if (merged.has(r.symbol)) {
          merged.get(r.symbol)!.marketCap = r.marketCap;
          continue;
        }
        merged.set(r.symbol, {
          symbol: r.symbol,
          name: r.name,
          exchange: r.exchange,
          sector: r.sector,
          benchmarkSymbol: SECTOR_BENCHMARKS[r.sector],
          marketCap: r.marketCap,
        });
      }
    } catch (err) {
      console.error("[universe] TradingView scan failed, using core list only:", err);
    }
    return [...merged.values()];
  })();
  universeMemo = { at: Date.now(), tickers };
  return tickers;
}

/** Synchronous lookup in the core list only; for client components. */
export function getCoreTicker(symbol: string): Ticker | undefined {
  return coreUniverse.find((t) => t.symbol === symbol);
}

/** Any US-listed symbol: core list, then the universe, then a direct TradingView lookup. */
export async function getTicker(symbol: string): Promise<Ticker | undefined> {
  const fromUniverse = (await getUniverse()).find((t) => t.symbol === symbol);
  if (fromUniverse) return fromUniverse;
  try {
    const [row] = await lookupSymbols([symbol]);
    if (row && row.symbol === symbol) {
      return {
        symbol: row.symbol,
        name: row.name,
        exchange: row.exchange,
        sector: row.sector,
        benchmarkSymbol: SECTOR_BENCHMARKS[row.sector],
        marketCap: row.marketCap,
      };
    }
  } catch (err) {
    console.error(`[tickers] lookup failed for ${symbol}:`, err);
  }
  return undefined;
}

/** Universe members sharing a sector tag (for the sector market-cap panel). */
export async function getPeersInSector(sector: string): Promise<Ticker[]> {
  return (await getUniverse()).filter((t) => t.sector === sector);
}
