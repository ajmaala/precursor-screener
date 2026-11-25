import Link from "next/link";
import { universe } from "@/lib/data/tickers";
import { getDailyBars } from "@/lib/data/bars";
import { getFundamentals } from "@/lib/company/fundamentals";
import { formatMarketCap } from "@/lib/format";
import { MiniSparkline } from "@/components/MiniSparkline";

// force-dynamic, not static: fetches real data per-ticker, same reasoning as /events and
// /scanner — a throttled bulk fetch can exceed Next's static-generation budget on a cold cache.
export const dynamic = "force-dynamic";

// SPX500/US500 (index), XAG/USD (silver spot), and WTI/USD (oil spot) are all paywalled on
// Twelve Data's free tier (confirmed live — 404 "available starting with Grow/Venture plan").
// "CL" resolves to Colgate-Palmolive stock, NOT crude oil — a real near-miss, not used. XAU/USD
// (gold spot) is the one direct instrument that does work free; the rest use ETF proxies.
const BENCHMARKS = [
  { symbol: "SPY", label: "S&P 500 (SPY)", sentimentKey: "sp500" as const },
  { symbol: "XAU/USD", label: "Gold (XAU/USD)", sentimentKey: "gold" as const },
  { symbol: "SLV", label: "Silver (SLV)", sentimentKey: "silver" as const },
  { symbol: "USO", label: "Oil (USO)", sentimentKey: "oil" as const },
];

interface Mover {
  symbol: string;
  name: string;
  sector: string;
  changePct: number;
  price: number;
  date: string;
  marketCap: number | null;
}

async function getTodaysMovers(): Promise<Mover[]> {
  const movers: Mover[] = [];
  for (const ticker of universe) {
    try {
      const bars = await getDailyBars(ticker.symbol);
      if (bars.length < 2) continue;
      const last = bars[bars.length - 1];
      const prev = bars[bars.length - 2];
      const fundamentals = await getFundamentals(ticker.symbol);
      movers.push({
        symbol: ticker.symbol,
        name: ticker.name,
        sector: ticker.sector,
        changePct: last.close / prev.close - 1,
        price: last.close,
        date: last.date,
        marketCap: fundamentals?.marketCapitalization ?? null,
      });
    } catch (err) {
      console.error(`[dashboard] fetch failed for ${ticker.symbol}:`, err);
    }
  }
  return movers;
}

async function getBenchmarkBars() {
  const results = await Promise.all(
    BENCHMARKS.map(async (b) => {
      try {
        const bars = await getDailyBars(b.symbol);
        return { label: b.label, sentimentKey: b.sentimentKey, bars: bars.slice(-260) }; // ~1Y, covers all dropdown ranges client-side
      } catch (err) {
        console.error(`[dashboard] benchmark fetch failed for ${b.symbol}:`, err);
        return { label: b.label, sentimentKey: b.sentimentKey, bars: [] };
      }
    })
  );
  return results;
}

export default async function Home() {
  const [movers, benchmarks] = await Promise.all([getTodaysMovers(), getBenchmarkBars()]);
  const gainers = movers.filter((m) => m.changePct > 0).sort((a, b) => b.changePct - a.changePct);
  const losers = movers.filter((m) => m.changePct < 0).sort((a, b) => a.changePct - b.changePct);
  const asOfDate = movers[0]?.date;

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Precursor</h1>
        <p className="text-sm text-neutral-400 mt-1 max-w-2xl">
          A precursor-pattern detection tool for US-listed names: studies real historical big
          single-day gainers to find what their price/volume behavior looked like before they
          spiked, then flags today&apos;s names showing similar setups.
        </p>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">Market Context</h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {benchmarks.map((b) => (
            <MiniSparkline key={b.label} label={b.label} bars={b.bars} sentimentKey={b.sentimentKey} />
          ))}
        </div>
      </div>

      {asOfDate && (
        <p className="text-xs text-neutral-600">
          Movers as of {asOfDate} — real data across this screener&apos;s {universe.length}-ticker
          placeholder universe, not the whole market (unlike Finviz, which this dashboard layout
          is modeled after).
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <MoversTable title="Big Gainers" movers={gainers} positive />
        <MoversTable title="Big Losers" movers={losers} positive={false} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Link
          href="/events"
          className="border border-neutral-800 rounded p-4 hover:border-neutral-600"
        >
          <div className="font-medium">Gainer Explorer</div>
          <div className="text-xs text-neutral-500 mt-1">
            Browse real historical big-gainer events and their precursor windows.
          </div>
        </Link>
        <Link
          href="/scanner"
          className="border border-neutral-800 rounded p-4 hover:border-neutral-600"
        >
          <div className="font-medium">Forward Scanner</div>
          <div className="text-xs text-neutral-500 mt-1">
            Today&apos;s universe ranked by resemblance to pre-spike patterns.
          </div>
        </Link>
        <Link
          href="/watchlist"
          className="border border-neutral-800 rounded p-4 hover:border-neutral-600"
        >
          <div className="font-medium">Watchlist</div>
          <div className="text-xs text-neutral-500 mt-1">Pinned tickers/setups.</div>
        </Link>
      </div>

      <div className="text-xs text-neutral-600">
        Universe: {universe.length} placeholder tickers across{" "}
        {new Set(universe.map((t) => t.sector)).size} sectors. See MASTER_PROMPT.md for scope
        and open parameters.
      </div>
    </div>
  );
}

function MoversTable({ title, movers, positive }: { title: string; movers: Mover[]; positive: boolean }) {
  return (
    <div>
      <h2 className="text-sm font-semibold text-neutral-300 mb-2">{title}</h2>
      {movers.length === 0 ? (
        <p className="text-sm text-neutral-600">None today.</p>
      ) : (
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
              <th className="py-2 pr-4">Ticker</th>
              <th className="py-2 pr-4">Sector</th>
              <th className="py-2 pr-4">Price</th>
              <th className="py-2 pr-4">Mkt Cap</th>
              <th className="py-2 pr-4">Change</th>
            </tr>
          </thead>
          <tbody>
            {movers.map((m) => (
              <tr key={m.symbol} className="border-b border-neutral-900 hover:bg-neutral-900/60">
                <td className="py-2 pr-4 font-medium">{m.symbol}</td>
                <td className="py-2 pr-4 text-neutral-500 text-xs">{m.sector}</td>
                <td className="py-2 pr-4 tabular-nums">${m.price.toFixed(2)}</td>
                <td className="py-2 pr-4 tabular-nums text-neutral-400">
                  {m.marketCap != null ? formatMarketCap(m.marketCap) : "n/a"}
                </td>
                <td
                  className={`py-2 pr-4 font-medium tabular-nums ${
                    positive ? "text-emerald-400" : "text-red-400"
                  }`}
                >
                  {positive ? "+" : ""}
                  {(m.changePct * 100).toFixed(1)}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
