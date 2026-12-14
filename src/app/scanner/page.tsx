import type { Metadata } from "next";
import Link from "next/link";
import { getUniverse } from "@/lib/data/tickers";
import { getDailyBarsMany } from "@/lib/data/bars";
import { lookupSymbols } from "@/lib/data/tradingview";
import { marketClock } from "@/lib/data/session";
import { computeFeatures } from "@/lib/precursor/features";
import { computePrecursorScore } from "@/lib/precursor/engine";
import { defaultPrecursorConfig } from "@/lib/precursor/config";
import { computeMacroActivity } from "@/lib/precursor/macro";
import { getMacroNews } from "@/lib/news/macro";
import { getInsiderSentiment, normalizeMspr } from "@/lib/company/insider";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SectorFilter } from "@/components/SectorFilter";
import type { PrecursorScore } from "@/types/precursor";
import type { Bar, MarketRow, Ticker } from "@/types/market";

export const metadata: Metadata = {
  title: "Forward Precursor Scanner",
  description: "Today’s US stocks whose recent price and volume resemble the setups seen before past big gainers.",
};


export const revalidate = 0; // forward scanner should reflect the most recent available bars
export const dynamic = "force-dynamic";

/** Finnhub is throttled (~55/min), so insider sentiment is only fetched for the top names. */
const INSIDER_TOP_N = 25;

function daysBefore(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

interface ScanRow {
  ticker: Ticker;
  score: PrecursorScore;
  live: MarketRow | null;
}

interface ScanContext {
  ticker: Ticker;
  bars: Bar[];
  benchmarkBars: Bar[] | null;
  macroActivity: number;
}

function scoreFor(ctx: ScanContext, insiderActivity: number | null): PrecursorScore | null {
  const asOfIndex = ctx.bars.length - 1;
  const features = computeFeatures(
    ctx.bars,
    asOfIndex,
    defaultPrecursorConfig,
    ctx.benchmarkBars,
    ctx.macroActivity,
    insiderActivity
  );
  if (!features) return null;
  return computePrecursorScore(ctx.ticker.symbol, ctx.bars[asOfIndex].date, features, defaultPrecursorConfig);
}

async function scanUniverse(): Promise<{ rows: ScanRow[]; scanned: number; sectors: string[] }> {
  const today = new Date().toISOString().slice(0, 10);
  const universe = await getUniverse();
  const symbols = universe.map((t) => t.symbol);
  const benchmarks = [...new Set(universe.map((t) => t.benchmarkSymbol).filter((s): s is string => !!s))];

  // One batched bars call for tickers + benchmarks; live context and macro news in parallel.
  const [barsMap, liveRows, macroNews] = await Promise.all([
    getDailyBarsMany([...symbols, ...benchmarks]),
    lookupSymbols(symbols).catch((err) => {
      console.error("[scanner] TradingView lookup failed:", err);
      return [] as MarketRow[];
    }),
    getMacroNews().catch(() => []),
  ]);
  const liveBySymbol = new Map(liveRows.map((r) => [r.symbol, r] as const));

  // Pass 1: every ticker, no insider data.
  const scored: { ctx: ScanContext; score: PrecursorScore }[] = [];
  for (const ticker of universe) {
    try {
      const bars = barsMap.get(ticker.symbol);
      if (!bars || bars.length < defaultPrecursorConfig.lookbackWindows.long + 5) continue;
      const benchRaw = ticker.benchmarkSymbol ? barsMap.get(ticker.benchmarkSymbol) : undefined;
      const ctx: ScanContext = {
        ticker,
        bars,
        benchmarkBars: benchRaw && benchRaw.length > 0 ? benchRaw : null,
        macroActivity: computeMacroActivity(ticker.sector, macroNews),
      };
      const score = scoreFor(ctx, null);
      if (score) scored.push({ ctx, score });
    } catch (err) {
      // One ticker failing shouldn't take down the whole scan.
      console.error(`[scanner] scoring failed for ${ticker.symbol}:`, err);
    }
  }
  scored.sort((a, b) => b.score.composite - a.score.composite);

  // Pass 2: insider sentiment for the top names only (Finnhub rate limit), then rescore.
  if (process.env.FINNHUB_API_KEY) {
    for (const entry of scored.slice(0, INSIDER_TOP_N)) {
      try {
        const months = await getInsiderSentiment(entry.ctx.ticker.symbol, daysBefore(today, 90), today);
        const mostRecent = months[months.length - 1];
        if (!mostRecent) continue;
        const rescored = scoreFor(entry.ctx, normalizeMspr(mostRecent.mspr));
        if (rescored) entry.score = rescored;
      } catch (err) {
        console.error(`[scanner] insider fetch failed for ${entry.ctx.ticker.symbol}:`, err);
      }
    }
    scored.sort((a, b) => b.score.composite - a.score.composite);
  }

  return {
    rows: scored.map(({ ctx, score }) => ({
      ticker: ctx.ticker,
      score,
      live: liveBySymbol.get(ctx.ticker.symbol) ?? null,
    })),
    scanned: universe.length,
    sectors: [...new Set(universe.map((t) => t.sector).filter((s): s is string => !!s))].sort(),
  };
}

/** Visual-only heatmap, not a claim of statistical significance — see MASTER_PROMPT.md "Precursor parameters". */
function scoreColor(composite: number): string {
  if (composite >= 0.6) return "text-emerald-400";
  if (composite >= 0.4) return "text-neutral-200";
  return "text-neutral-500";
}

function formatFeature(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(2);
}

function formatChange(pct: number | null | undefined) {
  if (pct === null || pct === undefined) return <span className="text-neutral-600">n/a</span>;
  const cls = pct > 0 ? "text-emerald-400" : pct < 0 ? "text-red-400" : "text-neutral-400";
  return (
    <span className={cls}>
      {pct > 0 ? "+" : ""}
      {(pct * 100).toFixed(2)}%
    </span>
  );
}

function formatPremarketPrice(price: number | null | undefined) {
  if (price === null || price === undefined) return <span className="text-neutral-600">–</span>;
  return <>${price.toFixed(price < 1 ? 4 : 2)}</>;
}

function formatPremarket(pct: number | null | undefined) {
  if (pct === null || pct === undefined) return <span className="text-neutral-600">–</span>;
  const cls = pct > 0 ? "text-emerald-400" : pct < 0 ? "text-red-400" : "text-neutral-400";
  return (
    <span className={cls}>
      {pct > 0 ? "+" : ""}
      {(pct * 100).toFixed(1)}%
    </span>
  );
}

export default async function ScannerPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const sectorParam = Array.isArray(sp.sector) ? sp.sector[0] : sp.sector;
  const sector = sectorParam ? sectorParam : null;
  // Filtering happens after the (shared) scan, so choosing a sector never triggers extra fetches.
  const { rows: allRows, scanned, sectors } = await scanUniverse();
  const rows = sector ? allRows.filter((r) => r.ticker.sector === sector) : allRows;
  // Until the 9:30 open the regular-session change still describes the previous session;
  // today's move is in the pre-market columns.
  const { phase } = marketClock();
  const sessionDay = phase === "open" || phase === "afterhours" ? "Today" : "Prev day";

  return (
    <div className="p-6 space-y-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-lg font-semibold">Forward Precursor Scanner</h1>
          <div className="flex items-center gap-3">
            <SectorFilter sectors={sectors} current={sector} />
            <AutoRefresh seconds={300} />
          </div>
        </div>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Today&apos;s universe ranked by resemblance to historical pre-spike windows. This is an
          odds/setup signal, not a prediction — most flagged names will not spike.
        </p>
        <p className="text-xs text-neutral-500">
          {sector ? `${rows.length} of ${allRows.length} tickers (${sector}) · ` : ""}
          {/* One string: this Next build drops the space after {expr} when the text has an HTML entity. */}
          {`${scanned} tickers scanned · data: Alpaca/Yahoo daily bars · today's columns ~15 min delayed`}
        </p>
      </div>

      {rows.length === 0 && sector ? (
        <p className="text-sm text-neutral-500">No scored tickers in sector &ldquo;{sector}&rdquo;.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-neutral-500">
          No scores available — data source may be unreachable or history too short.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className="py-2 pr-4">Ticker</th>
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Sector</th>
                <th className="py-2 pr-4">{sessionDay} %</th>
                <th className="py-2 pr-4">Pre-mkt $</th>
                <th className="py-2 pr-4">Pre-mkt %</th>
                <th className="py-2 pr-4">{sessionDay} rel. vol</th>
                <th className="py-2 pr-4">Composite score</th>
                <th className="py-2 pr-4">Rel. volume</th>
                <th className="py-2 pr-4">Proximity to high</th>
                <th className="py-2 pr-4">Insider activity</th>
                <th className="py-2 pr-4">Macro activity</th>
                <th className="py-2 pr-4">As of</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ ticker, score: s, live }) => (
                <tr key={ticker.symbol} className="border-b border-neutral-900 hover:bg-neutral-900/60">
                  <td className="py-2 pr-4">
                    <Link
                      href={`/ticker/${encodeURIComponent(ticker.symbol)}`}
                      className="text-white hover:underline font-semibold"
                    >
                      {ticker.symbol}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-neutral-300 max-w-[14rem] truncate">{ticker.name}</td>
                  <td className="py-2 pr-4 text-neutral-400">
                    {ticker.sector ? (
                      <Link href={`/scanner?sector=${encodeURIComponent(ticker.sector)}`} className="hover:underline">
                        {ticker.sector}
                      </Link>
                    ) : (
                      "n/a"
                    )}
                  </td>
                  <td className="py-2 pr-4 tabular-nums">{formatChange(live?.changePct)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatPremarketPrice(live?.premarketPrice)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatPremarket(live?.premarketChangePct)}</td>
                  <td className="py-2 pr-4 tabular-nums">
                    {live?.relativeVolume != null ? live.relativeVolume.toFixed(2) : "n/a"}
                  </td>
                  <td className={`py-2 pr-4 font-semibold tabular-nums ${scoreColor(s.composite)}`}>
                    {s.composite.toFixed(2)}
                  </td>
                  <td className="py-2 pr-4 tabular-nums">{s.features.relativeVolume.toFixed(2)}</td>
                  <td className="py-2 pr-4 tabular-nums">{s.features.proximityToHighLow.toFixed(2)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatFeature(s.features.insiderActivity)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatFeature(s.features.macroActivity)}</td>
                  <td className="py-2 pr-4 text-neutral-400 tabular-nums">{s.asOfDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
