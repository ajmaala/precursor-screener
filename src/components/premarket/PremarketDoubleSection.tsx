import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import {
  HEALTH_FILTER_VALUES,
  readDoublesStudy,
  type DoublesStudy,
  type ExampleRow,
  type HeldOrFaded,
  type OosRow,
  type OutcomeStats,
  type OutOfSample,
  type ScopeResult,
  type TradeStats,
  type VerdictItem,
  type WinnerGroup,
} from "@/lib/study/premarket-doubles";
import { RunnerShareChart, type RunnerBucket } from "@/components/premarket/doubles/RunnerShareChart";
import { formatShareVolume } from "@/lib/format";

/**
 * "Pre-market doubles" section of /premarket-study: do the big winners double pre-market, and
 * is a pre-market double a buy at 9:30 or already spent? Everything shown is read from
 * data/premarket-doubles.json (built by `node scripts/premarket-doubles.mjs`); the minute
 * files are never touched at request time.
 * `sector` is the page's sector filter: "Health (all)", "Health Technology" or "Health Services"
 * switch to the health-only results; anything else shows the whole market.
 */

// ---------- formatting ----------

function signed(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const text = (v * 100).toFixed(digits);
  if (Number(text) === 0) return `${(0).toFixed(digits)}%`; // never "-0%"
  return `${v > 0 ? "+" : ""}${text}%`;
}

function shareText(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "–" : `${Math.round(v * 100)}%`;
}

const count = (n: number) => n.toLocaleString("en-US");

function minutes(v: number | null): string {
  return v === null ? "–" : `${Math.round(v)} min`;
}

function clock(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function retClass(v: number | null | undefined): string {
  if (v === null || v === undefined || v === 0) return "text-neutral-400";
  return v > 0 ? "text-emerald-400" : "text-red-400";
}

function builtLabel(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const TH = "py-2 pr-4 whitespace-nowrap";
/** Header cell that may wrap, for the wide tables, so they fit a laptop screen without scrolling. */
const THW = "py-2 pr-4 align-bottom";
const TD = "py-1.5 pr-4 whitespace-nowrap";
const THEAD_ROW = "text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide";

function SmallN({ limit }: { limit: number }) {
  return (
    <span className="ml-2 text-[10px] uppercase text-amber-500/80" title={`Fewer than ${limit} rows: too small to rely on`}>
      {`n < ${limit}`}
    </span>
  );
}

function SubSection({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-neutral-200">{title}</h3>
      {intro && <div className="text-xs text-neutral-500 max-w-4xl space-y-1">{intro}</div>}
      {children}
    </section>
  );
}

// ---------- verdict ----------

const TONE: Record<VerdictItem["tone"], string> = {
  no: "border-red-500/40 bg-red-500/5",
  mixed: "border-amber-500/40 bg-amber-500/5",
  yes: "border-emerald-500/40 bg-emerald-500/5",
};

function VerdictCard({ item }: { item: VerdictItem }) {
  return (
    <div className={`rounded border px-4 py-3 space-y-2 ${TONE[item.tone]}`}>
      <div className="text-[11px] uppercase tracking-wide text-neutral-400">{item.question}</div>
      <div className="text-base font-semibold text-neutral-100">{item.answer}</div>
      <ul className="list-disc pl-5 space-y-1.5 text-sm text-neutral-300">
        {item.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  );
}

// ---------- looking back ----------

// One-hue ordinal ramp (darkest = least pre-market move), checked against the #0a0a0a surface.
const RAMP = ["#1757ac", "#257de0", "#6aabf1", "#b6d5f8"];
const SPLIT_LABELS = ["Under +10%", "+10% to +50%", "+50% to +100%", "+100% or more"];

function pmSplit(g: WinnerGroup): number[] {
  const under = g.sharePmUnder10 ?? 0;
  const s50 = g.sharePmHigh50 ?? 0;
  const s100 = g.sharePmHigh100 ?? 0;
  return [under, Math.max(0, 1 - under - s50), Math.max(0, s50 - s100), s100];
}

/** Thin segmented bar: where the group's pre-market highs were. The figures sit in the columns beside it. */
function PmSplitBar({ parts }: { parts: number[] }) {
  const label = parts.map((v, i) => `${SPLIT_LABELS[i]}: ${shareText(v)}`).join(", ");
  return (
    <div className="flex h-2 w-40 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={label} title={label}>
      {parts.map((v, i) =>
        v > 0 ? <span key={SPLIT_LABELS[i]} className="h-full" style={{ flexGrow: v, flexBasis: 0, minWidth: 2, background: RAMP[i] }} /> : null
      )}
    </div>
  );
}

function GroupCell({ g, smallN }: { g: WinnerGroup; smallN: number }) {
  return (
    <td className="py-1.5 pr-4 align-top">
      <div className="whitespace-nowrap text-neutral-200">
        {g.label}
        {g.small && <SmallN limit={smallN} />}
      </div>
      <div className="text-[11px] text-neutral-500 w-80">{g.definition}</div>
    </td>
  );
}

function LookingBackShares({ groups, smallN }: { groups: WinnerGroup[]; smallN: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 uppercase text-[11px] tracking-wide">
            <th className="pt-2 pr-4" colSpan={3} />
            <th className="pt-2 pr-4 border-b border-neutral-800" colSpan={5}>
              Pre-market high vs the prior close: share of the group
            </th>
            <th className="pt-2 pr-4" />
            <th className="pt-2 pr-4 border-b border-neutral-800" colSpan={2}>
              Last pre-market price
            </th>
          </tr>
          <tr className={THEAD_ROW}>
            <th className={THW}>Winner group</th>
            <th className={THW}>n</th>
            <th className={THW} title="Share of the group that opened +10% or more above the prior close">
              Opened ≥ +10%
            </th>
            <th className={THW}>Split</th>
            {SPLIT_LABELS.map((label, i) => (
              <th key={label} className={THW} title={i === 0 ? "Pre-market high under +10%, including stocks with no pre-market trades" : undefined}>
                <span className="inline-block h-2 w-2 rounded-sm mr-1.5" style={{ background: RAMP[i] }} />
                {label}
                {i === 3 ? " (doubled)" : ""}
              </th>
            ))}
            <th className={THW} title="No trades at all between 04:00 and 09:30 ET (counted inside 'Under +10%')">
              No PM trades
            </th>
            <th className={THW} title="Last pre-market price at least +50% above the prior close">
              Still ≥ +50%
            </th>
            <th className={THW} title="Last pre-market price at least +100% above the prior close">
              Still ≥ +100%
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const parts = pmSplit(g);
            return (
              <tr key={g.id} className={`border-b border-neutral-900 tabular-nums ${g.small ? "text-neutral-600" : "text-neutral-300"}`}>
                <GroupCell g={g} smallN={smallN} />
                <td className={`${TD} align-top`}>{count(g.n)}</td>
                <td className={`${TD} align-top`}>{shareText(g.shareGap10)}</td>
                <td className={`${TD} align-top`}>
                  <div className="pt-1.5">
                    <PmSplitBar parts={parts} />
                  </div>
                </td>
                <td className={`${TD} align-top`}>{shareText(parts[0])}</td>
                <td className={`${TD} align-top`}>{shareText(parts[1])}</td>
                <td className={`${TD} align-top`}>{shareText(parts[2])}</td>
                <td className={`${TD} align-top font-semibold text-neutral-100`}>{shareText(parts[3])}</td>
                <td className={`${TD} align-top`}>{shareText(g.shareNoPmTrades)}</td>
                <td className={`${TD} align-top`}>{shareText(g.sharePmLast50)}</td>
                <td className={`${TD} align-top`}>{shareText(g.sharePmLast100)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LookingBackDistribution({ groups }: { groups: WinnerGroup[] }) {
  const cells = (d: WinnerGroup["pmHigh"]) =>
    [d.p10, d.p25, d.p50, d.p75, d.p90].map((v, i) => (
      <td key={i} className={`${TD} ${i === 2 ? "font-semibold text-neutral-100" : ""}`}>
        {signed(v, 0)}
      </td>
    ));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 uppercase text-[11px] tracking-wide">
            <th className="pt-2 pr-4" colSpan={2} />
            <th className="pt-2 pr-4 border-b border-neutral-800" colSpan={5}>
              Pre-market high vs the prior close
            </th>
            <th className="pt-2 pr-4 border-b border-neutral-800" colSpan={5}>
              Last pre-market price vs the prior close
            </th>
          </tr>
          <tr className={THEAD_ROW}>
            <th className={TH}>Winner group</th>
            <th className={TH} title="Rows that traded pre-market; the percentiles are over these">
              n with PM trades
            </th>
            {["10th", "25th", "Median", "75th", "90th", "10th", "25th", "Median", "75th", "90th"].map((h, i) => (
              <th key={i} className={TH}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.id} className={`border-b border-neutral-900 tabular-nums ${g.small ? "text-neutral-600" : "text-neutral-300"}`}>
              <td className={TD}>{g.label}</td>
              <td className={TD}>{count(g.pmHigh.n)}</td>
              {cells(g.pmHigh)}
              {cells(g.pmLast)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- outcome tables (forward, held or faded, news) ----------

type OutcomeRow = { heading: string } | { stats: OutcomeStats; strong?: boolean };

const OUTCOME_COLUMNS = 12;

function OutcomeTable({ first, rows, smallN }: { first: string; rows: OutcomeRow[]; smallN: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={THW}>{first}</th>
            <th className={THW}>n</th>
            <th className={THW} title="Share whose regular-session high was at least +20% above the 9:30 open">
              High ≥ +20% from open
            </th>
            <th className={THW} title="Share whose regular-session high was at least +50% above the 9:30 open">
              High ≥ +50% from open
            </th>
            <th className={THW} title="Share whose last regular-session price was above the 9:30 open">
              Closed above open
            </th>
            <th className={THW} title="Median move from the 9:30 open to the close">
              Median open → close
            </th>
            <th className={THW} title="Mean move from the 9:30 open to the close. A few extreme days move the mean a lot, so read it next to the median.">
              Mean open → close
            </th>
            <th className={THW} title="Median of each stock's lowest regular-session price vs the 9:30 open">
              Median worst drawdown
            </th>
            <th className={THW} title="25th percentile of the worst drawdown: a quarter of the stocks fell at least this far below the open">
              25th pct. worst drawdown
            </th>
            <th className={THW} title="Share that never traded above the pre-market high between 9:30 and the close">
              PM high never beaten
            </th>
            <th className={THW} title="Median minutes from 9:30 to the 1-minute bar that set the regular-session high">
              Median min to HOD
            </th>
            <th className={THW} title="Mean result of taking +50% whenever the stock traded there and selling at the close otherwise. No costs or slippage.">
              Mean, +50% or close
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if ("heading" in row) {
              return (
                <tr key={`h-${row.heading}`}>
                  <td colSpan={OUTCOME_COLUMNS} className="pt-4 pb-1 text-[11px] uppercase tracking-wide text-neutral-500">
                    {row.heading}
                  </td>
                </tr>
              );
            }
            const s = row.stats;
            const tone = s.small ? "text-neutral-600" : "text-neutral-300";
            const ret = (v: number | null) => (s.small ? "" : retClass(v));
            return (
              <tr key={s.key} className={`border-b border-neutral-900 tabular-nums ${tone} ${row.strong ? "bg-sky-500/10" : ""}`}>
                <td className={`${TD} ${row.strong && !s.small ? "font-semibold text-neutral-100" : ""}`}>
                  {s.label}
                  {s.small && <SmallN limit={smallN} />}
                </td>
                <td className={TD}>{count(s.n)}</td>
                <td className={TD}>{shareText(s.shareHod20)}</td>
                <td className={TD}>{shareText(s.shareHod50)}</td>
                <td className={TD}>{shareText(s.shareClosedAboveOpen)}</td>
                <td className={`${TD} ${ret(s.medianOpenToClose)}`}>{signed(s.medianOpenToClose)}</td>
                <td className={`${TD} ${ret(s.meanOpenToClose)}`}>{signed(s.meanOpenToClose)}</td>
                <td className={TD}>{signed(s.medianDrawdown)}</td>
                <td className={TD}>{signed(s.p25Drawdown)}</td>
                <td className={TD}>{shareText(s.sharePmHighNeverBeaten)}</td>
                <td className={TD}>{minutes(s.medianMinutesToHod)}</td>
                <td className={`${TD} ${ret(s.meanSellAt50OrClose)}`}>{signed(s.meanSellAt50OrClose)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function heldRows(h: HeldOrFaded): OutcomeRow[] {
  return [
    { stats: h.all },
    { heading: "Where the last pre-market price sat in the pre-market range (pmCloseLocation)" },
    ...h.byLocation.map((stats) => ({ stats })),
    { heading: "Cross-check: the last pre-market price against the pre-market high, in price" },
    ...h.byPrice.map((stats) => ({ stats })),
    { heading: "When the pre-market high was made" },
    ...h.byTiming.map((stats) => ({ stats })),
  ];
}

// ---------- out of sample ----------

const KIND_LABEL: Record<OosRow["kind"], string> = {
  baseline: "baseline",
  hypothesis: "stated in advance",
  "picked-mean": "picked on earlier sessions",
  "picked-hod50": "picked on earlier sessions",
};

function TradeCells({ t, dim }: { t: TradeStats; dim: boolean }) {
  const ret = (v: number | null) => (t.small || dim ? "" : retClass(v));
  return (
    <>
      <td className={TD}>
        {count(t.n)}
        {t.small && <span className="ml-1 text-amber-500/80">*</span>}
      </td>
      <td className={TD}>{shareText(t.winRate)}</td>
      <td className={`${TD} ${ret(t.meanOpenToClose)}`}>{signed(t.meanOpenToClose)}</td>
      <td className={TD}>{t.meanCi90 ? `${signed(t.meanCi90[0])} to ${signed(t.meanCi90[1])}` : "–"}</td>
      <td className={`${TD} ${ret(t.medianOpenToClose)}`}>{signed(t.medianOpenToClose)}</td>
      <td className={TD}>{signed(t.p5OpenToClose)}</td>
      <td className={TD}>{shareText(t.shareHod20)}</td>
      <td className={TD}>{shareText(t.shareHod50)}</td>
      <td className={`${TD} ${ret(t.meanSellAt50OrClose)}`}>{signed(t.meanSellAt50OrClose)}</td>
    </>
  );
}

function OosTable({ oos, smallN }: { oos: OutOfSample; smallN: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={THW}>Rule (applied to gappers with pre-market volume)</th>
            <th className={THW}>Sessions</th>
            <th className={THW}>n</th>
            <th className={THW} title="Share that closed above the 9:30 open">
              Closed above open
            </th>
            <th className={THW}>Mean open → close</th>
            <th className={THW} title="90% bootstrap interval for the mean open-to-close, resampling whole trading days">
              90% interval for the mean
            </th>
            <th className={THW}>Median open → close</th>
            <th className={THW} title="5th percentile of open-to-close: one trade in twenty did worse than this">
              5th pct. open → close
            </th>
            <th className={THW} title="Share whose regular-session high was at least +20% above the 9:30 open">
              High ≥ +20% from open
            </th>
            <th className={THW} title="Share whose regular-session high was at least +50% above the 9:30 open">
              High ≥ +50% from open
            </th>
            <th className={THW} title="Mean result of taking +50% whenever the stock traded there and selling at the close otherwise. No costs or slippage.">
              Mean, +50% or close
            </th>
          </tr>
        </thead>
        <tbody>
          {oos.rows.map((r) => (
            <Fragment key={r.id}>
              <tr className="tabular-nums text-neutral-500">
                <td rowSpan={2} className="py-1.5 pr-4 align-top border-b border-neutral-900">
                  <div className="text-neutral-200 max-w-md">
                    {r.label}
                    <span
                      className={`ml-2 text-[10px] uppercase whitespace-nowrap ${
                        r.kind === "picked-mean" || r.kind === "picked-hod50" ? "text-sky-300/80" : "text-neutral-500"
                      }`}
                    >
                      {KIND_LABEL[r.kind]}
                    </span>
                  </div>
                  {r.note && <div className="text-[11px] text-neutral-500 max-w-md">{r.note}</div>}
                </td>
                <td className={TD}>Earlier</td>
                <TradeCells t={r.train} dim />
              </tr>
              <tr className={`border-b border-neutral-900 tabular-nums ${r.test.small ? "text-neutral-600" : "text-neutral-200"}`}>
                <td className={TD}>Later</td>
                <TradeCells t={r.test} dim={false} />
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[11px] text-neutral-500">
        <span className="text-amber-500/80">*</span> fewer than {smallN} rows: too small to rely on. The “Later” rows are the
        out-of-sample result; the “Earlier” rows are the sessions the picked rules were chosen on.
      </p>
    </div>
  );
}

// ---------- examples ----------

const HOLD_LABEL: Record<ExampleRow["hold"], string> = { held: "Held", between: "In between", faded: "Faded" };

const NEWS_LABEL: Record<Exclude<ExampleRow["news"], "found">, string> = {
  none: "None found",
  "before-feed": "Before the feed begins",
  "not-looked-up": "Not looked up",
};

function ExamplesTable({ rows }: { rows: ExampleRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={THEAD_ROW}>
            <th className={TH}>Date</th>
            <th className={TH}>Ticker</th>
            <th className={TH} title="Pre-market high vs the prior close">
              PM high
            </th>
            <th className={TH} title="Time of the pre-market high, Eastern">
              At (ET)
            </th>
            <th className={TH} title="Last pre-market price vs the prior close">
              Last PM price
            </th>
            <th className={TH}>PM volume</th>
            <th className={TH} title="Held = last pre-market price in the top 10% of the pre-market range; faded = gave back more than a third of it">
              Into 9:30
            </th>
            <th className={TH}>Headline in Alpaca’s feed before 9:30</th>
            <th className={TH} title="Regular-session high vs the 9:30 open">
              High vs open
            </th>
            <th className={TH} title="Regular-session low vs the 9:30 open">
              Low vs open
            </th>
            <th className={TH} title="Close vs the 9:30 open">
              Close vs open
            </th>
            <th className={TH} title="Minutes from 9:30 to the regular-session high">
              Min to HOD
            </th>
            <th className={TH} title="Did the regular session trade above the pre-market high?">
              Beat PM high
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.date}-${r.symbol}`} className="border-b border-neutral-900 tabular-nums text-neutral-300 hover:bg-neutral-900/60">
              <td className={`${TD} text-neutral-400`}>{r.date}</td>
              <td className={TD}>
                <Link href={`/ticker/${encodeURIComponent(r.symbol)}`} className="text-white hover:underline font-semibold" title={r.name}>
                  {r.symbol}
                </Link>
              </td>
              <td className={TD}>{signed(r.pmHighPct, 0)}</td>
              <td className={`${TD} text-neutral-400`}>{clock(r.pmHighMinute)}</td>
              <td className={TD}>{signed(r.pmLastPct, 0)}</td>
              <td className={TD}>{formatShareVolume(r.pmVolume)}</td>
              <td className={TD}>{HOLD_LABEL[r.hold]}</td>
              <td className="py-1.5 pr-4 max-w-xs truncate text-neutral-400" title={r.headline ?? undefined}>
                {r.news === "found" ? r.headline : NEWS_LABEL[r.news]}
              </td>
              <td className={TD}>{signed(r.hodFromOpenPct)}</td>
              <td className={TD}>{signed(r.lodFromOpenPct)}</td>
              <td className={`${TD} ${retClass(r.closeFromOpenPct)}`}>{signed(r.closeFromOpenPct)}</td>
              <td className={TD}>{r.minutesToHod}</td>
              <td className={TD}>{r.pmHighExceeded ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- section ----------

const toBucket = (s: OutcomeStats): RunnerBucket => ({ label: s.label, n: s.n, shareHod20: s.shareHod20, shareHod50: s.shareHod50 });

function Body({ study, s, sector }: { study: DoublesStudy; s: ScopeResult; sector: string | null }) {
  const p = study.params;
  const smallN = p.smallN;
  const notes = study.dataNotes;
  const news = s.news;
  const oos = s.outOfSample;
  const dblByHigh = s.forwardByPmHigh[s.forwardByPmHigh.length - 1];
  const dblByBody = s.forwardByBodyHigh[s.forwardByBodyHigh.length - 1];
  const hod50 = s.lookingBack.find((g) => g.id === "hod50");
  const chartBuckets = (list: OutcomeStats[]) => list.filter((b) => !b.key.endsWith("-under")).map(toBucket);
  const forwardRows = (list: OutcomeStats[]): OutcomeRow[] => [
    ...list.map((stats, i) => ({ stats, strong: i === list.length - 1 })),
    { stats: s.forwardAll },
  ];
  const sectorNote =
    s.scope === "health"
      ? `Showing health stocks only (Health Technology + Health Services combined) because the sector filter is set to ${sector}.`
      : sector
        ? `This section is cut for the whole market or for health stocks only. The sector filter is set to ${sector}, so it shows the whole market.`
        : null;

  return (
    <>
      <p className="text-xs text-neutral-500 max-w-4xl">
        Sample: {study.dateRange.sessions} sessions, {study.dateRange.first} to {study.dateRange.last}
        {study.dateRange.sessionsMissing > 0 ? ` (${study.dateRange.sessionsMissing} sessions not pulled yet)` : ""} ·{" "}
        {count(s.counts.rows)} stock-days across {count(s.counts.symbols)} tickers that opened +10% or more above the prior close (
        {count(s.counts.gap10)}) or ran +30% or more from the open ({count(s.counts.run30)}), each with at least 300,000 regular-session
        shares · forward sample: {count(s.counts.forward)} gappers with {count(p.minPmVolume)}+ pre-market shares · built{" "}
        {builtLabel(study.builtAt)} ET · data: Alpaca SIP 1-minute bars, 04:00 to 20:00 ET, and Alpaca news
      </p>
      {sectorNote && <p className="text-xs text-sky-300/80 max-w-4xl">{sectorNote}</p>}

      <div className="grid gap-3 xl:grid-cols-2">
        <VerdictCard item={s.verdict.back} />
        <VerdictCard item={s.verdict.forward} />
      </div>

      <div className="rounded border border-neutral-800 bg-neutral-900/40 px-4 py-3 space-y-2">
        <div className="text-[11px] uppercase tracking-wide text-neutral-400">What else the data says</div>
        <ul className="list-disc pl-5 space-y-1.5 text-sm text-neutral-300">
          {s.verdict.also.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {s.verdict.smallSamples.length > 0 && (
          <details className="text-xs text-neutral-400">
            <summary className="cursor-pointer text-amber-500/80">
              {s.verdict.smallSamples.length} buckets have fewer than {smallN} rows and are too small to rely on
            </summary>
            <ul className="list-disc pl-5 pt-1 space-y-0.5">
              {s.verdict.smallSamples.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div className="text-xs text-neutral-500 max-w-4xl space-y-1">
        <div className="text-[11px] uppercase tracking-wide text-neutral-400">Read these numbers with this in mind</div>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            Only stocks that are still listed today are in the dataset. Names that have been delisted since are missing, so the results are
            somewhat flattered.
          </li>
          <li>
            The forward sample holds stocks that still opened +10% or more. A stock that spiked pre-market and gave it back before 9:30 is not
            in it.
          </li>
          <li>
            No slippage, spread, halts or fees. The entry is the first regular-session print at 9:30, and “reached +50%” means one
            trade printed there: {count(notes.hod50OnlyByWick)} of the {count(notes.hod50)} +50% highs in the whole dataset were a brief print
            that no 1-minute bar opened or closed at.
          </li>
          <li>
            The dataset keeps stock-days with at least 300,000 regular-session shares, which is not known at 9:30. Requiring{" "}
            {count(p.minPmVolume)} pre-market shares covers most of that, not all.
          </li>
          <li>These are historical frequencies in one year of data, not predictions for any one stock.</li>
        </ul>
      </div>

      <SubSection
        title="Looking back from the winners: how far had they moved before 9:30?"
        intro={
          <p>
            Each row is a group picked by how the day turned out, so this table describes winners and cannot be traded. The pre-market high and
            the last pre-market price are measured against the prior close. The first four groups are the winner definitions tested; the last
            row repeats the first for the runners a 9:30 gap list would have shown.
          </p>
        }
      >
        <LookingBackShares groups={s.lookingBack} smallN={smallN} />
        <LookingBackDistribution groups={s.lookingBack} />
        {hod50 && (
          <p className="text-xs text-neutral-500 max-w-4xl">
            Bad-print check: 1-minute highs include isolated prints. {count(notes.pmDoublesOnlyByWick)} of the {count(notes.pmDoublesByHigh)}{" "}
            pre-market doubles in the whole dataset never had a 1-minute bar open or close at +100%. Measured on the highest 1-minute open or
            close instead, {shareText(hod50.shareBodyHigh100)} of the +50% runners had doubled pre-market (against{" "}
            {shareText(hod50.sharePmHigh100)} on the raw high), so the answer does not depend on those prints.
          </p>
        )}
      </SubSection>

      <SubSection
        title="Looking forward from the double: what happened after the 9:30 open?"
        intro={
          <p>
            Gappers only (opened +10% or more) with at least {count(p.minPmVolume)} pre-market shares, so every row was knowable at 9:30. Stocks
            that are in the dataset only because they ran are left out here, since including them would tilt the answer toward winners. Buckets
            include their lower edge. All moves are measured from the 9:30 open.
          </p>
        }
      >
        <RunnerShareChart byPmHigh={chartBuckets(s.forwardByPmHigh)} byPmLast={chartBuckets(s.forwardByPmLast)} baseline={toBucket(s.forwardAll)} />
        <OutcomeTable first="Pre-market high vs the prior close" rows={forwardRows(s.forwardByPmHigh)} smallN={smallN} />
        <OutcomeTable first="Last pre-market price vs the prior close" rows={forwardRows(s.forwardByPmLast)} smallN={smallN} />
        <p className="text-xs text-neutral-500 max-w-4xl">
          Bad-print check: bucketing on the highest 1-minute open or close instead of the raw pre-market high leaves {count(dblByBody.n)}{" "}
          doubles instead of {count(dblByHigh.n)}. Of those, {shareText(dblByBody.shareHod50)} reached +50% from the open (raw high:{" "}
          {shareText(dblByHigh.shareHod50)}), {shareText(dblByBody.shareClosedAboveOpen)} closed above it (
          {shareText(dblByHigh.shareClosedAboveOpen)}) and the median open-to-close was {signed(dblByBody.medianOpenToClose)} (
          {signed(dblByHigh.medianOpenToClose)}). Same picture.
        </p>
      </SubSection>

      <SubSection
        title="Held or faded before the open"
        intro={
          <p>
            Forward-sample gappers with a big pre-market move, split three ways. Held means the last pre-market price was in the top 10% of the
            pre-market range (pmCloseLocation of 0.9 or more); faded means it had given back more than a third of that range (under 0.67). The
            price cross-check asks the same thing as a plain distance from the pre-market high.
          </p>
        }
      >
        {s.heldOrFaded.map((h) => (
          <div key={h.minPmHigh} className="space-y-1">
            <div className="text-xs font-semibold text-neutral-300">
              {h.minPmHigh >= p.double ? "Pre-market doubles only" : `Pre-market high ${signed(h.minPmHigh, 0)} or more`} (n={count(h.all.n)})
            </div>
            <OutcomeTable first="Group" rows={heldRows(h)} smallN={smallN} />
          </div>
        ))}
      </SubSection>

      <SubSection
        title="News or no news"
        intro={
          <>
            <p>
              For each forward-sample stock-day with a pre-market high of {signed(news.minPmHigh, 0)} or more, Alpaca’s news feed was
              searched for the ticker from the prior session’s 16:00 ET close to 09:30 ET. “Headline found” means at least
              one item that names the company; any company headline counts, whether or not it explains the move.
            </p>
            <p>
              Alpaca’s feed is incomplete, so read “none found” as “not in Alpaca’s feed”, not as “no
              news”.{" "}
              {news.firstCoveredDate ? (
                <>
                  Its history begins on {news.feedStart?.slice(0, 10)}, so the {count(news.beforeFeed)} stock-days before{" "}
                  {news.firstCoveredDate} are left out and the split covers {news.firstCoveredDate} to {news.lastCoveredDate}. Inside that
                  window it had a headline for {count(news.found.n)} of {count(news.found.n + news.none.n)} stock-days. It posts in batches
                  (most items are stamped a few minutes after 09:00 or 21:00 ET), and {count(news.noneButHeadlineLaterThatDay)} of the
                  “none found” rows had a matching headline later the same day. {count(news.noneButUnrelatedItems)} more were
                  tagged only in items about a different company with the same ticker, or under a former company name.
                </>
              ) : (
                <>No news lookups were available for this build.</>
              )}
              {news.notLookedUp > 0 ? ` ${count(news.notLookedUp)} stock-days were not looked up in this build.` : ""}
            </p>
          </>
        }
      >
        <OutcomeTable
          first={`Pre-market high ${signed(news.minPmHigh, 0)} or more`}
          rows={[
            { stats: news.found },
            { stats: news.none },
            { heading: "Pre-market doubles only" },
            { stats: news.doublesFound },
            { stats: news.doublesNone },
          ]}
          smallN={smallN}
        />
      </SubSection>

      <SubSection
        title="Out-of-sample check"
        intro={
          <>
            <p>
              Sessions are split by date. The earliest {oos.trainSessions}
              {oos.trainRange ? ` (${oos.trainRange[0]} to ${oos.trainRange[1]})` : ""} are used to pick rules; the latest {oos.testSessions}
              {oos.testRange ? ` (${oos.testRange[0]} to ${oos.testRange[1]})` : ""} check them. Every row buys at the 9:30 open and sells at
              the close.
            </p>
            <p>
              The rows marked “stated in advance” are the claim and the usual additions (held near the high, heavy volume, a
              headline). The rows marked “picked” come from a search: {oos.rulesTried} combinations of pre-market high (any, +30%,
              +50%, +80%, +100%), held or faded, pre-market volume (any, 1M+, 10M+ shares) and timing of the pre-market high (any, before
              07:00, after 09:00 ET) were scored on the earlier sessions only, and the best with at least {p.ruleMinTrainN} rows there (
              {oos.rulesEligible} qualified) was kept, once for mean open-to-close and once for the share reaching +50% from the open.
            </p>
          </>
        }
      >
        <OosTable oos={oos} smallN={smallN} />
        <ul className="list-disc pl-5 space-y-1 text-sm text-neutral-300 max-w-4xl">
          {oos.summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </SubSection>

      <SubSection
        title={`Latest pre-market doubles (${s.recentDoubles.length} most recent in the forward sample)`}
        intro={<p>For a feel of what the rows above look like. Times are ET; the last five columns are measured from the 9:30 open.</p>}
      >
        <ExamplesTable rows={s.recentDoubles} />
      </SubSection>

      <details className="text-xs text-neutral-500 max-w-4xl">
        <summary className="cursor-pointer text-neutral-400">Definitions and data notes</summary>
        <ul className="list-disc pl-5 pt-2 space-y-1">
          <li>
            Pre-market is 04:00 to 09:30 ET. Pre-market high and last pre-market price are compared with the prior session’s
            regular-session close (split-adjusted). A pre-market double is a pre-market high at least +100% above that close.
          </li>
          <li>
            Open is the first regular-session 1-minute bar’s open. High of day, low and close are from the 1-minute bars between 09:30 and
            16:00 ET. Worst drawdown is the regular-session low against the open. Minutes to HOD is the start of the bar that set the high,
            minus 09:30.
          </li>
          <li>
            Gapper: opened +10% or more above the prior close on the daily bar. {count(notes.gap10UnderTenByMinuteOpen)} gappers in the whole
            dataset show a gap under +10% on the 1-minute open because the first print differed from the official open; they are kept.
          </li>
          <li>
            The dataset picks its +30% runners from the daily bar, while the winner groups in this section are measured on the 1-minute bars,
            so the two counts differ slightly.
          </li>
          <li>
            Held, in between and faded use pmCloseLocation: where the last pre-market price sits between the pre-market low (0) and the
            pre-market high (1). Timing uses the minute of the first bar that printed the pre-market high.
          </li>
          <li>
            Dropped before analysis: {count(study.dropped.thin)} stock-days with fewer than 30 regular-session minutes of trading and{" "}
            {count(study.dropped.suspect)} whose minute data disagreed with the daily bar.
          </li>
          {notes.halfDays.length > 0 && (
            <li>
              Half days ({notes.halfDays.join(", ")}) closed at 13:00 ET, but trades until 16:00 are still counted as regular session on those
              days.
            </li>
          )}
          <li>
            Market cap and float are not used anywhere in this section. Means are shown next to medians because a handful of stock-days moved
            several hundred percent.
          </li>
        </ul>
      </details>
    </>
  );
}

export async function PremarketDoubleSection({ sector }: { sector?: string | null }) {
  const study = await readDoublesStudy();
  const health = !!sector && HEALTH_FILTER_VALUES.includes(sector);
  return (
    <section className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-neutral-100">Pre-market doubles: do the winners double before the open?</h2>
        <p className="text-xs text-neutral-500 max-w-4xl">
          The claim tested: the big winners usually double in pre-market. Looking back asks how far the winners had moved before 9:30.
          Looking forward asks what a stock that had already doubled did after the 9:30 open, which is the only direction that can be
          traded. Everything here is a historical frequency in this sample, not a prediction.
        </p>
      </div>
      {study ? (
        <Body study={study} s={health ? study.health : study.market} sector={sector ?? null} />
      ) : (
        <p className="text-sm text-neutral-500">
          Not built yet. Run <code className="text-neutral-300">node scripts/premarket-doubles.mjs</code> to build data/premarket-doubles.json.
        </p>
      )}
    </section>
  );
}
