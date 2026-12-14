import { notFound } from "next/navigation";
import { getTicker, getPeersInSector } from "@/lib/data/tickers";
import { getDailyBars } from "@/lib/data/bars";
import { findGainerEvents, precursorScoreBeforeEvent } from "@/lib/precursor/events";
import { defaultPrecursorConfig } from "@/lib/precursor/config";
import { getHeadlines } from "@/lib/news/headlines";
import { getCompanyProfile } from "@/lib/company/profile";
import { getFundamentals } from "@/lib/company/fundamentals";
import { getInsiderSentiment, getInsiderTransactions, normalizeMspr, enrichWithRoles } from "@/lib/company/insider";
import type { NewsHeadline } from "@/types/news";
import type { InsiderTransaction } from "@/types/insider";
import type { InsiderMarker } from "@/components/PriceChart";
import { WatchlistButton } from "@/components/WatchlistButton";
import { TradeIdeaCard } from "@/components/TradeIdeaCard";
import { NewsPanel } from "@/components/NewsPanel";
import { CompanyProfilePanel } from "@/components/CompanyProfilePanel";
import { FundamentalsPanel } from "@/components/FundamentalsPanel";
import { VolumeExplorer } from "@/components/VolumeExplorer";
import { InsiderActivityPanel } from "@/components/InsiderActivityPanel";
import { SectorMarketCapPie } from "@/components/SectorMarketCapPie";

function daysBefore(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function priorMonth(dateStr: string): { year: number; month: number } {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

function groupIntoMarkers(transactions: InsiderTransaction[]): InsiderMarker[] {
  const groups = new Map<string, InsiderMarker>();
  for (const t of transactions) {
    const key = `${t.transactionDate}_${t.transactionCode}`;
    const detail = { name: t.name, change: t.change, price: t.price, role: t.role?.title ?? null };
    const existing = groups.get(key);
    if (existing) {
      existing.details.push(detail);
    } else {
      groups.set(key, { date: t.transactionDate, code: t.transactionCode, details: [detail] });
    }
  }
  return Array.from(groups.values());
}

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ ticker: string; date: string }>;
}) {
  const { ticker: rawTicker, date } = await params;
  const symbol = decodeURIComponent(rawTicker);
  const ticker = await getTicker(symbol);
  if (!ticker) notFound();

  let bars;
  try {
    bars = await getDailyBars(symbol);
  } catch (err) {
    console.error(`[event detail] fetch failed for ${symbol}:`, err);
    return (
      <div className="p-6 text-sm text-neutral-500">
        Couldn&apos;t reach the data source for {symbol} right now. Try again shortly.
      </div>
    );
  }

  const events = findGainerEvents(symbol, bars);
  const event = events.find((e) => e.date === date);
  if (!event) notFound();

  const [benchmarkBarsRaw, profile, fundamentals] = await Promise.all([
    ticker.benchmarkSymbol ? getDailyBars(ticker.benchmarkSymbol).catch(() => null) : Promise.resolve(null),
    // Finnhub-backed helpers already swallow errors (e.g. no FINNHUB_API_KEY); the .catch is a
    // belt-and-braces guard so a cache/IO failure can't take down the chart and score.
    getCompanyProfile(symbol, ticker.name).catch(() => null),
    getFundamentals(symbol).catch(() => null),
  ]);
  const benchmarkBars = benchmarkBarsRaw && benchmarkBarsRaw.length > 0 ? benchmarkBarsRaw : null;

  // Sector market cap from the TradingView scan's marketCap (raw USD) — no per-peer Finnhub calls.
  // Converted to millions to match Finnhub's convention used by formatMarketCap and the panels.
  // Finnhub fundamentals (already millions) only backfill the ticker itself.
  const toMillions = (usd: number | null | undefined) => (usd != null && usd > 0 ? usd / 1_000_000 : null);
  const ownMarketCap = toMillions(ticker.marketCap) ?? fundamentals?.marketCapitalization ?? null;
  const universePeers = await getPeersInSector(ticker.sector).catch(() => []);
  const sectorPeers = universePeers.some((p) => p.symbol === symbol) ? universePeers : [...universePeers, ticker];
  const peerMarketCaps = sectorPeers.map((peer) =>
    peer.symbol === symbol ? ownMarketCap : toMillions(peer.marketCap)
  );
  const sectorMarketCap = {
    total: peerMarketCaps.reduce((sum: number, v) => sum + (v ?? 0), 0),
    knownCount: peerMarketCaps.filter((v) => v !== null).length,
    totalPeers: sectorPeers.length,
  };

  const sentimentMonths = await getInsiderSentiment(symbol, daysBefore(event.date, 90), event.date).catch(() => []);
  const { year: pmYear, month: pmMonth } = priorMonth(event.date);
  const priorMonthSentiment = sentimentMonths.find((m) => m.year === pmYear && m.month === pmMonth);
  const insiderActivity = priorMonthSentiment ? normalizeMspr(priorMonthSentiment.mspr) : null;

  const score = precursorScoreBeforeEvent(bars, event, defaultPrecursorConfig, benchmarkBars, null, insiderActivity);

  const rawInsiderTransactions = await getInsiderTransactions(symbol, daysBefore(event.date, 14), event.date).catch(
    () => []
  );
  const insiderTransactions = await enrichWithRoles(symbol, rawInsiderTransactions).catch(() => rawInsiderTransactions);
  const insiderMarkers = groupIntoMarkers(insiderTransactions);

  let headlines: NewsHeadline[] = [];
  try {
    headlines = await getHeadlines(symbol, daysBefore(event.date, 3), event.date);
  } catch (err) {
    console.error(`[event detail] news fetch failed for ${symbol}:`, err);
  }

  const eventIndex = bars.findIndex((b) => b.date === event.date);
  const windowStart = bars[Math.max(0, eventIndex - defaultPrecursorConfig.lookbackWindows.long)]?.date;
  const chartBars = bars.slice(Math.max(0, eventIndex - 40), Math.min(bars.length, eventIndex + 10));

  return (
    <div className="p-6 space-y-8">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-lg font-semibold">
            {ticker.name} ({ticker.symbol})
          </h1>
          <p className="text-sm text-neutral-400">
            {ticker.sector} · {ticker.exchange} · Spike on {event.date}:{" "}
            <span className="text-emerald-400 font-medium tabular-nums">
              +{(event.gainPct * 100).toFixed(1)}%
            </span>{" "}
            ({event.tier})
          </p>
        </div>
        <WatchlistButton symbol={ticker.symbol} />
      </div>

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">Company</h2>
        <div className="flex flex-col sm:flex-row gap-6 items-start">
          <CompanyProfilePanel profile={profile} sector={ticker.sector} sectorMarketCap={sectorMarketCap} />
          {ownMarketCap != null && sectorMarketCap.knownCount > 0 && (
            <SectorMarketCapPie
              symbol={ticker.symbol}
              symbolMarketCap={ownMarketCap}
              sectorTotal={sectorMarketCap.total}
              sector={ticker.sector}
              totalPeers={sectorMarketCap.totalPeers}
            />
          )}
        </div>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">Fundamentals</h2>
        <FundamentalsPanel fundamentals={fundamentals} />
      </div>

      <VolumeExplorer bars={bars} insiderMarkers={insiderMarkers} />

      {!score ? (
        <p className="text-sm text-neutral-500">
          Not enough history before this event to compute a precursor breakdown.
        </p>
      ) : (
        <TradeIdeaCard
          tickerName={ticker.name}
          tickerSymbol={ticker.symbol}
          chartBars={chartBars}
          precursorWindow={windowStart ? { start: windowStart, end: score.asOfDate } : undefined}
          spikeDate={event.date}
          insiderMarkers={insiderMarkers}
          score={score}
          gainEvent={event}
          headlines={headlines}
          insiderTransactions={insiderTransactions}
        />
      )}

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">
          Headlines around this spike ({daysBefore(event.date, 3)} to {event.date})
        </h2>
        <NewsPanel headlines={headlines} />
      </div>

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">
          Insider activity ({daysBefore(event.date, 14)} to {event.date})
        </h2>
        <InsiderActivityPanel transactions={insiderTransactions} />
      </div>
    </div>
  );
}
