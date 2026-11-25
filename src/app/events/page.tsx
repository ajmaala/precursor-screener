import Link from "next/link";
import { universe } from "@/lib/data/tickers";
import { getDailyBars } from "@/lib/data/bars";
import { findGainerEvents } from "@/lib/precursor/events";
import type { GainerEvent } from "@/types/market";

// force-dynamic, not static/ISR: fetching a throttled universe (8s/request, see bars.ts) takes
// well over Next's 60s static-generation budget. The on-disk cache in bars.ts already does the
// caching job this would have duplicated, so plain per-request SSR is correct here, not a
// workaround.
export const dynamic = "force-dynamic";

async function loadAllEvents(): Promise<{ event: GainerEvent; error?: string }[]> {
  const results: { event: GainerEvent; error?: string }[] = [];

  for (const ticker of universe) {
    try {
      const bars = await getDailyBars(ticker.symbol);
      if (bars.length === 0) continue;
      const events = findGainerEvents(ticker.symbol, bars);
      for (const event of events) results.push({ event });
    } catch (err) {
      console.error(`[events] fetch failed for ${ticker.symbol}:`, err);
      results.push({
        event: { ticker: ticker.symbol, date: "", gainPct: 0, tier: "notable" },
        error: err instanceof Error ? err.message : "fetch failed",
      });
    }
  }

  return results.filter((r) => !r.error).sort((a, b) => b.event.gainPct - a.event.gainPct);
}

const tierColor: Record<string, string> = {
  notable: "text-yellow-400",
  big: "text-orange-400",
  monster: "text-red-400",
};

export default async function EventsPage() {
  const results = await loadAllEvents();

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Historical Gainer Explorer</h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Real single-day gains ≥20% found in the current (placeholder) universe&apos;s daily
          history. Click a row to see the precursor window that preceded the spike.
        </p>
      </div>

      {results.length === 0 ? (
        <p className="text-sm text-neutral-500">
          No qualifying gainer events found in the current universe/history window, or the data
          source is unreachable.
        </p>
      ) : (
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
              <th className="py-2 pr-4">Ticker</th>
              <th className="py-2 pr-4">Date</th>
              <th className="py-2 pr-4">Gain</th>
              <th className="py-2 pr-4">Tier</th>
            </tr>
          </thead>
          <tbody>
            {results.map(({ event }) => (
              <tr
                key={`${event.ticker}-${event.date}`}
                className="border-b border-neutral-900 hover:bg-neutral-900/60"
              >
                <td className="py-2 pr-4">
                  <Link
                    href={`/events/${encodeURIComponent(event.ticker)}/${event.date}`}
                    className="text-sky-400 hover:underline font-medium"
                  >
                    {event.ticker}
                  </Link>
                </td>
                <td className="py-2 pr-4 text-neutral-400 tabular-nums">{event.date}</td>
                <td className="py-2 pr-4 text-emerald-400 font-medium tabular-nums">
                  +{(event.gainPct * 100).toFixed(1)}%
                </td>
                <td className={`py-2 pr-4 ${tierColor[event.tier]}`}>{event.tier}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
