import type { Bar, GainerEvent, GainerTier } from "@/types/market";
import type { PrecursorConfig, PrecursorScore } from "@/types/precursor";
import { defaultPrecursorConfig } from "./config";
import { computeFeatures } from "./features";
import { computePrecursorScore } from "./engine";

function tierForGain(gainPct: number, config: PrecursorConfig): GainerTier | null {
  if (gainPct >= config.gainThresholds.monster) return "monster";
  if (gainPct >= config.gainThresholds.big) return "big";
  if (gainPct >= config.gainThresholds.notable) return "notable";
  return null;
}

/**
 * Scans a single ticker's daily bar history (ascending by date) for single-day gains above the
 * configured thresholds. `bars` must have no gaps papered over — missing/patchy data (common
 * for thinly-traded microcaps on free sources) should be dropped upstream, not interpolated.
 */
export function findGainerEvents(
  ticker: string,
  bars: Bar[],
  config: PrecursorConfig = defaultPrecursorConfig
): GainerEvent[] {
  const events: GainerEvent[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    if (prevClose <= 0) continue;
    const gainPct = bars[i].close / prevClose - 1;
    const tier = tierForGain(gainPct, config);
    if (tier) {
      events.push({ ticker, date: bars[i].date, gainPct, tier });
    }
  }
  return events;
}

/**
 * Computes the precursor score for the window immediately preceding a gainer event (the day
 * before the spike, i.e. index of the event minus one). Returns null if there isn't enough
 * history before the event to fill the configured lookback windows.
 */
export function precursorScoreBeforeEvent(
  bars: Bar[],
  event: GainerEvent,
  config: PrecursorConfig = defaultPrecursorConfig,
  benchmarkBars: Bar[] | null = null,
  macroActivity: number | null = null,
  insiderActivity: number | null = null
): PrecursorScore | null {
  const eventIndex = bars.findIndex((b) => b.date === event.date);
  if (eventIndex <= 0) return null;
  const asOfIndex = eventIndex - 1;
  const features = computeFeatures(bars, asOfIndex, config, benchmarkBars, macroActivity, insiderActivity);
  if (!features) return null;
  return computePrecursorScore(event.ticker, bars[asOfIndex].date, features, config);
}
