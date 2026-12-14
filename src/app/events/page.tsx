import type { Metadata } from "next";
import Link from "next/link";
import { getUniverse } from "@/lib/data/tickers";
import { SectorFilter } from "@/components/SectorFilter";
import { getDailyBarsMany } from "@/lib/data/bars";
import { findGainerEvents } from "@/lib/precursor/events";
import type { GainerEvent, GainerTier } from "@/types/market";

export const metadata: Metadata = {
  title: "Historical Gainer Explorer",
  description: "Real US stocks that gained big in one day, and what their price, volume and news looked like in the days before.",
};


// force-dynamic, not static/ISR: the first fetch of ~130 tickers' history can exceed Next's
// static-generation budget. The on-disk cache in bars.ts already does the caching job, so plain
// per-request SSR is correct here.
export const dynamic = "force-dynamic";

const MAX_ROWS = 300;

interface EventRow {
  event: GainerEvent;
  name: string;
  sector: string;
}

async function loadAllEvents(): Promise<{
  rows: EventRow[];
  tickersWithData: number;
  universeSize: number;
  sectors: string[];
}> {
  const universe = await getUniverse();
  const barsBySymbol = await getDailyBarsMany(universe.map((t) => t.symbol));
  const rows: EventRow[] = [];

  for (const ticker of universe) {
    const bars = barsBySymbol.get(ticker.symbol);
    if (!bars || bars.length === 0) continue;
    for (const event of findGainerEvents(ticker.symbol, bars)) rows.push({ event, name: ticker.name, sector: ticker.sector });
  }

  rows.sort((a, b) => b.event.gainPct - a.event.gainPct);
  const sectors = [...new Set(universe.map((t) => t.sector).filter((s): s is string => !!s))].sort();
  return { rows, tickersWithData: barsBySymbol.size, universeSize: universe.length, sectors };
}

const tierColor: Record<GainerTier, string> = {
  notable: "text-yellow-400",
  big: "text-orange-400",
  monster: "text-red-400",
};

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const sectorParam = Array.isArray(sp.sector) ? sp.sector[0] : sp.sector;
  const sector = sectorParam ? sectorParam : null;
  const { rows: allRows, tickersWithData, universeSize, sectors } = await loadAllEvents();
  const rows = sector ? allRows.filter((r) => r.sector === sector) : allRows;
  const shown = rows.slice(0, MAX_ROWS);
  const tickersWithEvents = new Set(rows.map((r) => r.event.ticker)).size;
  const tierCounts: Record<GainerTier, number> = { notable: 0, big: 0, monster: 0 };
  for (const r of rows) tierCounts[r.event.tier]++;

  return (
    <div className="p-6 space-y-4">
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-lg font-semibold">Historical Gainer Explorer</h1>
          <SectorFilter sectors={sectors} current={sector} />
        </div>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Real single-day gains ≥20% in the daily history of the scan universe (core names plus
          this month&apos;s most volatile liquid US stocks; {tickersWithData} of {universeSize}{" "}
          tickers had data). Click a date to see the precursor window that preceded the spike.
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-neutral-500">
          {sector ? <>No gainer events for sector &ldquo;{sector}&rdquo;. </> : null}
          No qualifying gainer events found in the current universe/history window, or the data
          sources are unreachable.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3 text-sm">
            {(["monster", "big", "notable"] as const).map((tier) => (
              <div key={tier} className="rounded border border-neutral-800 px-3 py-2">
                <span className={`${tierColor[tier]} font-medium`}>{tier}</span>{" "}
                <span className="tabular-nums text-neutral-300">{tierCounts[tier]}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-neutral-500">
            Showing top {shown.length} of {rows.length} events across {tickersWithEvents} tickers
            {sector ? ` in ${sector}` : ""},
            sorted by gain.
          </p>
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className="py-2 pr-4">Ticker</th>
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Sector</th>
                <th className="py-2 pr-4">Date</th>
                <th className="py-2 pr-4">Gain</th>
                <th className="py-2 pr-4">Tier</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ event, name, sector: rowSector }) => (
                <tr
                  key={`${event.ticker}-${event.date}`}
                  className="border-b border-neutral-900 hover:bg-neutral-900/60"
                >
                  <td className="py-2 pr-4">
                    <Link
                      href={`/ticker/${encodeURIComponent(event.ticker)}`}
                      className="text-white hover:underline font-semibold"
                    >
                      {event.ticker}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-neutral-400 truncate max-w-[16rem]">{name}</td>
                  <td className="py-2 pr-4 text-neutral-400">
                    {rowSector ? (
                      <Link href={`/events?sector=${encodeURIComponent(rowSector)}`} className="hover:underline">
                        {rowSector}
                      </Link>
                    ) : (
                      "n/a"
                    )}
                  </td>
                  <td className="py-2 pr-4 tabular-nums">
                    <Link
                      href={`/events/${encodeURIComponent(event.ticker)}/${event.date}`}
                      className="text-neutral-300 hover:underline"
                      title="Precursor window before this spike"
                    >
                      {event.date}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-emerald-400 font-medium tabular-nums">
                    +{(event.gainPct * 100).toFixed(1)}%
                  </td>
                  <td className={`py-2 pr-4 ${tierColor[event.tier]}`}>{event.tier}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
