import type { Ticker } from "@/types/market";

/**
 * Placeholder MVP universe — US-listed names spanning multiple sectors, chosen to include
 * several with real, well-known historical single-day spikes (GME, AMC in particular) so the
 * gainer-event scanner has real material to find. This is NOT a systematically-derived
 * "bounded liquid-name subset" (see MASTER_PROMPT.md) — just enough real, verified-fetchable
 * tickers to exercise the pipeline end to end.
 *
 * Scope note: this MVP is US-listed only. TSX/TSXV was the original target, but every free data
 * source tried during scaffolding either got blocked (Stooq), rate-limited into uselessness
 * under real use (Yahoo), or paywalls non-US exchanges on its free tier (Twelve Data, confirmed
 * live). Revisit TSX/TSXV once a paid or otherwise-viable data path exists — see
 * MASTER_PROMPT.md Data Strategy.
 *
 * `benchmarkSymbol` values are real, verified-fetchable sector ETFs (tested live against
 * Twelve Data). Left undefined where no clean single-ETF match exists rather than guessing.
 */
export const universe: Ticker[] = [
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

export function getTicker(symbol: string): Ticker | undefined {
  return universe.find((t) => t.symbol === symbol);
}

/**
 * Tickers sharing a sector tag, for aggregating a "sector market cap" — note most sectors in
 * this placeholder universe have exactly one member (Biotech is the only one with two: NVAX,
 * MRNA), so the resulting total is usually just that single company's market cap, not a
 * meaningful real-world sector size. See CompanyProfilePanel for how this is disclosed in the UI.
 */
export function getPeersInSector(sector: string): Ticker[] {
  return universe.filter((t) => t.sector === sector);
}
