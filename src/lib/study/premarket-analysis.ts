/**
 * Pure statistics for the "buy at 09:30, out by 16:00" objective: base rates, pre-open feature
 * buckets, exit-rule expectancy, opening-action buckets, and the walk-forward test of whether
 * waiting for opening confirmation beats buying at the open. No I/O.
 */
import { EXIT_RULES, HEALTH_SECTORS, median, quantile, UNTAGGED, type ExitRuleId, type GapperRow } from "./premarket-types";
import { markLabel, OPENING_MARKS, type OpeningMark, type OpeningRead } from "./premarket-opening";

// ---------- base rates ----------

export interface ThresholdCount {
  label: string;
  count: number;
  share: number | null;
}

export interface BaseRates {
  n: number;
  hodFromOpen: ThresholdCount[]; // regular-session high >= open × (1 + t)
  closeFromOpen: ThresholdCount[]; // close >= open × (1 + t)
  lowFromOpen: ThresholdCount[]; // regular-session low <= open × (1 − t)
}

export const UP_THRESHOLDS = [0.1, 0.2, 0.3, 0.5, 1];
export const DOWN_THRESHOLDS = [0.1, 0.2, 0.3, 0.5];

export function baseRates(rows: GapperRow[]): BaseRates {
  const n = rows.length;
  const count = (label: string, pred: (r: GapperRow) => boolean): ThresholdCount => {
    const c = rows.filter(pred).length;
    return { label, count: c, share: n ? c / n : null };
  };
  return {
    n,
    hodFromOpen: UP_THRESHOLDS.map((t) => count(`≥ +${t * 100}%`, (r) => r.hodFromOpenPct >= t)),
    closeFromOpen: UP_THRESHOLDS.map((t) => count(`≥ +${t * 100}%`, (r) => r.closeVsOpenPct >= t)),
    lowFromOpen: DOWN_THRESHOLDS.map((t) => count(`≤ −${t * 100}%`, (r) => r.lowFromOpenPct <= -t)),
  };
}

// ---------- pre-open feature buckets ----------

export interface BucketStat {
  label: string;
  n: number;
  hit20: number | null; // P(HOD ≥ +20% from open)
  hit50: number | null; // P(HOD ≥ +50% from open)
  lift50: number | null; // hit50 / overall hit50
  closeUp: number | null; // P(close > open)
  medianHod: number | null;
  medianClose: number | null;
  highlight?: boolean;
}

export interface BucketGroup {
  title: string;
  note?: string;
  buckets: BucketStat[];
}

function shareOf<T>(rows: T[], pred: (r: T) => boolean): number | null {
  return rows.length ? rows.filter(pred).length / rows.length : null;
}

function bucketStat(label: string, rows: GapperRow[], base50: number | null, highlight = false): BucketStat {
  const hit50 = shareOf(rows, (r) => r.hodFromOpenPct >= 0.5);
  return {
    label,
    n: rows.length,
    hit20: shareOf(rows, (r) => r.hodFromOpenPct >= 0.2),
    hit50,
    lift50: hit50 !== null && base50 ? hit50 / base50 : null,
    closeUp: shareOf(rows, (r) => r.closedAboveOpen),
    medianHod: median(rows.map((r) => r.hodFromOpenPct)),
    medianClose: median(rows.map((r) => r.closeVsOpenPct)),
    highlight,
  };
}

type RangeDef = [string, (r: GapperRow) => boolean];

function rangeBuckets(
  get: (r: GapperRow) => number | null,
  edges: number[],
  fmt: (x: number) => string,
  unknownLabel = "Unknown"
): RangeDef[] {
  const defs: RangeDef[] = [];
  for (let i = 0; i <= edges.length; i++) {
    const lo = i === 0 ? -Infinity : edges[i - 1];
    const hi = i === edges.length ? Infinity : edges[i];
    const label = lo === -Infinity ? `< ${fmt(hi)}` : hi === Infinity ? `≥ ${fmt(lo)}` : `${fmt(lo)} – ${fmt(hi)}`;
    defs.push([
      label,
      (r) => {
        const v = get(r);
        return v !== null && v >= lo && v < hi;
      },
    ]);
  }
  defs.push([unknownLabel, (r) => get(r) === null]);
  return defs;
}

const pctFmt = (x: number) => `${Math.round(x * 100)}%`;
const sharesFmt = (x: number) => (x >= 1e6 ? `${x / 1e6}M` : `${x / 1e3}k`);
const usdFmt = (x: number) => (x >= 1e9 ? `$${x / 1e9}B` : x >= 1e6 ? `$${x / 1e6}M` : `$${x}`);

export function featureBuckets(rows: GapperRow[]): BucketGroup[] {
  const base50 = shareOf(rows, (r) => r.hodFromOpenPct >= 0.5);
  const group = (title: string, defs: RangeDef[], note?: string): BucketGroup => ({
    title,
    note,
    buckets: defs
      .map(([label, pred]) => bucketStat(label, rows.filter(pred), base50))
      .filter((b) => b.n > 0),
  });
  const tagMap = new Map<string, GapperRow[]>();
  const sectorMap = new Map<string, GapperRow[]>();
  for (const r of rows) {
    for (const t of r.hasNews ? (r.tags.length ? r.tags : [UNTAGGED]) : ["No matched news"]) {
      tagMap.set(t, [...(tagMap.get(t) ?? []), r]);
    }
    sectorMap.set(r.sector, [...(sectorMap.get(r.sector) ?? []), r]);
  }
  const health = rows.filter((r) => HEALTH_SECTORS.includes(r.sector));

  return [
    group(
      "Last pre-market price vs prior close",
      rangeBuckets((r) => r.pmLastPct, [0.1, 0.2, 0.3, 0.5, 1], pctFmt),
      "< 10% = qualified on its pre-market high but slipped back before the bell."
    ),
    group("Pre-market high vs prior close", rangeBuckets((r) => r.pmHighPct, [0.2, 0.3, 0.5, 1], pctFmt)),
    group(
      "Pre-market volume ÷ 20-day average daily volume",
      rangeBuckets((r) => r.pmVolumeRatio, [0.25, 1, 3, 10], (x) => `${x}×`)
    ),
    group("Pre-market volume (shares)", rangeBuckets((r) => r.pmVolume, [250e3, 1e6, 5e6, 20e6], sharesFmt)),
    group("Prior close (price)", rangeBuckets((r) => r.prevClose, [1, 2, 5, 20], (x) => `$${x}`)),
    group(
      "Float (current, TradingView)",
      rangeBuckets((r) => r.floatShares, [5e6, 20e6, 100e6], sharesFmt),
      "Today's float, not the float on the gap day: reverse splits and offerings since then are not reflected."
    ),
    group("Market cap (current)", rangeBuckets((r) => r.marketCap, [50e6, 300e6, 2e9], usdFmt)),
    group(
      "Pre-market close location (last PM price ÷ PM high)",
      rangeBuckets((r) => r.pmCloseLocation, [0.7, 0.85, 0.95], (x) => x.toFixed(2)),
      "≥ 0.95 = the stock was still near its pre-market high at 09:29."
    ),
    group("Overnight news", [
      ["Has a matched headline", (r) => r.hasNews],
      ["No matched news", (r) => !r.hasNews],
    ]),
    {
      title: "Catalyst tag",
      note: "Keyword tags (a gapper with several tags counts in each). 'Untagged' = has news the keyword list doesn't cover.",
      buckets: [...tagMap.entries()]
        .map(([t, list]) => bucketStat(t, list, base50))
        .sort((a, b) => b.n - a.n),
    },
    {
      title: "Sector (TradingView, current)",
      buckets: [
        bucketStat(`Health (all): ${HEALTH_SECTORS.join(" + ")}`, health, base50, true),
        ...[...sectorMap.entries()]
          .map(([s, list]) => bucketStat(s, list, base50, HEALTH_SECTORS.includes(s)))
          .sort((a, b) => Number(!!b.highlight) - Number(!!a.highlight) || b.n - a.n),
      ].filter((b) => b.n > 0),
    },
  ];
}

// ---------- trade statistics ----------

export interface TradeStats {
  n: number;
  winRate: number | null; // return > 0
  mean: number | null;
  median: number | null;
  worst: number | null;
  best: number | null;
  p25: number | null;
  p75: number | null;
}

export function tradeStats(returns: number[]): TradeStats {
  const n = returns.length;
  return {
    n,
    winRate: n ? returns.filter((x) => x > 0).length / n : null,
    mean: n ? returns.reduce((s, x) => s + x, 0) / n : null,
    median: median(returns),
    worst: n ? Math.min(...returns) : null,
    best: n ? Math.max(...returns) : null,
    p25: quantile(returns, 0.25),
    p75: quantile(returns, 0.75),
  };
}

/** Rough round-trip cost for small caps (spread + slippage), subtracted per trade. */
export const SLIPPAGE_ROUND_TRIP = 0.01;

export function exitExpectancy(rows: GapperRow[]): { id: ExitRuleId; label: string; stats: TradeStats }[] {
  return EXIT_RULES.map((rule) => ({
    id: rule.id,
    label: rule.label,
    stats: tradeStats(rows.map((r) => r.exits[rule.id])),
  }));
}

// ---------- opening-action buckets ----------

export interface OpeningBucketStat {
  label: string;
  n: number;
  pRest20: number | null; // high after entry ≥ +20%
  pRest50: number | null;
  lift50: number | null;
  pCloseUp: number | null; // close > entry
  medianRestHigh: number | null;
  medianRestClose: number | null;
}

const readAt = (r: GapperRow, mi: number): OpeningRead | null =>
  Array.isArray(r.opening) ? (r.opening[mi] ?? null) : null;

function openingStat(label: string, reads: OpeningRead[], base50: number | null): OpeningBucketStat {
  const done = reads.filter((o) => o.restHighPct !== null && o.restClosePct !== null);
  const p50 = shareOf(done, (o) => o.restHighPct! >= 0.5);
  return {
    label,
    n: done.length,
    pRest20: shareOf(done, (o) => o.restHighPct! >= 0.2),
    pRest50: p50,
    lift50: p50 !== null && base50 ? p50 / base50 : null,
    pCloseUp: shareOf(done, (o) => o.restClosePct! > 0),
    medianRestHigh: median(done.map((o) => o.restHighPct!)),
    medianRestClose: median(done.map((o) => o.restClosePct!)),
  };
}

export function openingBuckets(rows: GapperRow[], mark: OpeningMark): OpeningBucketStat[] {
  const mi = OPENING_MARKS.indexOf(mark);
  const reads = rows.map((r) => readAt(r, mi)).filter((o): o is OpeningRead => !!o && o.restHighPct !== null);
  const base50 = shareOf(reads, (o) => o.restHighPct! >= 0.5);
  const defs: [string, (o: OpeningRead) => boolean][] = [
    ["Red at the mark (below the open)", (o) => o.retPct < 0],
    ["Up 0–10% from the open", (o) => o.retPct >= 0 && o.retPct < 0.1],
    ["Up > 10% from the open", (o) => o.retPct >= 0.1],
    [
      "Up > 10%, ≥ 5× pre-market volume rate, above PM high",
      (o) => o.retPct >= 0.1 && (o.volRateVsPm ?? 0) >= 5 && o.brokePmHigh,
    ],
    ["Above session VWAP", (o) => o.aboveVwap],
    ["Below session VWAP", (o) => !o.aboveVwap],
    ["Broke the pre-market high", (o) => o.brokePmHigh],
    ["Has not broken the pre-market high", (o) => !o.brokePmHigh],
    ["Volume rate ≥ 5× the pre-market rate", (o) => (o.volRateVsPm ?? 0) >= 5],
    ["Volume rate < 2× the pre-market rate", (o) => o.volRateVsPm !== null && o.volRateVsPm < 2],
    ["Window volume ≥ 30% of 20-day avg daily volume", (o) => (o.volRatioAvg ?? 0) >= 0.3],
  ];
  if (mark >= 15) {
    defs.push(
      ["Fast spike: window high set in the first 5 min", (o) => o.lastNewHighMin < 5],
      ["Steady grind: new high in the last 3 min of the window", (o) => o.lastNewHighMin >= mark - 3],
      ["Pulled back ≥ 10% from the window high at some point", (o) => o.maxPullbackPct <= -0.1]
    );
  }
  return [
    openingStat(`All gappers with an entry at ${markLabel(mark)}`, reads, base50),
    ...defs.map(([label, pred]) => openingStat(label, reads.filter(pred), base50)),
  ];
}

// ---------- confirmation vs buying at the open (walk-forward) ----------

export interface ConfirmationRule {
  mark: OpeningMark;
  minRet: number | null; // retPct > minRet
  vwap: boolean;
  pmBreak: boolean;
  grind: boolean;
  volRate: boolean; // volRateVsPm >= 3
}

export function describeRule(c: ConfirmationRule): string {
  const parts: string[] = [];
  if (c.minRet !== null) parts.push(c.minRet === 0 ? "above the open" : `up > ${Math.round(c.minRet * 100)}%`);
  if (c.vwap) parts.push("above VWAP");
  if (c.pmBreak) parts.push("broke PM high");
  if (c.grind) parts.push("still making highs");
  if (c.volRate) parts.push("vol rate ≥ 3× PM");
  return `Buy ${markLabel(c.mark)} if ${parts.length ? parts.join(", ") : "no filter"}`;
}

function passes(c: ConfirmationRule, o: OpeningRead): boolean {
  if (c.minRet !== null && !(o.retPct > c.minRet)) return false;
  if (c.vwap && !o.aboveVwap) return false;
  if (c.pmBreak && !o.brokePmHigh) return false;
  if (c.grind && o.lastNewHighMin < c.mark - 3) return false;
  if (c.volRate && !((o.volRateVsPm ?? 0) >= 3)) return false;
  return true;
}

function allRules(mark: OpeningMark): ConfirmationRule[] {
  const out: ConfirmationRule[] = [];
  for (const minRet of [null, 0, 0.05, 0.1])
    for (const vwap of [false, true])
      for (const pmBreak of [false, true])
        for (const grind of mark >= 15 ? [false, true] : [false])
          for (const volRate of [false, true]) out.push({ mark, minRet, vwap, pmBreak, grind, volRate });
  return out;
}

function ruleReturns(rows: GapperRow[], c: ConfirmationRule, exit: ExitRuleId): number[] {
  const mi = OPENING_MARKS.indexOf(c.mark);
  const out: number[] = [];
  for (const r of rows) {
    const o = readAt(r, mi);
    if (!o || !o.exits || !passes(c, o)) continue;
    const ret = o.exits[exit];
    if (ret !== null && ret !== undefined) out.push(ret);
  }
  return out;
}

export interface ComparisonRow {
  label: string;
  kind: "blind-open" | "blind-mark" | "confirmed" | "orb";
  test: TradeStats;
  keptShare: number | null; // trades / test gapper-days
  train: TradeStats | null; // for selected rules: how it looked on the training split
}

export interface ConfirmationReport {
  trainDays: number;
  testDays: number;
  trainRows: number;
  testRows: number;
  splitDate: string | null; // first test day
  minTrainTrades: number;
  byExit: { exit: ExitRuleId; label: string; rows: ComparisonRow[] }[];
}

/**
 * Single chronological split (first half of the days = training). For every exit rule and
 * opening mark, the confirmation filter with the best mean training return (at least
 * `minTrainTrades` training trades) is chosen on the training days only and reported on the
 * test days, next to buying blind at 09:30 and at the mark with no filter.
 */
export function confirmationReport(rows: GapperRow[], minTrainTrades = 20): ConfirmationReport {
  const days = [...new Set(rows.map((r) => r.date))].sort();
  const split = Math.floor(days.length / 2);
  const splitDate = days[split] ?? null;
  const train = splitDate ? rows.filter((r) => r.date < splitDate) : rows;
  const test = splitDate ? rows.filter((r) => r.date >= splitDate) : [];
  const kept = (n: number) => (test.length ? n / test.length : null);

  const byExit = EXIT_RULES.map((rule) => {
    const out: ComparisonRow[] = [];
    const blind = tradeStats(test.map((r) => r.exits[rule.id]));
    out.push({ label: "Buy the 09:30 open (no filter)", kind: "blind-open", test: blind, keptShare: kept(blind.n), train: tradeStats(train.map((r) => r.exits[rule.id])) });

    for (const mark of OPENING_MARKS) {
      if (rule.atMinutes !== undefined && rule.atMinutes <= 570 + mark) continue;
      const noFilter: ConfirmationRule = { mark, minRet: null, vwap: false, pmBreak: false, grind: false, volRate: false };
      const t0 = tradeStats(ruleReturns(test, noFilter, rule.id));
      out.push({
        label: `Buy at ${markLabel(mark)} (no filter)`,
        kind: "blind-mark",
        test: t0,
        keptShare: kept(t0.n),
        train: tradeStats(ruleReturns(train, noFilter, rule.id)),
      });

      let best: { c: ConfirmationRule; stats: TradeStats } | null = null;
      for (const c of allRules(mark)) {
        if (c.minRet === null && !c.vwap && !c.pmBreak && !c.grind && !c.volRate) continue;
        const s = tradeStats(ruleReturns(train, c, rule.id));
        if (s.n < minTrainTrades || s.mean === null) continue;
        if (!best || s.mean > (best.stats.mean ?? -Infinity)) best = { c, stats: s };
      }
      if (best) {
        const ts = tradeStats(ruleReturns(test, best.c, rule.id));
        out.push({
          label: `${describeRule(best.c)} (chosen on training)`,
          kind: "confirmed",
          test: ts,
          keptShare: kept(ts.n),
          train: best.stats,
        });
      }
    }

    const orbReturns = (rs: GapperRow[]) =>
      rs
        .map((r) => (r.orb20 ? r.orb20.exits[rule.id] : null))
        .filter((x): x is number => x !== null && x !== undefined);
    const orbTest = tradeStats(orbReturns(test));
    if (rule.atMinutes === undefined || rule.atMinutes > 600) {
      out.push({
        label: "Buy a break of the 09:30–09:50 high (buy-stop)",
        kind: "orb",
        test: orbTest,
        keptShare: kept(orbTest.n),
        train: tradeStats(orbReturns(train)),
      });
    }
    return { exit: rule.id, label: rule.label, rows: out };
  });

  return {
    trainDays: split,
    testDays: days.length - split,
    trainRows: train.length,
    testRows: test.length,
    splitDate,
    minTrainTrades,
    byExit,
  };
}
