import { universe } from "@/lib/data/tickers";
import { getDailyBars } from "@/lib/data/bars";
import { computeFeatures } from "@/lib/precursor/features";
import { computePrecursorScore } from "@/lib/precursor/engine";
import { defaultPrecursorConfig } from "@/lib/precursor/config";
import { computeMacroActivity } from "@/lib/precursor/macro";
import { getMacroNews } from "@/lib/news/macro";
import { getInsiderSentiment, normalizeMspr } from "@/lib/company/insider";
import type { PrecursorScore } from "@/types/precursor";

export const revalidate = 0; // forward scanner should reflect the most recent available bars

function daysBefore(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

async function scanUniverse(): Promise<PrecursorScore[]> {
  const scores: PrecursorScore[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const macroNews = await getMacroNews().catch(() => []);

  for (const ticker of universe) {
    try {
      const bars = await getDailyBars(ticker.symbol);
      if (bars.length < defaultPrecursorConfig.lookbackWindows.long + 5) continue;

      const benchmarkBarsRaw = ticker.benchmarkSymbol
        ? await getDailyBars(ticker.benchmarkSymbol).catch(() => null)
        : null;
      const benchmarkBars = benchmarkBarsRaw && benchmarkBarsRaw.length > 0 ? benchmarkBarsRaw : null;

      const macroActivity = computeMacroActivity(ticker.sector, macroNews);

      const sentimentMonths = await getInsiderSentiment(ticker.symbol, daysBefore(today, 90), today);
      const mostRecent = sentimentMonths[sentimentMonths.length - 1];
      const insiderActivity = mostRecent ? normalizeMspr(mostRecent.mspr) : null;

      const asOfIndex = bars.length - 1;
      const features = computeFeatures(
        bars,
        asOfIndex,
        defaultPrecursorConfig,
        benchmarkBars,
        macroActivity,
        insiderActivity
      );
      if (!features) continue;

      scores.push(computePrecursorScore(ticker.symbol, bars[asOfIndex].date, features, defaultPrecursorConfig));
    } catch (err) {
      // One ticker's fetch failing (rate limit, symbol not found, etc.) shouldn't take down
      // the whole scan — skip it and continue with the rest of the universe.
      console.error(`[scanner] fetch failed for ${ticker.symbol}:`, err);
      continue;
    }
  }

  return scores.sort((a, b) => b.composite - a.composite);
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

export default async function ScannerPage() {
  const scores = await scanUniverse();

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Forward Precursor Scanner</h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Today&apos;s universe ranked by resemblance to historical pre-spike windows. This is an
          odds/setup signal, not a prediction — most flagged names will not spike.
        </p>
      </div>

      {scores.length === 0 ? (
        <p className="text-sm text-neutral-500">
          No scores available — data source may be unreachable or history too short.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className="py-2 pr-4">Ticker</th>
                <th className="py-2 pr-4">As of</th>
                <th className="py-2 pr-4">Composite score</th>
                <th className="py-2 pr-4">Rel. volume</th>
                <th className="py-2 pr-4">Proximity to high</th>
                <th className="py-2 pr-4">Insider activity</th>
                <th className="py-2 pr-4">Macro activity</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.ticker} className="border-b border-neutral-900 hover:bg-neutral-900/60">
                  <td className="py-2 pr-4 font-medium">{s.ticker}</td>
                  <td className="py-2 pr-4 text-neutral-400 tabular-nums">{s.asOfDate}</td>
                  <td className={`py-2 pr-4 font-semibold tabular-nums ${scoreColor(s.composite)}`}>
                    {s.composite.toFixed(2)}
                  </td>
                  <td className="py-2 pr-4 tabular-nums">{s.features.relativeVolume.toFixed(2)}</td>
                  <td className="py-2 pr-4 tabular-nums">{s.features.proximityToHighLow.toFixed(2)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatFeature(s.features.insiderActivity)}</td>
                  <td className="py-2 pr-4 tabular-nums">{formatFeature(s.features.macroActivity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
