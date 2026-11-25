import type { PrecursorConfig, PrecursorFeatures, PrecursorScore } from "@/types/precursor";

/**
 * Combines raw features into a single composite score. This is a simplified 0-1 heuristic
 * normalization, a stand-in for the population-relative z-scored composite described in
 * MASTER_PROMPT.md ("Model choice"). Proper z-scoring needs mean/std computed across the full
 * labeled event + baseline dataset, which doesn't exist until the event scanner has run across
 * the real universe. Swap this out once that population data is available — nothing else in
 * the pipeline depends on how this function is implemented internally.
 */

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** Ratios center on 1 (no signal) and are considered maximally strong at `cap`. */
function normalizeRatio(x: number, cap = 3): number {
  return clamp01((x - 1) / (cap - 1));
}

/** Correlations run -1..1; mapped to 0..1 with positive correlation treated as confirming. */
function normalizeCorrelation(x: number): number {
  return clamp01((x + 1) / 2);
}

export function scoreFeatures(features: PrecursorFeatures, config: PrecursorConfig): number {
  const w = config.weights;
  const parts: { value: number; weight: number }[] = [
    { value: normalizeRatio(features.relativeVolume), weight: w.relativeVolume },
    { value: normalizeRatio(features.volatilityContraction), weight: w.volatilityContraction },
    { value: normalizeRatio(features.rangeTightening), weight: w.rangeTightening },
    { value: clamp01(features.proximityToHighLow), weight: w.proximityToHighLow },
  ];
  if (features.benchmarkCorrelation !== null) {
    parts.push({
      value: normalizeCorrelation(features.benchmarkCorrelation),
      weight: w.benchmarkCorrelation,
    });
  }
  if (features.macroActivity !== null) {
    parts.push({ value: clamp01(features.macroActivity), weight: w.macroActivity });
  }
  if (features.insiderActivity !== null) {
    parts.push({ value: clamp01(features.insiderActivity), weight: w.insiderActivity });
  }

  const totalWeight = parts.reduce((sum, p) => sum + p.weight, 0);
  if (totalWeight === 0) return 0;
  const weightedSum = parts.reduce((sum, p) => sum + p.value * p.weight, 0);
  return weightedSum / totalWeight;
}

export function computePrecursorScore(
  ticker: string,
  asOfDate: string,
  features: PrecursorFeatures,
  config: PrecursorConfig
): PrecursorScore {
  return {
    ticker,
    asOfDate,
    features,
    composite: scoreFeatures(features, config),
  };
}
