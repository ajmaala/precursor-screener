/** Shapes of data/catalyst-study.json (written by catalyst-builder.ts, read by /catalyst-study). */

export type CatalystTiming = "prior-evening" | "pre-market" | "intraday";

export interface CategoryStats {
  id: string;
  label: string;
  polarity: "bull" | "bear" | "neutral";
  /** News days (ticker-days with >=1 primary article) carrying this tag. */
  n: number;
  nBoom: number;
  /** Same-day move < +5%. */
  nControl: number;
  /** +5% to +40%. */
  nMid: number;
  hitRate: number; // P(boom | tag)
  lift: number; // hitRate / base rate
  /** Lift after shrinking the hit rate toward the base rate (prior worth 2 pseudo-booms). */
  shrunkLift: number;
  medianBoomGain: number | null;
  popRate: number; // P(move >= +15% | tag)
  dropRate: number; // P(move <= -20% | tag)
  dropLift: number;
  shrunkDropLift: number;
  /** Booms with this tag followed by an offering headline within 1-3 trading days. */
  dilutionAfterPct: number | null;
  dilutionAfterN: number; // booms with a complete 3-day look-ahead
  /** Booms with this tag that also carried an offering headline the same day. */
  concurrentOfferingPct: number | null;
  /** Same stats using the headline match only (no article-body matches). */
  headlineOnly: { n: number; nBoom: number; hitRate: number; lift: number };
  examples: ExampleEvent[];
}

export interface ExampleEvent {
  ticker: string;
  date: string;
  gain: number;
  headline: string | null;
  excerpt: string | null;
  publishedEt: string | null;
  timing: CatalystTiming | null;
  category: string | null; // primary category id
  categoryLabel: string | null;
  tags: string[];
  concurrentOffering: boolean;
  offeringWithin3d: boolean | null;
  next1Close: number | null;
  next1High: number | null;
  close3: number | null;
  url: string | null;
}

export interface ControlExample {
  ticker: string;
  date: string;
  move: number;
  headline: string;
  category: string;
}

export interface FollowGroup {
  key: string;
  label: string;
  n: number;
  medianGain: number | null;
  medianNext1Close: number | null;
  pctNext1Green: number | null;
  medianNext1High: number | null;
  medianClose3: number | null;
  pctClose3DownBig: number | null; // close 3 sessions later <= -20% vs boom close
  nWithClose3: number;
}

export interface PhraseStat {
  phrase: string;
  boomDays: number;
  controlDays: number;
  newsDays: number;
  hitRate: number;
  z: number;
}

export interface Contrast {
  title: string;
  a: { id: string; label: string; n: number; nBoom: number; hitRate: number; lift: number };
  b: { id: string; label: string; n: number; nBoom: number; hitRate: number; lift: number };
  note: string;
}

export interface CatalystStudy {
  generatedAt: string;
  params: {
    boomThreshold: number;
    controlMax: number;
    popThreshold: number;
    dropThreshold: number;
    studyStart: string;
    studyEnd: string;
    newsSource: string;
    minPrevClose: number;
    shrinkPseudoBooms: number;
  };
  sample: {
    tickers: number;
    tickersWithBars: number;
    tickersWithNews: number;
    tradingDays: number; // ticker-days evaluated
    articles: number;
    primaryArticles: number;
    reactionArticles: number;
    newsDays: number;
    booms: number;
    boomsWithPrimaryNews: number;
    boomsNoNewsAtAll: number;
    boomsReactionOnly: number;
    /** No same-day headline, but a categorized headline before 09:30 ET next session. */
    boomsLateExplained: number;
    controls: number;
    mids: number;
    baseRateNewsDay: number;
    baseRateAnyDay: number;
    dropBaseRate: number;
    articlesPerMonth: Record<string, number>;
  };
  categories: CategoryStats[]; // taxonomy, sorted by lift desc
  signalRules: CategoryStats[]; // current signal.ts rules evaluated as-is
  /** Context flags over ALL ticker-days (news or not); lift vs. the any-day base rate. */
  contexts: CategoryStats[];
  noCategoryNewsDays: { n: number; nBoom: number; hitRate: number; lift: number };
  dilution: {
    boomsWithLookahead: number;
    boomOfferingWithin3dPct: number;
    boomConcurrentOfferingPct: number;
    baselineOfferingWithin3dPct: number; // all news days
    midOfferingWithin3dPct: number;
    note: string;
  };
  followThrough: {
    groups: FollowGroup[];
    byCategory: FollowGroup[];
    byTiming: FollowGroup[];
    note: string;
  };
  doesntBoom: { category: CategoryStats; controlExamples: ControlExample[] }[];
  contrasts: Contrast[];
  phrases: { boomEnriched: PhraseStat[]; goodSoundingNonBoom: PhraseStat[] };
  topBooms: ExampleEvent[];
  /** Every boom in the sample, biggest first (for auditing the classification). */
  allBooms: ExampleEvent[];
  noNewsBooms: ExampleEvent[];
  caveats: string[];
  methodology: string[];
}
