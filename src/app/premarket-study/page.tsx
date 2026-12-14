import type { Metadata } from "next";
import Link from "next/link";
import { readStudy, STUDY_PARAMS } from "@/lib/study/premarket-builder";

// The rebuild job is local-only (see /api/premarket-study/rebuild); a deployment shows the
// committed snapshot and hides the button.
const CAN_REBUILD = !process.env.VERCEL;
import {
  byTag,
  bySector,
  GAP_BUCKETS,
  groupStats,
  HEALTH_FILTER,
  HEALTH_SECTORS,
  isHealth,
  SEGMENTS,
  timeDistribution,
  toTableRow,
  type GapperRow,
  type GroupStats,
} from "@/lib/study/premarket-types";
import {
  baseRates,
  confirmationReport,
  exitExpectancy,
  featureBuckets,
  openingBuckets,
  SLIPPAGE_ROUND_TRIP,
  type BucketGroup,
  type ComparisonRow,
  type OpeningBucketStat,
  type ThresholdCount,
  type TradeStats,
} from "@/lib/study/premarket-analysis";
import { DEFAULT_K, forecastIntraday, SHRINK_K, type ProbabilityScore } from "@/lib/study/premarket-forecast";
import { markLabel, OPENING_MARKS } from "@/lib/study/premarket-opening";
import { getLiveGapInputs, type LiveGapInputs } from "@/lib/study/premarket-live";
import { RebuildButton } from "@/components/premarket/RebuildButton";
import { TimeToHodChart } from "@/components/premarket/TimeToHodChart";
import { GapperTable } from "@/components/premarket/GapperTable";
import { FanChart } from "@/components/premarket/FanChart";
import { Tabs } from "@/components/premarket/Tabs";
import { TodaysCandidatesSection } from "@/components/premarket/TodaysCandidatesSection";
import { ShapeOfDaySection } from "@/components/premarket/ShapeOfDaySection";
import { PremarketDoubleSection } from "@/components/premarket/PremarketDoubleSection";
import { SectorFilter } from "@/components/SectorFilter";

export const metadata: Metadata = {
  title: "Pre-market Gapper Study",
  description: "How US stocks gapping 10%+ pre-market actually traded after the open: run-ups, drawdowns, time of the high and exit returns.",
};


export const dynamic = "force-dynamic";

const MIN_N = 10;

type Scope = "news" | "all" | "nonews";
const SCOPES: { id: Scope; label: string }[] = [
  { id: "news", label: "News gappers" },
  { id: "all", label: "All gappers" },
  { id: "nonews", label: "No-news gappers" },
];

// ---------- formatting ----------

function pct(v: number | null | undefined, digits = 1, signed = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${signed && v > 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
}

function share(v: number | null | undefined): string {
  return v === null || v === undefined ? "–" : `${Math.round(v * 100)}%`;
}

function mins(v: number | null): string {
  return v === null ? "–" : `${Math.round(v)} min`;
}

function num(v: number | null | undefined, digits = 2): string {
  return v === null || v === undefined ? "–" : v.toFixed(digits);
}

function signCls(v: number | null | undefined): string {
  if (v === null || v === undefined) return "text-neutral-500";
  return v > 0 ? "text-emerald-400" : v < 0 ? "text-red-400" : "text-neutral-400";
}

function fmtBuilt(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Toronto",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const TH = "py-2 pr-4 whitespace-nowrap";
const THEAD_ROW = "text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide";

function SmallN() {
  return (
    <span className="ml-2 text-[10px] uppercase text-amber-500/70" title={`Fewer than ${MIN_N} cases`}>
      small n
    </span>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border border-neutral-800 bg-neutral-900/40 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="text-xl font-semibold tabular-nums text-neutral-100">{value}</div>
      {sub && <div className="text-[11px] text-neutral-500">{sub}</div>}
    </div>
  );
}

function Section({
  title,
  sample,
  intro,
  children,
}: {
  title: string;
  sample?: string; // what the section is measured on (the page mixes samples)
  intro?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-neutral-100">{title}</h2>
        {sample && (
          <div className="inline-block rounded border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300">
            Sample: {sample}
          </div>
        )}
        {intro && <div className="text-xs text-neutral-500 max-w-4xl space-y-1">{intro}</div>}
      </div>
      {children}
    </section>
  );
}

// ---------- tables ----------

function StatsTable({
  title,
  groups,
  note,
  highlight,
}: {
  title: string;
  groups: { label: string; stats: GroupStats }[];
  note?: string;
  highlight?: (label: string) => boolean;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-neutral-200">{title}</h3>
      {note && <p className="text-xs text-neutral-500 max-w-3xl">{note}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className={THEAD_ROW}>
              <th className={TH}>Group</th>
              <th className={TH}>n</th>
              <th className={TH} title="Median minutes from 09:30 to the regular-session high">
                Med. min to HOD
              </th>
              <th className={TH} title="Regular-session HOD within 30 min and above the PM high">
                HOD ≤ 30 min
              </th>
              <th className={TH} title="Pre-market high above the regular-session high">
                HOD in PM
              </th>
              <th className={TH}>Med. gap</th>
              <th className={TH}>HOD vs open (med / p75)</th>
              <th className={TH}>HOD vs prior close (med / p75)</th>
              <th className={TH} title="Median lowest low between the open and the HOD bar">
                Med. dip before HOD
              </th>
              <th className={TH}>Closed &gt; open</th>
              <th className={TH}>Med. close vs open</th>
              <th className={TH}>Med. fade from HOD</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(({ label, stats: s }) => {
              const small = s.n < MIN_N;
              const hl = highlight?.(label) ?? false;
              return (
                <tr
                  key={label}
                  className={`border-b border-neutral-900 tabular-nums ${small ? "text-neutral-600" : "text-neutral-300"} ${
                    hl ? "bg-emerald-500/10" : ""
                  }`}
                >
                  <td className={`py-1.5 pr-4 whitespace-nowrap ${hl ? "font-semibold text-emerald-300" : ""}`}>
                    {label}
                    {small && <SmallN />}
                  </td>
                  <td className="py-1.5 pr-4">{s.n}</td>
                  <td className="py-1.5 pr-4">{mins(s.medianMinutesToHod)}</td>
                  <td className="py-1.5 pr-4">{share(s.hodFirst30Share)}</td>
                  <td className="py-1.5 pr-4">{share(s.hodPremarketShare)}</td>
                  <td className="py-1.5 pr-4">{pct(s.medianGap)}</td>
                  <td className="py-1.5 pr-4">
                    {pct(s.medianHodFromOpen)} / {pct(s.p75HodFromOpen)}
                  </td>
                  <td className="py-1.5 pr-4">
                    {pct(s.medianHodFromClose)} / {pct(s.p75HodFromClose)}
                  </td>
                  <td className="py-1.5 pr-4">{pct(s.medianDrawdown)}</td>
                  <td className="py-1.5 pr-4">{share(s.closedAboveOpenShare)}</td>
                  <td className="py-1.5 pr-4">{pct(s.medianCloseVsOpen)}</td>
                  <td className="py-1.5 pr-4">{pct(s.medianFade)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ThresholdColumn({ title, rows, n }: { title: string; rows: ThresholdCount[]; n: number }) {
  return (
    <div className="rounded border border-neutral-800 p-3">
      <div className="text-xs font-semibold text-neutral-300 mb-2">{title}</div>
      <table className="w-full text-sm">
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="tabular-nums">
              <td className="py-0.5 pr-3 text-neutral-400 whitespace-nowrap">{r.label}</td>
              <td className="py-0.5 pr-3 text-right text-neutral-100 font-semibold">{share(r.share)}</td>
              <td className="py-0.5 text-right text-neutral-500 text-xs">
                {r.count} / {n}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FeatureBucketTable({ group }: { group: BucketGroup }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold text-neutral-200">{group.title}</h3>
      {group.note && <p className="text-xs text-neutral-500">{group.note}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className={THEAD_ROW}>
              <th className={TH}>Bucket</th>
              <th className={TH}>n</th>
              <th className={TH}>P(HOD ≥ +50%)</th>
              <th className={TH} title="P(+50%) in the bucket ÷ P(+50%) across the whole sample">
                Lift (+50%)
              </th>
              <th className={TH}>P(HOD ≥ +20%)</th>
              <th className={TH}>P(close &gt; open)</th>
              <th className={TH}>Med. HOD vs open</th>
              <th className={TH}>Med. close vs open</th>
            </tr>
          </thead>
          <tbody>
            {group.buckets.map((b) => {
              const small = b.n < MIN_N;
              return (
                <tr
                  key={b.label}
                  className={`border-b border-neutral-900 tabular-nums ${small ? "text-neutral-600" : "text-neutral-300"} ${
                    b.highlight ? "bg-emerald-500/10" : ""
                  }`}
                >
                  <td className={`py-1.5 pr-4 whitespace-nowrap ${b.highlight ? "font-semibold text-emerald-300" : ""}`}>
                    {b.label}
                    {small && <SmallN />}
                  </td>
                  <td className="py-1.5 pr-4">{b.n}</td>
                  <td className="py-1.5 pr-4 font-semibold">{share(b.hit50)}</td>
                  <td
                    className={`py-1.5 pr-4 ${
                      !small && b.lift50 !== null && b.lift50 >= 1.5 ? "text-emerald-400" : !small && b.lift50 !== null && b.lift50 <= 0.67 ? "text-red-400" : ""
                    }`}
                  >
                    {b.lift50 === null ? "–" : `${b.lift50.toFixed(2)}×`}
                  </td>
                  <td className="py-1.5 pr-4">{share(b.hit20)}</td>
                  <td className="py-1.5 pr-4">{share(b.closeUp)}</td>
                  <td className="py-1.5 pr-4">{pct(b.medianHod)}</td>
                  <td className="py-1.5 pr-4">{pct(b.medianClose)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TradeCells({ s, dim }: { s: TradeStats; dim?: boolean }) {
  const cls = dim ? "text-neutral-600" : "";
  return (
    <>
      <td className={`py-1.5 pr-4 ${cls}`}>{s.n}</td>
      <td className={`py-1.5 pr-4 ${cls}`}>{share(s.winRate)}</td>
      <td className={`py-1.5 pr-4 font-semibold ${dim ? cls : signCls(s.mean)}`}>{pct(s.mean)}</td>
      <td className={`py-1.5 pr-4 ${dim ? cls : signCls(s.mean === null ? null : s.mean - SLIPPAGE_ROUND_TRIP)}`}>
        {pct(s.mean === null ? null : s.mean - SLIPPAGE_ROUND_TRIP)}
      </td>
      <td className={`py-1.5 pr-4 ${dim ? cls : signCls(s.median)}`}>{pct(s.median)}</td>
      <td className={`py-1.5 pr-4 ${dim ? cls : "text-red-400"}`}>{pct(s.worst)}</td>
      <td className={`py-1.5 pr-4 ${dim ? cls : "text-emerald-400"}`}>{pct(s.best)}</td>
    </>
  );
}

const TRADE_HEAD = (
  <>
    <th className={TH}>Trades</th>
    <th className={TH}>Win rate</th>
    <th className={TH}>Avg</th>
    <th className={TH} title={`Average minus a ${SLIPPAGE_ROUND_TRIP * 100}% round-trip cost`}>
      Avg − {SLIPPAGE_ROUND_TRIP * 100}%
    </th>
    <th className={TH}>Median</th>
    <th className={TH}>Worst</th>
    <th className={TH}>Best</th>
  </>
);

function OpeningBucketTable({ rows }: { rows: OpeningBucketStat[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={TH}>Opening read at the mark</th>
            <th className={TH}>n</th>
            <th className={TH}>P(high after ≥ +20%)</th>
            <th className={TH}>P(high after ≥ +50%)</th>
            <th className={TH}>Lift (+50%)</th>
            <th className={TH}>P(close &gt; entry)</th>
            <th className={TH}>Med. high after entry</th>
            <th className={TH}>Med. close vs entry</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b, i) => {
            const small = b.n < MIN_N;
            return (
              <tr
                key={b.label}
                className={`border-b border-neutral-900 tabular-nums ${small ? "text-neutral-600" : "text-neutral-300"} ${
                  i === 0 ? "font-semibold" : ""
                }`}
              >
                <td className="py-1.5 pr-4">
                  {b.label}
                  {small && <SmallN />}
                </td>
                <td className="py-1.5 pr-4">{b.n}</td>
                <td className="py-1.5 pr-4">{share(b.pRest20)}</td>
                <td className="py-1.5 pr-4">{share(b.pRest50)}</td>
                <td className="py-1.5 pr-4">{b.lift50 === null ? "–" : `${b.lift50.toFixed(2)}×`}</td>
                <td className="py-1.5 pr-4">{share(b.pCloseUp)}</td>
                <td className="py-1.5 pr-4">{pct(b.medianRestHigh)}</td>
                <td className={`py-1.5 pr-4 ${small ? "" : signCls(b.medianRestClose)}`}>{pct(b.medianRestClose)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ComparisonTable({ rows }: { rows: ComparisonRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={TH}>Entry</th>
            <th className={TH} title="Share of test-period gapper-days the entry rule trades">
              Kept
            </th>
            {TRADE_HEAD}
            <th className={TH} title="The same rule on the training days (where it was chosen)">
              Train: n / avg
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const small = r.test.n < MIN_N;
            return (
              <tr
                key={r.label}
                className={`border-b border-neutral-900 tabular-nums text-neutral-300 ${
                  r.kind === "blind-open" ? "bg-neutral-900/60" : r.kind === "confirmed" ? "bg-sky-500/5" : ""
                }`}
              >
                <td className="py-1.5 pr-4 max-w-[26rem]">
                  {r.label}
                  {small && <SmallN />}
                </td>
                <td className="py-1.5 pr-4">{share(r.keptShare)}</td>
                <TradeCells s={r.test} dim={small} />
                <td className="py-1.5 pr-4 text-neutral-500 whitespace-nowrap">
                  {r.train ? `${r.train.n} / ${pct(r.train.mean)}` : "–"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ScoreTable({ scores, title }: { scores: ProbabilityScore[]; title?: string }) {
  return (
    <div className="overflow-x-auto">
      {title && <div className="text-xs font-semibold text-neutral-300 mb-1">{title}</div>}
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={TH}>Target</th>
            <th className={TH}>n</th>
            <th className={TH}>Observed rate</th>
            <th className={TH} title="0.5 = no ranking skill, 1 = perfect">
              AUC
            </th>
            <th className={TH} title="Lower is better">
              Brier (model)
            </th>
            <th className={TH} title="Always predicting the training base rate">
              Brier (base rate)
            </th>
          </tr>
        </thead>
        <tbody>
          {scores.map((s) => (
            <tr key={s.target} className="border-b border-neutral-900 tabular-nums text-neutral-300">
              <td className="py-1.5 pr-4">{s.target}</td>
              <td className="py-1.5 pr-4">{s.n}</td>
              <td className="py-1.5 pr-4">{share(s.baseRate)}</td>
              <td
                className={`py-1.5 pr-4 font-semibold ${
                  s.auc === null ? "" : s.auc >= 0.6 ? "text-emerald-400" : s.auc < 0.55 ? "text-amber-400" : ""
                }`}
              >
                {num(s.auc)}
              </td>
              <td
                className={`py-1.5 pr-4 ${
                  s.brier !== null && s.brierBase !== null ? (s.brier < s.brierBase ? "text-emerald-400" : "text-red-400") : ""
                }`}
              >
                {num(s.brier, 3)}
              </td>
              <td className="py-1.5 pr-4 text-neutral-500">{num(s.brierBase, 3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CalibrationTable({ score }: { score: ProbabilityScore }) {
  return (
    <table className="w-full text-sm border-collapse">
      <thead>
        <tr className={THEAD_ROW}>
          <th className={TH}>Predicted</th>
          <th className={TH}>n</th>
          <th className={TH}>Mean predicted</th>
          <th className={TH}>Observed</th>
        </tr>
      </thead>
      <tbody>
        {score.calibration.map((b) => (
          <tr
            key={b.label}
            className={`border-b border-neutral-900 tabular-nums ${b.n < MIN_N ? "text-neutral-600" : "text-neutral-300"}`}
          >
            <td className="py-1 pr-4">{b.label}</td>
            <td className="py-1 pr-4">{b.n}</td>
            <td className="py-1 pr-4">{share(b.meanPredicted)}</td>
            <td className="py-1 pr-4 font-semibold">{share(b.observed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------- page ----------

export default async function PremarketStudyPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const sector = first(sp.sector) || null;
  const scopeParam = first(sp.scope);
  const scope: Scope = scopeParam === "all" || scopeParam === "nonews" ? scopeParam : "news";
  const fc = (first(sp.fc) ?? "").trim().toUpperCase().replace(/[^A-Z.]/g, "").slice(0, 8) || null;
  const study = await readStudy();

  const href = (patch: Record<string, string | null>) => {
    const params = new URLSearchParams();
    const cur: Record<string, string | null> = { scope: scope === "news" ? null : scope, sector, fc, ...patch };
    for (const [k, v] of Object.entries(cur)) if (v) params.set(k, v);
    const qs = params.toString();
    return qs ? `/premarket-study?${qs}` : "/premarket-study";
  };

  if (!study || study.gappers.length === 0) {
    return (
      <div className="p-6 space-y-4">
        <h1 className="text-lg font-semibold">Pre-market Gapper Study</h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          No study data yet. Building it takes a few thousand Alpaca requests (roughly 30 minutes for{" "}
          {STUDY_PARAMS.lookbackDays} trading days at ~90 requests/min). Start it below; the page fills in day by
          day.
        </p>
        {CAN_REBUILD && <RebuildButton />}
      </div>
    );
  }

  const all = study.gappers;
  const inScope = (r: GapperRow) => (scope === "all" ? true : scope === "news" ? r.hasNews : !r.hasNews);
  const inSector = (r: GapperRow) => (!sector ? true : sector === HEALTH_FILTER ? isHealth(r) : r.sector === sector);
  const rows = all.filter((r) => inScope(r) && inSector(r));
  const overall = groupStats(rows);
  const dist = timeDistribution(rows);
  const sectors = [...new Set(all.map((r) => r.sector))].sort();
  const healthOnly = sector === HEALTH_FILTER;
  const oldest = study.days[study.days.length - 1]?.date;
  const newest = study.days[0]?.date;
  const marketDays = study.days.filter((d) => d.spyGapPct !== null && Math.abs(d.spyGapPct) >= 0.01);
  const firstHourShare = rows.length
    ? rows.filter((r) => !r.hodInPremarket && r.minutesToHod < 60).length / rows.length
    : null;
  const newsCount = all.filter((r) => r.hasNews).length;
  const scopeLabel = SCOPES.find((s) => s.id === scope)!.label;

  const sessions = `last ${study.days.length} sessions (${oldest} → ${newest})`;
  const sampleLabel = `${scopeLabel.toLowerCase()}${sector ? ` · ${sector}` : ""} · ${sessions} · n = ${rows.length}`;
  const rates = baseRates(rows);
  // Gappers that qualified on the pre-market high alone (last PM print under +10%) dilute the
  // hit rates; shown separately so this sample can be compared with others on the page.
  const pmHeld = rows.filter((r) => r.pmLastPct >= STUDY_PARAMS.minGapPct);
  const pmHeldRates = baseRates(pmHeld);
  const buckets = featureBuckets(rows);
  const expectancy = exitExpectancy(rows);
  const confirmation = confirmationReport(rows);
  const bt = study.backtest;

  // Sector table: health sectors pinned to the top, plus a combined health row.
  const sectorTable = [
    { label: `${HEALTH_FILTER}: ${HEALTH_SECTORS.join(" + ")}`, stats: groupStats(rows.filter(isHealth)) },
    ...bySector(rows)
      .sort((a, b) => Number(HEALTH_SECTORS.includes(b.sector)) - Number(HEALTH_SECTORS.includes(a.sector)))
      .map((g) => ({ label: g.sector, stats: groupStats(g.rows) })),
  ];

  // Forecast for a ticker typed into the form (live data; never on a plain page load).
  let live: LiveGapInputs | null = null;
  let liveError: string | null = null;
  if (fc) {
    try {
      live = await getLiveGapInputs(fc);
      if (!live) liveError = `${fc}: no US common-stock listing or no pre-market price found.`;
    } catch (err) {
      liveError = err instanceof Error ? err.message : String(err);
    }
  }
  const forecast = live ? forecastIntraday(all, live.features, { k: DEFAULT_K, opening: live.opening }) : null;
  const fanMarks = forecast
    ? forecast.marks.filter((m) => !forecast.usedOpening || m.minutes > 570 + forecast.usedOpening)
    : [];

  return (
    <div className="p-6 space-y-10">
      {/* ---------- header ---------- */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-lg font-semibold">Pre-market Gapper Study</h1>
          {CAN_REBUILD && <RebuildButton />}
        </div>
        <p className="text-sm text-neutral-400 max-w-4xl">
          US stocks trading at least {pct(STUDY_PARAMS.minGapPct, 0)} above the prior close in the pre-market on real
          volume, measured for the trade &ldquo;buy at 09:30, out before 16:00&rdquo;: how far they ran from the open,
          when the high came, how deep the drawdowns were, and what simple exits returned. These are historical
          statistics on this sample, not predictions for any future gapper. The distributions are fat-tailed, so
          medians, percentiles and counts are shown alongside averages.
        </p>
        <p className="text-xs text-neutral-500">
          Built {fmtBuilt(study.builtAt)} ET · {study.days.length} trading days ({oldest} → {newest}) · {all.length}{" "}
          gapper-days ({newsCount} with matched overnight news) · showing <b className="text-neutral-300">{rows.length}</b>{" "}
          ({scopeLabel.toLowerCase()}
          {sector ? `, ${sector}` : ""}) · data: Alpaca SIP 1-min bars + Alpaca news, TradingView listings
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1">
            {SCOPES.map((s) => (
              <Link
                key={s.id}
                href={href({ scope: s.id === "news" ? null : s.id })}
                className={`rounded border px-2 py-1 text-xs ${
                  s.id === scope
                    ? "border-sky-500/60 bg-sky-500/10 text-sky-200"
                    : "border-neutral-700 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                {s.label}
              </Link>
            ))}
          </div>
          <SectorFilter sectors={[HEALTH_FILTER, ...sectors]} current={sector} />
          <Link
            href={href({ sector: healthOnly ? null : HEALTH_FILTER })}
            className={`rounded border px-2 py-1 text-xs ${
              healthOnly
                ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300"
                : "border-neutral-700 text-neutral-400 hover:text-neutral-200"
            }`}
          >
            {healthOnly ? "Health only ✓ (show all)" : "Health only"}
          </Link>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-neutral-500">No gappers in this filter.</p>
      ) : (
        <>
          {/* ---------- objective base rates ---------- */}
          <Section
            title="Buy at 09:30, sell by 16:00: how often does it pay?"
            sample={sampleLabel}
            intro={
              <>
                <p>
                  For every gapper-day in the filter (n = {rates.n}): how often the regular-session high reached each level
                  above the 09:30 open (the best possible exit, not something you can count on catching), how often the
                  close was that far up, and how often the low dropped that far below the open at some point.
                  {rates.n < MIN_N && " Small sample."}
                </p>
                <p>
                  {rows.length - pmHeld.length} of these {rows.length} qualified on the pre-market high alone (last
                  pre-market print under {pct(STUDY_PARAMS.minGapPct, 0)}). Counting only the {pmHeld.length} still up{" "}
                  {pct(STUDY_PARAMS.minGapPct, 0)}+ at 09:29: high ≥ +20% {share(pmHeldRates.hodFromOpen[1]?.share)}, ≥ +50%{" "}
                  {share(pmHeldRates.hodFromOpen[3]?.share)}, closed ≥ +10% {share(pmHeldRates.closeFromOpen[0]?.share)}.
                  Sections from other studies on this page use a different, larger sample, so the same statistic can
                  differ between sections.
                </p>
              </>
            }
          >
            <div className="grid gap-3 md:grid-cols-3">
              <ThresholdColumn title="High of day vs open (best exit)" rows={rates.hodFromOpen} n={rates.n} />
              <ThresholdColumn title="Close vs open" rows={rates.closeFromOpen} n={rates.n} />
              <ThresholdColumn title="Low of day vs open (worst drawdown)" rows={rates.lowFromOpen} n={rates.n} />
            </div>
          </Section>
        </>
      )}

      <TodaysCandidatesSection sector={sector} />

      {rows.length > 0 && (
        <>

          {/* ---------- exit expectancy ---------- */}
          <Section
            title="Exit rules after buying the 09:30 open"
            sample={sampleLabel}
            intro={
              <>
                <p>
                  Long at the first regular-session 1-min bar&apos;s open; every gapper-day in the filter is one trade (n ={" "}
                  {rows.length}). Time exits sell at the last 1-min close before the time. Brackets scan 1-min bars: if a bar
                  touches both the stop and the target, the stop is assumed to fill first; a bar opening through the stop
                  fills at its open.
                </p>
                <p>
                  No fees or slippage are included in the raw numbers. The &ldquo;Avg − {SLIPPAGE_ROUND_TRIP * 100}%&rdquo;
                  column subtracts a rough {SLIPPAGE_ROUND_TRIP * 100}% round trip; spreads on low-priced gappers at the open
                  are often wider than that, and stops in fast names slip further.
                </p>
              </>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className={THEAD_ROW}>
                    <th className={TH}>Exit rule</th>
                    {TRADE_HEAD}
                    <th className={TH}>p25 / p75</th>
                  </tr>
                </thead>
                <tbody>
                  {expectancy.map((e) => (
                    <tr key={e.id} className="border-b border-neutral-900 tabular-nums text-neutral-300">
                      <td className="py-1.5 pr-4 whitespace-nowrap">{e.label}</td>
                      <TradeCells s={e.stats} dim={e.stats.n < MIN_N} />
                      <td className="py-1.5 pr-4 text-neutral-500 whitespace-nowrap">
                        {pct(e.stats.p25)} / {pct(e.stats.p75)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          {/* ---------- pre-open feature buckets ---------- */}
          <Section
            title="What raises the odds of a +50% open-to-high day?"
            sample={sampleLabel}
            intro={
              <p>
                Hit rate of a regular-session high at least +50% above the 09:30 open, by features known before the open.
                Lift = the bucket&apos;s hit rate ÷ the overall hit rate in this filter ({share(
                  rows.filter((r) => r.hodFromOpenPct >= 0.5).length / rows.length
                )}
                , n = {rows.length}); green ≥ 1.5×, red ≤ 0.67×. Buckets with n &lt; {MIN_N} are greyed out. These are
                one-variable-at-a-time associations on a small, overlapping sample, not independent effects.
              </p>
            }
          >
            <div className="grid gap-6 xl:grid-cols-2">
              {buckets.map((g) => (
                <FeatureBucketTable key={g.title} group={g} />
              ))}
            </div>
          </Section>

          {/* ---------- headline tiles + time to HOD ---------- */}
          <Section title="When does the high of day come?" sample={sampleLabel}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Tile label="Gapper-days (n)" value={String(overall.n)} sub={overall.n < MIN_N ? "small sample" : undefined} />
              <Tile label="Median min to HOD" value={mins(overall.medianMinutesToHod)} sub="09:30 → regular-session high" />
              <Tile
                label="HOD in first 30 min"
                value={share(overall.hodFirst30Share)}
                sub={`+ ${share(overall.hodPremarketShare)} peaked in pre-market`}
              />
              <Tile label="HOD in first hour" value={share(firstHourShare)} sub="excl. pre-market peaks" />
              <Tile
                label="Peak vs open"
                value={pct(overall.medianHodFromOpen)}
                sub={`median · p75 ${pct(overall.p75HodFromOpen)}`}
              />
              <Tile
                label="Peak vs prior close"
                value={pct(overall.medianHodFromClose)}
                sub={`median · p75 ${pct(overall.p75HodFromClose)}`}
              />
              <Tile label="Median gap at open" value={pct(overall.medianGap)} />
              <Tile label="Dip before HOD" value={pct(overall.medianDrawdown)} sub="median low vs open, before the high" />
              <Tile
                label="Closed above open"
                value={share(overall.closedAboveOpenShare)}
                sub={`median close vs open ${pct(overall.medianCloseVsOpen)}`}
              />
              <Tile label="Fade from HOD" value={pct(overall.medianFade)} sub="median close vs regular-session high" />
            </div>
            <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
              <div className="space-y-2">
                <p className="text-xs text-neutral-500">
                  Minutes from 09:30 ET to the 1-min bar holding the regular-session high. &ldquo;HOD in pre-market&rdquo;
                  means the pre-market high was never exceeded after the open.
                </p>
                <TimeToHodChart data={dist} />
              </div>
              <table className="text-sm border-collapse self-start">
                <thead>
                  <tr className={THEAD_ROW}>
                    <th className={TH}>Time to HOD</th>
                    <th className={TH}>n</th>
                    <th className={TH}>Share</th>
                    <th className={TH}>Cumulative</th>
                  </tr>
                </thead>
                <tbody>
                  {dist.map((d, i) => (
                    <tr key={d.label} className="border-b border-neutral-900 tabular-nums text-neutral-300">
                      <td className="py-1.5 pr-4">{d.label}</td>
                      <td className="py-1.5 pr-4">{d.count}</td>
                      <td className="py-1.5 pr-4">{share(d.pct)}</td>
                      <td className="py-1.5 pr-4 text-neutral-500">
                        {share(dist.slice(0, i + 1).reduce((s, x) => s + x.pct, 0))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          {/* ---------- opening action ---------- */}
          <Section
            title="Opening action: what the first 5–45 minutes say about the rest of the day"
            sample={sampleLabel}
            intro={
              <>
                <p>
                  Each row enters at the price at the mark (last 1-min close before 09:35 / 09:45 / 10:00 / 10:15) and
                  measures the rest of the session from that entry. Volume rate = shares per minute in the window ÷ shares
                  per minute in the pre-market. VWAP is the regular-session VWAP from 09:30. Lift is vs all gappers with an
                  entry at the same mark (first row).
                </p>
              </>
            }
          >
            <Tabs labels={OPENING_MARKS.map((m) => `Entry ${markLabel(m)}`)}>
              {OPENING_MARKS.map((m) => (
                <OpeningBucketTable key={m} rows={openingBuckets(rows, m)} />
              ))}
            </Tabs>
          </Section>

          <Section
            title="Does waiting for confirmation beat buying at 09:30?"
            sample={`${sampleLabel} · trained on ${confirmation.trainRows}, tested on ${confirmation.testRows}`}
            intro={
              <>
                <p>
                  Walk-forward split: the first {confirmation.trainDays} trading days ({confirmation.trainRows} gapper-days)
                  are training, the last {confirmation.testDays} days from {confirmation.splitDate ?? "–"} (
                  {confirmation.testRows} gapper-days) are the test. For each exit rule and each mark, the confirmation
                  filter with the best average training return (≥ {confirmation.minTrainTrades} training trades, from a
                  grid of: above the open / up &gt; 5% / up &gt; 10%, above VWAP, broke the PM high, still making highs, volume
                  rate ≥ 3×) is picked on training days only. All columns except the last are test-period results.
                </p>
                <p>
                  Compare the blue rows with the grey 09:30 row and with &ldquo;no filter&rdquo; at the same mark: the
                  first tells you whether the whole idea helps, the second whether the filter or just the waiting does
                  the work. A drop from the training average to the test average is the selection bias showing.
                </p>
              </>
            }
          >
            <Tabs labels={confirmation.byExit.map((e) => e.label)}>
              {confirmation.byExit.map((e) => (
                <ComparisonTable key={e.exit} rows={e.rows} />
              ))}
            </Tabs>
          </Section>

        </>
      )}

      <ShapeOfDaySection sector={sector} />
      <PremarketDoubleSection sector={sector} />

      {/* ---------- forecast ---------- */}
      <Section
        title="Forecast: how might a gapper trade through the day?"
        sample={`all gapper-days (news and no-news, every sector) · ${sessions} · n = ${all.length}`}
        intro={
          <>
            <p>
              Enter a ticker that is gapping today. The forecast takes the {DEFAULT_K} most similar historical gapper-days
              (standardized pre-market gain, PM high, PM volume, PM volume vs average, price, PM close location; plus
              sector, catalyst tag and news/no-news as mismatch penalties) and blends them with the whole sample (neighbour
              weight {DEFAULT_K}/({DEFAULT_K}+{SHRINK_K}) = {share(DEFAULT_K / (DEFAULT_K + SHRINK_K))}). After 09:35 it
              also matches on the live opening read. History: all {all.length} gapper-days, regardless of the filters
              above.
            </p>
            <p>It describes what similar past gappers did. The backtest below shows how much that has been worth.</p>
          </>
        }
      >
        <form action="/premarket-study" method="get" className="flex flex-wrap items-center gap-2">
          {scope !== "news" && <input type="hidden" name="scope" value={scope} />}
          {sector && <input type="hidden" name="sector" value={sector} />}
          <input
            name="fc"
            defaultValue={fc ?? ""}
            placeholder="Ticker, e.g. ABCD"
            className="w-40 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-sm text-neutral-100 uppercase focus:outline-none focus:border-neutral-500"
          />
          <button
            type="submit"
            className="rounded border border-neutral-700 bg-neutral-900 px-3 py-1 text-sm text-neutral-200 hover:border-neutral-500"
          >
            Forecast
          </button>
          {fc && (
            <Link href={href({ fc: null })} className="text-xs text-neutral-500 hover:text-neutral-300">
              clear
            </Link>
          )}
        </form>
        {liveError && <p className="text-sm text-red-400">{liveError}</p>}
        {live && forecast && (
          <div className="space-y-4">
            <div className="text-sm text-neutral-300">
              <Link href={`/ticker/${encodeURIComponent(live.symbol)}`} className="text-white hover:underline font-semibold">
                {live.symbol}
              </Link>{" "}
              <span className="text-neutral-500">{live.name}</span> · PM last {pct(live.features.pmLastPct)} · PM high{" "}
              {pct(live.features.pmHighPct)} · PM vol {live.features.pmVolume.toLocaleString("en-US")}
              {live.features.avgDailyVolume
                ? ` (${(live.features.pmVolume / live.features.avgDailyVolume).toFixed(2)}× avg)`
                : ""}{" "}
              · prior close ${live.features.prevClose.toFixed(live.features.prevClose < 1 ? 4 : 2)} ·{" "}
              {live.features.sector ?? "–"}
              {live.features.tags.length > 0 && <span className="text-sky-400/80"> · {live.features.tags.join(", ")}</span>}
              {live.headline && (
                <div className="text-xs text-neutral-500 mt-1">
                  News:{" "}
                  <a href={live.headlineUrl ?? "#"} target="_blank" rel="noreferrer" className="hover:underline">
                    {live.headline}
                  </a>
                </div>
              )}
              {!live.features.hasNews && <div className="text-xs text-neutral-500 mt-1">No matched overnight headline.</div>}
            </div>
            <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
              <div>
                <div className="text-xs text-neutral-500 mb-1">
                  % from the 09:30 open: median line, p25–p75 (dark) and p10–p90 (light) bands
                  {forecast.usedOpening ? `, after the ${markLabel(forecast.usedOpening)} opening read` : ""}.
                </div>
                <FanChart data={fanMarks} />
              </div>
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {forecast.pHodAtLeast.map((h) => (
                    <Tile key={h.threshold} label={`P(HOD ≥ +${h.threshold * 100}% from open)`} value={share(h.p)} />
                  ))}
                  <Tile label="P(close > open)" value={share(forecast.pCloseAboveOpen)} />
                  <Tile label="P(HOD in first 15 min)" value={share(forecast.pHodFirst15)} />
                </div>
                <div className="text-xs text-neutral-400 tabular-nums">
                  HOD vs open p25/p50/p75: {pct(forecast.hodFromOpen.p25)} / {pct(forecast.hodFromOpen.p50)} /{" "}
                  {pct(forecast.hodFromOpen.p75)} · low vs open p25/p50/p75: {pct(forecast.lowFromOpen.p25)} /{" "}
                  {pct(forecast.lowFromOpen.p50)} / {pct(forecast.lowFromOpen.p75)}
                </div>
                {forecast.rest && (
                  <div className="rounded border border-sky-500/30 bg-sky-500/5 p-2 text-xs text-neutral-300 tabular-nums">
                    Entry at {markLabel(forecast.rest.mark)}: P(high after ≥ +20%) {share(forecast.rest.pRestHigh20)} ·
                    P(≥ +50%) {share(forecast.rest.pRestHigh50)}
                    {" · P(close > entry) "}
                    {share(forecast.rest.pCloseAboveEntry)}
                    {" · "}
                    close vs entry p25/p50/p75 {pct(forecast.rest.restClose.p25)} / {pct(forecast.rest.restClose.p50)} /{" "}
                    {pct(forecast.rest.restClose.p75)}
                  </div>
                )}
                <div className="text-xs text-neutral-500">
                  Time of HOD:{" "}
                  {forecast.timeOfHod.map((t) => `${t.label} ${share(t.share)}`).join(" · ")}
                </div>
                <div className="text-xs text-neutral-500">
                  Closest matches:{" "}
                  {forecast.neighbors.map((n, i) => (
                    <span key={`${n.date}-${n.symbol}`}>
                      {i > 0 && ", "}
                      <Link href={`/ticker/${encodeURIComponent(n.symbol)}`} className="text-white hover:underline font-semibold">
                        {n.symbol}
                      </Link>{" "}
                      {n.date}
                    </span>
                  ))}
                </div>
                <ul className="text-[11px] text-neutral-600 list-disc pl-4">
                  {live.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        <div className="space-y-3 border-t border-neutral-800 pt-4">
          <h3 className="text-sm font-semibold text-neutral-200">Walk-forward backtest of the forecast</h3>
          {!bt ? (
            <p className="text-xs text-neutral-500">Computed when a full build finishes.</p>
          ) : (
            <>
              <p className="text-xs text-neutral-500 max-w-4xl">
                Expanding window over all gapper-days: for each test day from {bt.firstTestDay} to {bt.lastTestDay} (
                {bt.testDays} days, {bt.nTest} gapper-days), the model is fitted only on earlier days ({bt.trainDaysMin}+
                training days) and forecasts that day. AUC 0.5 = no better than a coin at ranking; Brier below the
                base-rate Brier = better than always quoting the historical average.
              </p>
              <ScoreTable scores={bt.preOpen} title="Pre-open forecast (features known at 09:29)" />
              <div className="grid gap-3 sm:grid-cols-3 text-sm">
                <Tile
                  label="Close inside p25–p75"
                  value={share(bt.coverage50)}
                  sub={`target 50% · whole-sample bands ${share(bt.coverage50Base)}`}
                />
                <Tile
                  label="Close inside p10–p90"
                  value={share(bt.coverage80)}
                  sub={`target 80% · whole-sample bands ${share(bt.coverage80Base)}`}
                />
                <Tile
                  label="Median abs. error, HOD vs open"
                  value={pct(bt.maeHod, 1, false)}
                  sub={`naive overall median: ${pct(bt.maeHodBase, 1, false)}`}
                />
              </div>
              <div>
                <div className="text-xs font-semibold text-neutral-300 mb-1">Calibration (pre-open)</div>
                <Tabs labels={bt.preOpen.map((s) => s.target)}>
                  {bt.preOpen.map((s) => (
                    <CalibrationTable key={s.target} score={s} />
                  ))}
                </Tabs>
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-neutral-300">
                  Does adding the opening read help? Rest-of-day targets from an entry at each mark
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className={THEAD_ROW}>
                        <th className={TH}>Entry</th>
                        <th className={TH}>Target</th>
                        <th className={TH}>n</th>
                        <th className={TH}>Observed</th>
                        <th className={TH}>AUC pre-open only</th>
                        <th className={TH}>AUC + opening</th>
                        <th className={TH}>Brier pre-open / + opening / base</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bt.stages.flatMap((st) =>
                        st.preOnly.map((a, i) => {
                          const b = st.withOpening[i];
                          return (
                            <tr key={`${st.mark}-${a.target}`} className="border-b border-neutral-900 tabular-nums text-neutral-300">
                              <td className="py-1.5 pr-4">{st.label}</td>
                              <td className="py-1.5 pr-4">{a.target}</td>
                              <td className="py-1.5 pr-4">{a.n}</td>
                              <td className="py-1.5 pr-4">{share(a.baseRate)}</td>
                              <td className="py-1.5 pr-4">{num(a.auc)}</td>
                              <td
                                className={`py-1.5 pr-4 font-semibold ${
                                  a.auc !== null && b.auc !== null ? (b.auc > a.auc + 0.01 ? "text-emerald-400" : b.auc < a.auc - 0.01 ? "text-red-400" : "") : ""
                                }`}
                              >
                                {num(b.auc)}
                              </td>
                              <td className="py-1.5 pr-4 text-neutral-400">
                                {num(a.brier, 3)} / {num(b.brier, 3)} / {num(a.brierBase, 3)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </Section>

      {rows.length > 0 && (
        <>
          {/* ---------- breakdowns ---------- */}
          <Section title="Breakdowns" sample={sampleLabel}>
            <StatsTable
              title="By gap size at the open"
              note="Bucketed by the 09:30 open vs the prior close. A gapper can qualify on its pre-market high and still open under +10%; those form the first row."
              groups={GAP_BUCKETS.map((b) => ({ label: b.label, stats: groupStats(rows.filter(b.test)) }))}
            />
            <StatsTable
              title="By catalyst tag"
              note="Keyword tags from the ticker's matched overnight headlines (a gapper with several tags counts in each). Keyword matching is rough; 'Untagged' is often a headline the list doesn't cover."
              groups={byTag(rows).map((g) => ({ label: g.tag, stats: groupStats(g.rows) }))}
            />
            <StatsTable
              title="By sector"
              note="TradingView sector of the current listing. Health Technology and Health Services are highlighted and combined in the first row."
              groups={sectorTable}
              highlight={(label) => label.startsWith(HEALTH_FILTER) || HEALTH_SECTORS.includes(label)}
            />
            <StatsTable
              title="By price, size and market backdrop"
              note={`Market cap is today's value from TradingView, not as of the gap day. ${marketDays.length} of ${study.days.length} days had SPY open ±1% or more vs its prior close (${marketDays
                .slice(0, 6)
                .map((d) => `${d.date} ${pct(d.spyGapPct)}`)
                .join(", ")}${marketDays.length > 6 ? ", …" : ""}); on those days many large caps gap with the index rather than on their own news.`}
              groups={SEGMENTS.map((s) => ({ label: s.label, stats: groupStats(rows.filter(s.test)) }))}
            />
          </Section>

          <Section
            title={`Every gapper-day (${rows.length})`}
            sample={sampleLabel}
            intro={
              <p>
                Most recent first; click a column to sort. Headline = the first overnight headline that names the company.
                HOD = regular-session high. Times are ET.
              </p>
            }
          >
            <GapperTable rows={rows.map(toTableRow)} />
          </Section>
        </>
      )}

      {/* ---------- method ---------- */}
      <section className="space-y-2 text-xs text-neutral-500 max-w-4xl border-t border-neutral-800 pt-4">
        <h2 className="text-sm font-semibold text-neutral-300">Method</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            Trading days from the Alpaca/NYSE calendar (half days use their 13:00 close). Universe: every current US
            common stock on TradingView (NASDAQ/NYSE/AMEX), so names delisted since are missing (survivorship bias).
          </li>
          <li>
            Gapper = prior close ≥ ${STUDY_PARAMS.minPrice.toFixed(2)} (SIP daily bar, split-adjusted) and pre-market
            (04:00–09:29 ET) high or last pre-market print ≥ {pct(STUDY_PARAMS.minGapPct, 0)} above it, with ≥{" "}
            {STUDY_PARAMS.minPmVolume.toLocaleString("en-US")} shares traded pre-market, from SIP 1-min bars.
          </li>
          <li>
            News: all market-wide Alpaca headlines from the prior close to 09:30 ET; items tagging more than{" "}
            {STUDY_PARAMS.maxSymbolsPerNewsItem} tickers are dropped as roundups, and a headline only counts if it names the
            company or ticker (Alpaca reuses symbols across foreign exchanges). Catalyst tags: the shared keyword tagger plus
            study-local patterns for results and reverse splits.
          </li>
          <li>
            Open = first regular-session 1-min bar&apos;s open. HOD = highest 1-min high from 09:30 to the close; minutes to
            HOD = start of that bar minus 09:30. Low vs open = lowest 1-min low of the session. Close = last regular-session
            1-min close. SIP bars include odd prints, so single-bar spikes can inflate highs and lows.
          </li>
          <li>
            Float and market cap are today&apos;s TradingView values, not as of each gap day. Average volume = mean SIP daily
            volume of the 20 sessions before the gap day.
          </li>
          <li>
            Groups with n &lt; {MIN_N} are greyed out and flagged. Past days are cached under data/cache, so
            &ldquo;Rebuild / update&rdquo; only fetches trading days not yet built. {study.requests} Alpaca requests in the
            last build.
          </li>
        </ul>
      </section>
    </div>
  );
}
