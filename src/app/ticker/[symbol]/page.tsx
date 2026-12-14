import Link from "next/link";
import { notFound } from "next/navigation";
import { getTicker } from "@/lib/data/tickers";
import { getDailyBars } from "@/lib/data/bars";
import { lookupSymbols } from "@/lib/data/tradingview";
import { marketClock } from "@/lib/data/session";
import { getTickerNews, type TickerHeadline } from "@/lib/news/ticker";
import { findGainerEvents } from "@/lib/precursor/events";
import { computeFeatures } from "@/lib/precursor/features";
import { computePrecursorScore } from "@/lib/precursor/engine";
import { defaultPrecursorConfig } from "@/lib/precursor/config";
import { formatMarketCap, formatShareVolume } from "@/lib/format";
import { TickerChart } from "@/components/TickerChart";
import { LivePrice } from "@/components/LivePrice";
import { WatchlistButton } from "@/components/WatchlistButton";
import { HeadlineSignalPanel } from "@/components/HeadlineSignalPanel";
import { computeHeadlineSignal } from "@/lib/news/signal";
import { getNoNewsEvidence } from "@/lib/study/catalyst-summary";
import { FollowThroughPanel } from "@/components/FollowThroughPanel";
import { TickerDataPanel } from "@/components/TickerDataPanel";
import { getFollowThroughStudy, spikeFeatures, forecast, SPIKE_MIN } from "@/lib/study/followthrough";
import type { Bar, MarketRow } from "@/types/market";

export const dynamic = "force-dynamic";

/** % change from `daysBack` trading days ago to the latest close. */
function perf(bars: Bar[], daysBack: number): number | null {
  if (bars.length <= daysBack) return null;
  const then = bars[bars.length - 1 - daysBack].close;
  return then > 0 ? bars[bars.length - 1].close / then - 1 : null;
}

function perfYtd(bars: Bar[]): number | null {
  const last = bars[bars.length - 1];
  if (!last) return null;
  const year = last.date.slice(0, 4);
  // Base is the last close of the previous year.
  const idx = bars.findIndex((b) => b.date.startsWith(year));
  if (idx <= 0) return null;
  return last.close / bars[idx - 1].close - 1;
}

/** 14-day Average True Range as a % of price: how far it typically moves in a day. */
function atrPct(bars: Bar[], period = 14): number | null {
  if (bars.length <= period) return null;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const b = bars[i];
    const prevClose = bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose));
  }
  const last = bars[bars.length - 1].close;
  return last > 0 ? sum / period / last : null;
}

function pct(v: number | null | undefined, digits = 2): string {
  if (v == null) return "–";
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
}

function pctClass(v: number | null | undefined): string {
  if (v == null) return "text-neutral-500";
  return v >= 0 ? "text-emerald-400" : "text-red-400";
}

/** Finviz-style news timestamp: "Nov-24-26 07:31AM" on a new day, else just "07:31AM". */
function newsStamp(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  const opts = { timeZone: "America/Toronto" } as const;
  const month = d.toLocaleString("en-US", { ...opts, month: "short" });
  const day = d.toLocaleString("en-US", { ...opts, day: "2-digit" });
  const year = d.toLocaleString("en-US", { ...opts, year: "2-digit" });
  const time = d
    .toLocaleString("en-US", { ...opts, hour: "2-digit", minute: "2-digit", hour12: true })
    .replace(" ", "");
  return { day: `${month}-${day}-${year}`, time };
}

export default async function TickerPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol: raw } = await params;
  const symbol = decodeURIComponent(raw).trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) notFound();

  const [ticker, rows, barsResult, news] = await Promise.all([
    getTicker(symbol),
    lookupSymbols([symbol]).catch((): MarketRow[] => []),
    getDailyBars(symbol).then(
      (b) => ({ bars: b, error: null as string | null }),
      (err: unknown) => ({ bars: [] as Bar[], error: err instanceof Error ? err.message : "no data" })
    ),
    getTickerNews(symbol).catch((): TickerHeadline[] => []),
  ]);
  const row = rows.find((r) => r.symbol === symbol) ?? null;
  const bars = barsResult.bars;
  if (!ticker && !row && bars.length === 0) notFound();

  const name = ticker?.name ?? row?.name ?? symbol;
  const sector = ticker?.sector ?? row?.sector ?? "Unknown";
  const exchange = ticker?.exchange ?? row?.exchange ?? "";

  // 52-week stats and performance from daily bars.
  const lastYear = bars.slice(-252);
  const high52 = lastYear.length ? Math.max(...lastYear.map((b) => b.high)) : null;
  const low52 = lastYear.length ? Math.min(...lastYear.map((b) => b.low)) : null;
  const lastClose = bars[bars.length - 1]?.close ?? row?.price ?? null;
  const prevClose = bars.length >= 2 ? bars[bars.length - 2].close : null;

  const events = bars.length ? findGainerEvents(symbol, bars) : [];
  const features =
    bars.length > defaultPrecursorConfig.lookbackWindows.long + 5
      ? computeFeatures(bars, bars.length - 1, defaultPrecursorConfig)
      : null;
  const score = features ? computePrecursorScore(symbol, bars[bars.length - 1].date, features, defaultPrecursorConfig) : null;

  const stats: { label: string; value: string; className?: string }[] = [
    { label: "Market Cap", value: row?.marketCap != null ? formatMarketCap(row.marketCap / 1e6) : "–" },
    {
      label: "Pre-mkt Price",
      value: row?.premarketPrice != null ? `$${row.premarketPrice.toFixed(row.premarketPrice < 1 ? 4 : 2)}` : "–",
    },
    { label: "Pre-mkt %", value: pct(row?.premarketChangePct), className: pctClass(row?.premarketChangePct) },
    { label: "Volume", value: row ? formatShareVolume(row.volume) : "–" },
    {
      label: "Rel Volume",
      value: row?.relativeVolume != null ? `${row.relativeVolume.toFixed(2)}x` : "–",
      className: (row?.relativeVolume ?? 0) >= 3 ? "text-amber-400" : undefined,
    },
    { label: "Avg Vol (30d)", value: row?.avgVolume30d != null ? formatShareVolume(row.avgVolume30d) : "–" },
    { label: "Float", value: row?.floatShares != null ? formatShareVolume(row.floatShares) : "–" },
    { label: "Prev Close", value: prevClose != null ? `$${prevClose.toFixed(2)}` : "–" },
    { label: "52W High", value: high52 != null ? `$${high52.toFixed(2)}` : "–" },
    { label: "52W Low", value: low52 != null ? `$${low52.toFixed(2)}` : "–" },
    {
      label: "From 52W High",
      value: high52 && lastClose ? pct(lastClose / high52 - 1, 1) : "–",
      className: "text-red-400",
    },
    { label: "ATR (14) %", value: atrPct(bars) != null ? `${(atrPct(bars)! * 100).toFixed(1)}%` : "–" },
    { label: "Perf Week", value: pct(perf(bars, 5)), className: pctClass(perf(bars, 5)) },
    { label: "Perf Month", value: pct(perf(bars, 21)), className: pctClass(perf(bars, 21)) },
    { label: "Perf Quarter", value: pct(perf(bars, 63)), className: pctClass(perf(bars, 63)) },
    { label: "Perf YTD", value: pct(perfYtd(bars)), className: pctClass(perfYtd(bars)) },
    { label: "Perf Year", value: pct(perf(bars, 252)), className: pctClass(perf(bars, 252)) },
    { label: "+20% Days (since 2016)", value: String(events.length) },
    {
      label: "Precursor Score",
      value: score ? score.composite.toFixed(2) : "–",
      className: score && score.composite >= 0.6 ? "text-emerald-400" : undefined,
    },
  ];

  const signal = computeHeadlineSignal(news, row);
  const noNewsEvidence = signal.label === "Unexplained move" ? await getNoNewsEvidence() : null;

  // Follow-through forecast when one of the last two COMPLETED sessions was a +20% day. While
  // today's session is still trading its bar is unfinished (the close and the day's range are
  // not final), so it cannot be scored as a spike yet.
  const clock = marketClock();
  const todayUnfinished =
    bars.length > 0 && bars[bars.length - 1].date === clock.date && (clock.phase === "premarket" || clock.phase === "open");
  const lastDone = bars.length - (todayUnfinished ? 2 : 1);
  let followThrough: { date: string; features: NonNullable<ReturnType<typeof spikeFeatures>>; fc: ReturnType<typeof forecast>; total: number } | null = null;
  for (let i = lastDone; i >= Math.max(22, lastDone - 1) && !followThrough; i--) {
    if (bars[i].close / bars[i - 1].close - 1 < SPIKE_MIN) continue;
    const features = spikeFeatures(bars, i);
    const study = features ? await getFollowThroughStudy().catch(() => null) : null;
    if (features && study && study.events.length > 200) {
      followThrough = {
        date: bars[i].date,
        features,
        fc: forecast(features, study.events, 60, `${symbol}:${bars[i].date}`),
        total: study.events.length,
      };
    }
  }

  const recentEvents = [...events].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);

  // Last 10 sessions, newest first, each vs its previous close.
  const avgVol20 =
    bars.length > 20 ? bars.slice(-21, -1).reduce((sum, b) => sum + b.volume, 0) / 20 : null;
  const lastTen = bars
    .slice(-10)
    .map((b, i, arr) => {
      const prev = i > 0 ? arr[i - 1].close : bars[bars.length - 11]?.close;
      return {
        date: b.date,
        close: b.close,
        changePct: prev ? b.close / prev - 1 : null,
        rangePct: b.low > 0 ? b.high / b.low - 1 : null,
        volume: b.volume,
        relVol: avgVol20 ? b.volume / avgVol20 : null,
      };
    })
    .reverse();
  // Finviz shows the date only on the first headline of each day.
  const newsRows = news.map((n, i) => {
    const stamp = newsStamp(n.publishedAt);
    const prevDay = i > 0 ? newsStamp(news[i - 1].publishedAt).day : null;
    return { n, stamp, showDay: stamp.day !== prevDay };
  });

  return (
    <div className="p-6 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_22rem] gap-6 items-start">
      <div className="space-y-6 min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{symbol}</h1>
            <WatchlistButton symbol={symbol} />
          </div>
          <p className="text-sm text-neutral-300">{name}</p>
          <p className="text-xs text-neutral-500">
            {[sector, exchange].filter(Boolean).join(" · ")}
            {" · "}
            <a
              href={`https://www.tradingview.com/symbols/${symbol.replace(".", "-")}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-500 hover:underline"
            >
              TradingView ↗
            </a>
          </p>
        </div>
        <LivePrice
          symbol={symbol}
          initialPrice={row?.price ?? lastClose}
          initialChangePct={row?.changePct ?? null}
          premarketPrice={row?.premarketPrice ?? null}
          premarketChangePct={row?.premarketChangePct ?? null}
        />
      </div>

      {barsResult.error && bars.length === 0 ? (
        <p className="text-sm text-neutral-500">No price history available for {symbol}.</p>
      ) : (
        <TickerChart symbol={symbol} bars={bars} />
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border-t border-l border-neutral-800 text-xs">
        {stats.map((s) => (
          <div key={s.label} className="flex justify-between gap-2 px-2 py-1.5 border-r border-b border-neutral-800">
            <span className="text-neutral-500">{s.label}</span>
            <span className={`tabular-nums font-medium ${s.className ?? "text-neutral-200"}`}>{s.value}</span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-4 gap-6">
        <section className="lg:col-span-2">
          <h2 className="text-sm font-semibold text-neutral-300 mb-2">News</h2>
          {news.length === 0 ? (
            <p className="text-sm text-neutral-600">No recent news found for {symbol}.</p>
          ) : (
            <table className="w-full text-sm border-collapse">
              <tbody>
                {newsRows.map(({ n, stamp, showDay }, i) => {
                  return (
                    <tr key={`${n.url}-${i}`} className="border-b border-neutral-900 align-top hover:bg-neutral-900/60">
                      <td className="py-1.5 pr-3 text-right whitespace-nowrap text-xs text-neutral-500 tabular-nums w-36">
                        {showDay ? `${stamp.day} ${stamp.time} ET` : `${stamp.time} ET`}
                      </td>
                      <td className="py-1.5">
                        {n.url ? (
                          <a
                            href={n.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={n.summary ?? undefined}
                            className="text-neutral-100 hover:text-sky-400 hover:underline"
                          >
                            {n.headline}
                          </a>
                        ) : (
                          <span title={n.summary ?? undefined}>{n.headline}</span>
                        )}
                        <span className="ml-2 text-xs text-neutral-600">({n.source})</span>
                        {n.tags.map((t) => (
                          <span
                            key={t}
                            className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400"
                          >
                            {t}
                          </span>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <section>
          <h2 className="text-sm font-semibold text-neutral-300 mb-2">Last 10 days</h2>
          {lastTen.length === 0 ? (
            <p className="text-sm text-neutral-600">No recent price data.</p>
          ) : (
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead>
                <tr className="text-neutral-500 border-b border-neutral-800 uppercase tracking-wide">
                  <th className="py-1.5 pr-2 text-left font-normal">Date</th>
                  <th className="py-1.5 pr-2 text-right font-normal">Close</th>
                  <th className="py-1.5 pr-2 text-right font-normal">Chg</th>
                  <th className="py-1.5 pr-2 text-right font-normal">Range</th>
                  <th className="py-1.5 text-right font-normal">Vol</th>
                </tr>
              </thead>
              <tbody>
                {lastTen.map((d) => (
                  <tr key={d.date} className="border-b border-neutral-900">
                    <td className="py-1.5 pr-2 text-neutral-400">{d.date.slice(5)}</td>
                    <td className="py-1.5 pr-2 text-right text-neutral-200">
                      ${d.close.toFixed(d.close < 1 ? 4 : 2)}
                    </td>
                    <td className={`py-1.5 pr-2 text-right ${pctClass(d.changePct)}`}>{pct(d.changePct, 1)}</td>
                    <td className="py-1.5 pr-2 text-right text-neutral-400">
                      {d.rangePct != null ? `${(d.rangePct * 100).toFixed(1)}%` : "–"}
                    </td>
                    <td
                      className={`py-1.5 text-right ${(d.relVol ?? 0) >= 2 ? "text-amber-400" : "text-neutral-400"}`}
                      title={d.relVol != null ? `${d.relVol.toFixed(1)}x the 20-day average` : undefined}
                    >
                      {formatShareVolume(d.volume)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-xs text-neutral-600 mt-2">
            Range = day&apos;s high vs low. Volume in amber = 2x+ its 20-day average.
          </p>
        </section>

        <section>
          <h2 className="text-sm font-semibold text-neutral-300 mb-2">Past big-gain days</h2>
          {recentEvents.length === 0 ? (
            <p className="text-sm text-neutral-600">No single-day gains of +20% or more since 2016.</p>
          ) : (
            <ul className="text-sm divide-y divide-neutral-900">
              {recentEvents.map((e) => (
                <li key={e.date}>
                  <Link
                    href={`/events/${encodeURIComponent(symbol)}/${e.date}`}
                    className="flex justify-between py-1.5 hover:bg-neutral-900/60 px-1"
                  >
                    <span className="text-neutral-400 tabular-nums">{e.date}</span>
                    <span className="text-emerald-400 tabular-nums">{pct(e.gainPct, 1)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {events.length > recentEvents.length && (
            <p className="text-xs text-neutral-600 mt-1">Most recent {recentEvents.length} of {events.length}.</p>
          )}
          <p className="text-xs text-neutral-600 mt-3">
            Click a day to see what the stock looked like before the spike.
          </p>
        </section>
      </div>
      </div>

      <aside className="space-y-4">
        <HeadlineSignalPanel signal={signal} noNewsEvidence={noNewsEvidence} />
        <TickerDataPanel symbol={symbol} />
        {followThrough && (
          <FollowThroughPanel
            spikeDate={followThrough.date}
            features={followThrough.features}
            forecast={followThrough.fc}
            totalEvents={followThrough.total}
          />
        )}
      </aside>
    </div>
  );
}
