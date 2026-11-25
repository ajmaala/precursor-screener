import type { PrecursorConfig } from "@/types/precursor";

/**
 * Default precursor config — illustrative placeholder values, not tuned. This is the file to
 * edit when refining what actually defines a "precursor setup" (see MASTER_PROMPT.md). Nothing
 * else in the engine should need to change when these numbers move.
 */
export const defaultPrecursorConfig: PrecursorConfig = {
  lookbackWindows: {
    short: 5,
    medium: 10,
    long: 20,
  },
  gainThresholds: {
    notable: 0.2,
    big: 0.5,
    monster: 1.0,
  },
  weights: {
    relativeVolume: 0.25,
    volatilityContraction: 0.2,
    rangeTightening: 0.1,
    proximityToHighLow: 0.15,
    benchmarkCorrelation: 0.1,
    macroActivity: 0.05,
    insiderActivity: 0.15,
  },
};
