import Link from "next/link";
import type { Bar, MarketRow } from "@/types/market";
import { getUniverse } from "@/lib/data/tickers";
import { getDailyBarsMany } from "@/lib/data/bars";
import { getPremarketMovers, getTopMovers, MARKET_SECTORS } from "@/lib/data/tradingview";
import { marketClock, type MarketPhase } from "@/lib/data/session";
import { formatMarketCap, formatShareVolume } from "@/lib/format";
import { MiniSparkline } from "@/components/MiniSparkline";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SectorFilter } from "@/components/SectorFilter";
import { getLatestStockNews, type StockNewsItem } from "@/lib/news/market";

// force-dynamic, not static: movers come from a live (15-min delayed) whole-market scan and
// must be fresh on every request / auto-refresh.
export const dynamic = "force-dynamic";

// Gold is spot XAU/USD (bars.ts routes it to Twelve Data). Spot XAG/USD is paywalled on every
// free source, so silver uses COMEX front-month futures (SI=F, served by Yahoo).
const BENCHMARKS = [
  { symbol: "^GSPC", label: "S&P 500 (SPX500USD)", sentimentKey: "sp500" as const },
  { symbol: "XAU/USD", label: "Gold (XAUUSD)", sentimentKey: "gold" as const },
  { symbol: "SI=F", label: "Silver (XAGUSD · COMEX futures)", sentimentKey: "silver" as const },
  { symbol: "USO", label: "Oil (USO)", sentimentKey: "oil" as const },
];

const MOVERS_LIMIT = 20;
const MOVERS_MIN_VOLUME = 500_000;
const PREMARKET_MIN_VOLUME = 50_000;

function parseSector(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && (MARKET_SECTORS as readonly string[]).includes(value) ? value : null;
}

/** "premarket" = ranked by today's pre-market move; "session" = by the regular-session move. */
type MoversMode = "premarket" | "session";

interface Movers {
  gainers: MarketRow[];
  losers: MarketRow[];
  mode: MoversMode;
  phase: MarketPhase;
  minVolume: number;
}

/**
 * The movers are always "today's": before the 9:30 open that means the pre-market move (the
 * regular-session change still shows yesterday until then); from the open on, today's session.
 * Few shares have traded in the first minutes, so the volume floor ramps up through the morning.
 */
async function getMovers(sector: string | null): Promise<Movers | null> {
  const { phase, minutes } = marketClock();
  try {
    if (phase === "premarket") {
      const [gainers, losers] = await Promise.all([
        getPremarketMovers("gainers", MOVERS_LIMIT, PREMARKET_MIN_VOLUME, sector),
        getPremarketMovers("losers", MOVERS_LIMIT, PREMARKET_MIN_VOLUME, sector),
      ]);
      // On a market holiday the pre-market scan is empty: fall through to the last session.
      if (gainers.length + losers.length >= 3) {
        return { gainers, losers, mode: "premarket", phase, minVolume: PREMARKET_MIN_VOLUME };
      }
    }
    const sinceOpen = minutes - 570;
    const minVolume =
      phase !== "open" ? MOVERS_MIN_VOLUME : sinceOpen < 30 ? 100_000 : sinceOpen < 90 ? 250_000 : MOVERS_MIN_VOLUME;
    const [gainers, losers] = await Promise.all([
      getTopMovers("gainers", MOVERS_LIMIT, minVolume, sector),
      getTopMovers("losers", MOVERS_LIMIT, minVolume, sector),
    ]);
    return { gainers, losers, mode: "session", phase, minVolume };
  } catch (err) {
    console.error("[dashboard] TradingView movers scan failed:", err);
    return null;
  }
}

/** Which day the movers tables describe, for their titles and the line above them. */
function moversWhen(m: Movers): { tag: string; blurb: string } {
  if (m.mode === "premarket") {
    return {
      tag: "today, pre-market",
      blurb: `Today's pre-market movers (4:00–9:30 ET), ranked by pre-market change against yesterday's close: pre-market volume ≥ ${formatShareVolume(m.minVolume)}, price ≥ $0.50. These switch to today's regular-session movers at the 9:30 open.`,
    };
  }
  const floor = `volume ≥ ${formatShareVolume(m.minVolume)}, price ≥ $0.50`;
  if (m.phase === "open") return { tag: "today", blurb: `Today's movers so far in the regular session: ${floor}.` };
  if (m.phase === "afterhours") {
    return { tag: "today", blurb: `Today's regular-session movers (the market closed at 4:00 ET): ${floor}.` };
  }
  return { tag: "last session", blurb: `The market is closed, so these are the last completed session's movers: ${floor}.` };
}

async function getBenchmarkBars() {
  let barsBySymbol = new Map<string, Bar[]>();
  try {
    barsBySymbol = await getDailyBarsMany(BENCHMARKS.map((b) => b.symbol));
  } catch (err) {
    console.error("[dashboard] benchmark bars fetch failed:", err);
  }
  return BENCHMARKS.map((b) => ({
    label: b.label,
    sentimentKey: b.sentimentKey,
    bars: (barsBySymbol.get(b.symbol) ?? []).slice(-260), // ~1Y, covers all dropdown ranges client-side
  }));
}

const NEWS_LIMIT = 25;

async function getNews(sector: string | null): Promise<StockNewsItem[] | null> {
  try {
    return await getLatestStockNews(NEWS_LIMIT, sector);
  } catch (err) {
    console.error("[dashboard] latest news failed:", err);
    return null;
  }
}

async function getUniverseSize(): Promise<number | null> {
  try {
    return (await getUniverse()).length;
  } catch (err) {
    console.error("[dashboard] universe load failed:", err);
    return null;
  }
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string | string[] }>;
}) {
  const sector = parseSector((await searchParams).sector);
  const titleSuffix = sector ? ` · ${sector}` : "";
  const [movers, benchmarks, universeSize, news] = await Promise.all([
    getMovers(sector),
    getBenchmarkBars(),
    getUniverseSize(),
    getNews(sector),
  ]);
  const when = movers ? moversWhen(movers) : null;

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

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs text-neutral-500 max-w-3xl">
          {when ? `${when.blurb} ` : ""}Whole US market (NYSE/NASDAQ/AMEX). Data from TradingView, about 15
          minutes delayed.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <SectorFilter sectors={[...MARKET_SECTORS]} current={sector} />
          <AutoRefresh seconds={60} label="Movers" />
        </div>
      </div>

      {movers === null ? (
        <div className="border border-neutral-800 rounded p-4 text-sm text-neutral-400">
          Market scan unavailable right now. The TradingView screener didn&apos;t respond; this
          page will retry on the next refresh.
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <MoversTable
            title={`Big Gainers · ${when?.tag ?? ""}${titleSuffix}`}
            movers={movers.gainers}
            mode={movers.mode}
          />
          <MoversTable
            title={`Big Losers · ${when?.tag ?? ""}${titleSuffix}`}
            movers={movers.losers}
            mode={movers.mode}
          />
        </div>
      )}

      <NewsMoversTable title={`Latest News${titleSuffix}`} items={news} />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Link
          href="/events"
          className="block bg-neutral-900 border border-neutral-700 hover:border-neutral-500 rounded p-4"
        >
          <div className="font-medium text-neutral-100">Gainer Explorer</div>
          <div className="text-xs text-neutral-400 mt-1">
            Browse real historical big-gainer events and their precursor windows.
          </div>
        </Link>
        <Link
          href="/scanner"
          className="block bg-neutral-900 border border-neutral-700 hover:border-neutral-500 rounded p-4"
        >
          <div className="font-medium text-neutral-100">Forward Scanner</div>
          <div className="text-xs text-neutral-400 mt-1">
            Today&apos;s universe ranked by resemblance to pre-spike patterns.
          </div>
        </Link>
        <Link
          href="/watchlist"
          className="block bg-neutral-900 border border-neutral-700 hover:border-neutral-500 rounded p-4"
        >
          <div className="font-medium text-neutral-100">Watchlist</div>
          <div className="text-xs text-neutral-400 mt-1">Pinned tickers/setups.</div>
        </Link>
      </div>

      <div className="text-xs text-neutral-600">
        {/* One string: this Next build drops the space after {expr} when the text has an HTML entity. */}
        {`Scanner universe: ${universeSize ?? "n/a"} tickers (core list plus this month's most volatile liquid US names). Dashboard movers cover the whole market.`}
      </div>
    </div>
  );
}

function money(v: number): string {
  return `$${v.toFixed(v < 1 ? 4 : 2)}`;
}

/**
 * In "premarket" mode the ranking column is the pre-market move, and yesterday's close and
 * change are shown for context; in "session" mode it is the regular-session change.
 */
function MoversTable({ title, movers, mode }: { title: string; movers: MarketRow[]; mode: MoversMode }) {
  const pre = mode === "premarket";
  return (
    <div className="min-w-0">
      <h2 className="text-sm font-semibold text-neutral-300 mb-2">{title}</h2>
      {movers.length === 0 ? (
        <p className="text-sm text-neutral-600">None right now.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className="py-2 pr-3">Ticker</th>
                <th className="py-2 pr-3">Name</th>
                {pre ? (
                  <>
                    <th className="py-2 pr-3 text-right">Pre-mkt $</th>
                    <th className="py-2 pr-3 text-right">Pre-mkt %</th>
                    <th className="py-2 pr-3 text-right">Pre-mkt vol</th>
                    <th className="py-2 pr-3 text-right">Prev close</th>
                    <th className="py-2 pr-3 text-right">Prev day</th>
                  </>
                ) : (
                  <>
                    <th className="py-2 pr-3 text-right">Price</th>
                    <th className="py-2 pr-3 text-right">Change</th>
                    <th className="py-2 pr-3 text-right">Pre-mkt $</th>
                    <th className="py-2 pr-3 text-right">Pre-mkt</th>
                    <th className="py-2 pr-3 text-right">Rel Vol</th>
                    <th className="py-2 pr-3 text-right">Volume</th>
                  </>
                )}
                <th className="py-2 pr-3 text-right">Mkt Cap</th>
                <th className="py-2 pr-3">Sector</th>
              </tr>
            </thead>
            <tbody>
              {movers.map((m) => {
                const hotRelVol = m.relativeVolume != null && m.relativeVolume >= 3;
                const change = signedPct(m.changePct);
                const preChange = signedPct(m.premarketChangePct);
                return (
                  <tr key={m.symbol} className="border-b border-neutral-900 hover:bg-neutral-900/60">
                    <td className="py-2 pr-3">
                      <Link
                        href={`/ticker/${encodeURIComponent(m.symbol)}`}
                        className="text-white hover:underline font-semibold"
                      >
                        {m.symbol}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 text-neutral-400 text-xs max-w-[10rem] truncate" title={m.name}>
                      {m.name}
                    </td>
                    {pre ? (
                      <>
                        <td className="py-2 pr-3 tabular-nums text-right">
                          {m.premarketPrice == null ? "–" : money(m.premarketPrice)}
                        </td>
                        <td className={`py-2 pr-3 font-medium tabular-nums text-right ${preChange.className}`}>
                          {preChange.text}
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">
                          {m.premarketVolume == null ? "–" : formatShareVolume(m.premarketVolume)}
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">{money(m.price)}</td>
                        <td className={`py-2 pr-3 tabular-nums text-right ${change.className}`}>{change.text}</td>
                      </>
                    ) : (
                      <>
                        <td className="py-2 pr-3 tabular-nums text-right">{money(m.price)}</td>
                        <td className={`py-2 pr-3 font-medium tabular-nums text-right ${change.className}`}>
                          {change.text}
                        </td>
                        <td
                          className={`py-2 pr-3 tabular-nums text-right ${
                            m.premarketPrice == null ? "text-neutral-600" : ""
                          }`}
                        >
                          {m.premarketPrice == null ? "–" : money(m.premarketPrice)}
                        </td>
                        <td className={`py-2 pr-3 tabular-nums text-right ${preChange.className}`}>
                          {preChange.text}
                        </td>
                        <td
                          className={`py-2 pr-3 tabular-nums text-right ${
                            hotRelVol ? "text-amber-300 font-medium" : "text-neutral-400"
                          }`}
                        >
                          {m.relativeVolume != null ? `${m.relativeVolume.toFixed(1)}x` : "n/a"}
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">
                          {formatShareVolume(m.volume)}
                        </td>
                      </>
                    )}
                    <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">
                      {/* TradingView reports raw USD; formatMarketCap expects millions. */}
                      {m.marketCap != null ? formatMarketCap(m.marketCap / 1_000_000) : "n/a"}
                    </td>
                    <td className="py-2 pr-3 text-neutral-500 text-xs whitespace-nowrap">
                      {m.sector ? (
                        <Link
                          href={`/?sector=${encodeURIComponent(m.sector)}`}
                          className="hover:text-neutral-200"
                        >
                          {m.sector}
                        </Link>
                      ) : (
                        "n/a"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** "12:02PM" for today (Toronto time), else "Nov-24 12:02PM". */
function newsTime(iso: string): string {
  const tz = { timeZone: "America/Toronto" } as const;
  const d = new Date(iso);
  const time = d
    .toLocaleTimeString("en-US", { ...tz, hour: "2-digit", minute: "2-digit", hour12: true })
    .replace(" ", "");
  const day = (x: Date) => x.toLocaleDateString("en-CA", tz);
  if (day(d) === day(new Date())) return time;
  const md = d.toLocaleDateString("en-US", { ...tz, month: "short", day: "2-digit" }).replace(" ", "-");
  return `${md} ${time}`;
}

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 48 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

function signedPct(v: number | null): { text: string; className: string } {
  if (v == null) return { text: "–", className: "text-neutral-600" };
  return {
    text: `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`,
    className: v >= 0 ? "text-emerald-400" : "text-red-400",
  };
}

function NewsMoversTable({ title, items }: { title: string; items: StockNewsItem[] | null }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <h2 className="text-sm font-semibold text-neutral-300">{title}</h2>
        <span className="text-xs text-neutral-600">
          Newest headlines on US-listed stocks (Benzinga via Alpaca) · times ET · prices ~15 min delayed
        </span>
      </div>
      {items === null ? (
        <p className="text-sm text-neutral-500">News feed unavailable right now; it will retry on the next refresh.</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-neutral-600">No recent headlines{title.includes("·") ? " in this sector" : ""}.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Ticker</th>
                <th className="py-2 pr-3">Headline</th>
                <th className="py-2 pr-3 text-right">Price</th>
                <th className="py-2 pr-3 text-right">Change</th>
                <th className="py-2 pr-3 text-right">Pre-mkt $</th>
                <th className="py-2 pr-3 text-right">Pre-mkt</th>
                <th className="py-2 pr-3 text-right">Rel Vol</th>
                <th className="py-2 pr-3 text-right">Volume</th>
                <th className="py-2 pr-3 text-right">Mkt Cap</th>
              </tr>
            </thead>
            <tbody>
              {items.map((n, i) => {
                const r = n.row;
                const change = signedPct(r.changePct);
                const pre = signedPct(r.premarketChangePct);
                const hotRelVol = r.relativeVolume != null && r.relativeVolume >= 3;
                return (
                  <tr
                    key={`${n.publishedAt}-${r.symbol}-${i}`}
                    className="border-b border-neutral-900 hover:bg-neutral-900/60 align-top"
                  >
                    <td className="py-2 pr-3 text-xs text-neutral-500 whitespace-nowrap tabular-nums">
                      {newsTime(n.publishedAt)}
                      <div className="text-neutral-600">{ago(n.publishedAt)}</div>
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <Link
                        href={`/ticker/${encodeURIComponent(r.symbol)}`}
                        className="text-white hover:underline font-semibold"
                      >
                        {r.symbol}
                      </Link>
                      {n.otherSymbols.length > 0 && (
                        <div className="text-xs text-neutral-500">
                          {n.otherSymbols.slice(0, 3).map((s, j) => (
                            <span key={s}>
                              {j > 0 ? ", " : "+"}
                              <Link href={`/ticker/${encodeURIComponent(s)}`} className="hover:text-neutral-200">
                                {s}
                              </Link>
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 min-w-[18rem]">
                      {n.url ? (
                        <a
                          href={n.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={n.summary ?? undefined}
                          className="text-neutral-100 hover:underline"
                        >
                          {n.headline}
                        </a>
                      ) : (
                        <span className="text-neutral-100" title={n.summary ?? undefined}>
                          {n.headline}
                        </span>
                      )}
                      <span className="ml-2 text-xs text-neutral-500">({n.source})</span>
                      {n.tags.map((t) => (
                        <span
                          key={t}
                          className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400"
                        >
                          {t}
                        </span>
                      ))}
                      <div className="text-xs text-neutral-500 truncate max-w-[28rem]">
                        {r.name} · {r.sector}
                      </div>
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-right">${r.price.toFixed(r.price < 1 ? 4 : 2)}</td>
                    <td className={`py-2 pr-3 tabular-nums text-right font-medium ${change.className}`}>
                      {change.text}
                    </td>
                    <td
                      className={`py-2 pr-3 tabular-nums text-right ${r.premarketPrice == null ? "text-neutral-600" : ""}`}
                    >
                      {r.premarketPrice == null ? "–" : `$${r.premarketPrice.toFixed(r.premarketPrice < 1 ? 4 : 2)}`}
                    </td>
                    <td className={`py-2 pr-3 tabular-nums text-right ${pre.className}`}>{pre.text}</td>
                    <td
                      className={`py-2 pr-3 tabular-nums text-right ${
                        hotRelVol ? "text-amber-300 font-medium" : "text-neutral-400"
                      }`}
                    >
                      {r.relativeVolume != null ? `${r.relativeVolume.toFixed(1)}x` : "n/a"}
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">
                      {formatShareVolume(r.volume)}
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-right text-neutral-400">
                      {r.marketCap != null ? formatMarketCap(r.marketCap / 1_000_000) : "n/a"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
