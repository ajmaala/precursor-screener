import Link from "next/link";
import {
  HEALTH_SECTORS,
  readShapeOfDay,
  type GroupId,
  type Quartiles,
  type RuleResult,
  type ShapeOfDayFile,
  type StructureStats,
  type TradeStats,
  type UniverseResult,
  type VerdictItem,
} from "@/lib/study/shape-of-day";
import { HodHistogram } from "@/components/premarket/shape/HodHistogram";
import { PathChart } from "@/components/premarket/shape/PathChart";
import { GROUP_ORDER, SERIES, WINNER_ORDER, count, minuteLabel, pct, signedPct } from "@/components/premarket/shape/series";

/**
 * "Typical shape of the day" section of /premarket-study: tests the claim that the biggest
 * runners push until about 09:50, dip, then peak around 11:50.
 *
 * Everything shown comes from data/shape-of-day.json, written by `node scripts/shape-of-day.mjs`
 * (analysis in src/lib/study/shape-of-day.ts). The section never reads the minute files.
 *
 * `sector` is the page's sector filter. "Health (all)", "Health Technology" and "Health Services"
 * show the health-only results; anything else shows the whole market.
 */

const HEALTH_FILTER = "Health (all)";
/** Times shown in the path table (minutes since midnight ET). */
const PATH_MARKS = [575, 590, 600, 630, 660, 690, 710, 750, 840, 955];

const TH = "py-2 pr-4 font-normal";
const TD = "py-1.5 pr-4";
const HEAD_ROW = "text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide";
const BODY_ROW = "border-b border-neutral-900 tabular-nums text-neutral-300 align-top";

const TONE_CLASS: Record<VerdictItem["tone"], string> = {
  good: "border-emerald-500/60 bg-emerald-500/10 text-emerald-300",
  mixed: "border-amber-500/60 bg-amber-500/10 text-amber-300",
  bad: "border-red-500/60 bg-red-500/10 text-red-300",
};

const time = (m: number | null) => (m === null ? "–" : minuteLabel(m));

/** "09:34 (09:30–09:55)": a median time with the middle half. */
function timeSpread(q: Quartiles): string {
  return q.median === null ? "–" : `${time(q.median)} (${time(q.p25)}–${time(q.p75)})`;
}

/** "+10.4% (+3.8% to +21.2%)": a median move with the middle half. */
function pctSpread(q: Quartiles, digits = 1): string {
  return q.median === null ? "–" : `${signedPct(q.median, digits)} (${signedPct(q.p25, digits)} to ${signedPct(q.p75, digits)})`;
}

function shareCount(x: { count: number; share: number | null }, digits = 0): string {
  return `${pct(x.share, digits)} (${count(x.count)})`;
}

function fmtBuilt(iso: string): string {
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

function GroupKey({ id, n }: { id: GroupId; n?: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="inline-block h-2 w-2 rounded-sm" style={{ background: SERIES[id].color }} />
      {SERIES[id].short}
      {n !== undefined && <span className="normal-case text-neutral-600">n={count(n)}</span>}
    </span>
  );
}

function SubHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold text-neutral-200">{title}</h3>
      {children && <div className="text-xs text-neutral-500 max-w-4xl space-y-1">{children}</div>}
    </div>
  );
}

// ---------- verdict ----------

function Verdict({ items }: { items: VerdictItem[] }) {
  return (
    <div className="space-y-3">
      {items.map((v) => (
        <div key={v.id} className="rounded border border-neutral-800 bg-neutral-900/40 p-3 grid gap-3 lg:grid-cols-[3fr_2fr]">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-neutral-100">{v.title}</h3>
              <span className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${TONE_CLASS[v.tone]}`}>{v.status}</span>
            </div>
            <p className="text-sm text-neutral-300 leading-relaxed">{v.text}</p>
          </div>
          {v.numbers.length > 0 && (
            <table className="text-xs border-collapse self-start w-full">
              <tbody>
                {v.numbers.map((x) => (
                  <tr key={x.label} className="border-b border-neutral-900 align-top">
                    <td className="py-1 pr-3 text-neutral-400">{x.label}</td>
                    <td className="py-1 pr-3 text-right font-semibold text-neutral-100 tabular-nums whitespace-nowrap">{x.value}</td>
                    <td className="py-1 text-right text-neutral-500 tabular-nums whitespace-nowrap">n={count(x.n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- typical path ----------

function PathTable({ u }: { u: UniverseResult }) {
  const index = PATH_MARKS.map((m) => u.paths.minutes.indexOf(m));
  const measures = [
    { label: "Median price", pick: (id: GroupId) => u.paths.groups[id].price.median, strong: true },
    { label: "Mean price", pick: (id: GroupId) => u.paths.groups[id].price.mean, strong: false },
    { label: "Median high so far", pick: (id: GroupId) => u.paths.groups[id].runningHigh.median, strong: false },
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>Group</th>
            <th className={TH}>% from the 09:30 open</th>
            {PATH_MARKS.map((m) => (
              <th key={m} className={`${TH} text-right`}>
                {minuteLabel(m)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {GROUP_ORDER.flatMap((id) =>
            measures.map((measure, row) => (
              <tr key={`${id}-${measure.label}`} className={BODY_ROW}>
                {row === 0 && (
                  <td className={TD} rowSpan={measures.length}>
                    <GroupKey id={id} n={u.groups[id].n} />
                  </td>
                )}
                <td className={`${TD} whitespace-nowrap ${measure.strong ? "" : "text-neutral-500"}`}>{measure.label}</td>
                {index.map((i, k) => (
                  <td key={PATH_MARKS[k]} className={`${TD} text-right ${measure.strong ? "text-neutral-100" : "text-neutral-500"}`}>
                    {i < 0 ? "–" : signedPct(measure.pick(id)[i])}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

// ---------- time of the high ----------

function HodWindowTable({ u }: { u: UniverseResult }) {
  const { hod, groups } = u;
  const claimLabel = `${minuteLabel(hod.claimWindow.start)}–${minuteLabel(hod.claimWindow.end)}`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>High of day printed (ET)</th>
            <th className={`${TH} text-right`} title="Share of the 390-minute session this window covers">
              If spread evenly
            </th>
            <th
              className={`${TH} text-right`}
              title="Share for a price with no trend at all: its high lands near the open or the close more often than at mid-day"
            >
              Trendless price
            </th>
            {GROUP_ORDER.map((id) => (
              <th key={id} className={`${TH} text-right`}>
                <GroupKey id={id} n={groups[id].n} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {hod.windows.map((w) => (
            <tr key={w.label} className={BODY_ROW}>
              <td className={TD}>{w.label}</td>
              <td className={`${TD} text-right text-neutral-500`}>{pct(w.evenShare, 1)}</td>
              <td className={`${TD} text-right text-neutral-500`}>{pct(w.randomWalkShare, 1)}</td>
              {GROUP_ORDER.map((id) => (
                <td key={id} className={`${TD} text-right`}>
                  {pct(w.groups[id].share, 1)} <span className="text-neutral-500">({count(w.groups[id].count)})</span>
                </td>
              ))}
            </tr>
          ))}
          <tr className={`${BODY_ROW} bg-white/5`}>
            <td className={`${TD} font-semibold text-neutral-100`}>
              {claimLabel} <span className="font-normal text-neutral-400">(the claim)</span>
            </td>
            <td className={`${TD} text-right text-neutral-400`}>{pct(hod.claimWindow.evenShare, 1)}</td>
            <td className={`${TD} text-right text-neutral-400`}>{pct(hod.claimWindow.randomWalkShare, 1)}</td>
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right font-semibold text-neutral-100`}>
                {pct(hod.claimWindow.groups[id].share, 1)}{" "}
                <span className="font-normal text-neutral-500">({count(hod.claimWindow.groups[id].count)})</span>
              </td>
            ))}
          </tr>
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-400`}>95% interval for that share</td>
            <td className={TD} />
            <td className={TD} />
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-400`}>
                {pct(hod.claimContext[id].windowInterval[0], 1)}–{pct(hod.claimContext[id].windowInterval[1], 1)}
              </td>
            ))}
          </tr>
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-400`}>The 40 minutes before / after</td>
            <td className={`${TD} text-right text-neutral-500`}>{pct(hod.claimWindow.evenShare, 1)}</td>
            <td className={TD} />
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-400`}>
                {pct(hod.claimContext[id].before.share, 1)} / {pct(hod.claimContext[id].after.share, 1)}
              </td>
            ))}
          </tr>
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-400`}>Rank of {claimLabel} among 40-minute windows</td>
            <td className={TD} />
            <td className={TD} />
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-400`}>
                {hod.claimContext[id].rank} of {hod.claimContext[id].windowsRanked}
              </td>
            ))}
          </tr>
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-400`}>Busiest 40 minutes</td>
            <td className={`${TD} text-right text-neutral-500`}>{pct(hod.claimWindow.evenShare, 1)}</td>
            <td className={TD} />
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-400 whitespace-nowrap`}>
                from {minuteLabel(hod.claimContext[id].busiestStart)}: {pct(hod.claimContext[id].busiestShare, 1)}
              </td>
            ))}
          </tr>
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-400`}>Median time of the high (middle half)</td>
            <td className={`${TD} text-right text-neutral-500`}>12:45</td>
            <td className={TD} />
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-400 whitespace-nowrap`}>
                {timeSpread(groups[id].hodMinute)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------- push and pullback ----------

function ShapeTable({ stats }: { stats: Record<GroupId, StructureStats> }) {
  const main = stats.hod50;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>Shape of the day</th>
            {GROUP_ORDER.map((id) => (
              <th key={id} className={`${TH} text-right`}>
                <GroupKey id={id} n={stats[id].n} />
              </th>
            ))}
            <th className={`${TH} text-right`} title="For the +50% group: median time of the high of day, with the middle half">
              Ran +50%: high at
            </th>
            <th className={`${TH} text-right`} title="For the +50% group: median close vs the 09:30 open">
              Ran +50%: close
            </th>
          </tr>
        </thead>
        <tbody>
          {main.shapes.map((shape, i) => (
            <tr key={shape.id} className={BODY_ROW}>
              <td className={TD}>
                <div className="text-neutral-200">{shape.label}</div>
                <div className="text-xs text-neutral-500 max-w-md">{shape.rule}</div>
              </td>
              {GROUP_ORDER.map((id) => (
                <td key={id} className={`${TD} text-right whitespace-nowrap`}>
                  <span className={id === "hod50" ? "font-semibold text-neutral-100" : ""}>{pct(stats[id].shapes[i].share)}</span>{" "}
                  <span className="text-neutral-500">({count(stats[id].shapes[i].count)})</span>
                </td>
              ))}
              <td className={`${TD} text-right whitespace-nowrap text-neutral-400`}>{timeSpread(shape.hodMinute)}</td>
              <td className={`${TD} text-right text-neutral-400`}>{signedPct(shape.medianClosePct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** First swing highs made at 10:00 or later. */
function lateFirstHigh(s: StructureStats): { count: number; share: number | null } {
  const total = s.firstHighBins.filter((b) => b.start >= 600).reduce((a, b) => a + b.count, 0);
  return { count: total, share: s.n ? total / s.n : null };
}

const STRUCTURE_ROWS: { label: string; note?: string; cell: (s: StructureStats) => string; strong?: boolean }[] = [
  { label: "Fell 5% from a session high at some point", cell: (s) => shareCount(s.withSwing) },
  { label: "First swing high: median time (middle half)", cell: (s) => timeSpread(s.firstHighMinute), strong: true },
  { label: "First swing high vs the open: median (middle half)", cell: (s) => pctSpread(s.firstHighPct) },
  { label: "First high in the first five minutes (09:30–09:35)", cell: (s) => shareCount(s.firstHighBins[0]) },
  { label: "First high 09:35–09:40", cell: (s) => shareCount(s.firstHighBins[1]) },
  { label: "First high 09:40–10:00 (the claim)", cell: (s) => shareCount(s.firstHighInClaimWindow), strong: true },
  { label: "First high at 10:00 or later", cell: (s) => shareCount(lateFirstHigh(s)) },
  { label: "Later traded above the first high", cell: (s) => shareCount(s.exceeded), strong: true },
  {
    label: "Dip before the higher high: depth from the first high, median (middle half)",
    note: "stock-days that beat the first high",
    cell: (s) => pctSpread(s.pullbackThenHigher.depthFromHighPct),
  },
  { label: "Low of that dip vs the open: median (middle half)", cell: (s) => pctSpread(s.pullbackThenHigher.lowVsOpenPct) },
  { label: "Dip went below the open", cell: (s) => pct(s.pullbackThenHigher.belowOpenShare) },
  { label: "Time of the dip low: median (middle half)", cell: (s) => timeSpread(s.pullbackThenHigher.lowMinute) },
  {
    label: "Minutes from the first high to the dip low (median)",
    cell: (s) =>
      s.pullbackThenHigher.medianMinutesHighToLow === null ? "–" : `${Math.round(s.pullbackThenHigher.medianMinutesHighToLow)} min`,
  },
  { label: "Day's high between 11:30 and 12:10", cell: (s) => shareCount(s.claim.hodInWindow, 1) },
  {
    label: "Both halves: first high 09:40–10:00 and day's high 11:30–12:10",
    cell: (s) => shareCount(s.claim.strict, 1),
    strong: true,
  },
  { label: "… share expected if the two timings were unrelated", cell: (s) => pct(s.claim.strictIfUnrelated, 1) },
  {
    label: "Looser: first high before 10:00, later beaten, day's high 11:00–12:30",
    cell: (s) => shareCount(s.claim.loose, 1),
  },
];

function StructureTable({ stats }: { stats: Record<GroupId, StructureStats> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>First push and pullback (5% pullback)</th>
            {GROUP_ORDER.map((id) => (
              <th key={id} className={`${TH} text-right`}>
                <GroupKey id={id} n={stats[id].n} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {STRUCTURE_ROWS.map((row) => (
            <tr key={row.label} className={BODY_ROW}>
              <td className={`${TD} ${row.strong ? "text-neutral-200" : "text-neutral-400"}`}>
                {row.label}
                {row.note && <span className="text-neutral-600"> · {row.note}</span>}
              </td>
              {GROUP_ORDER.map((id) => (
                <td key={id} className={`${TD} text-right whitespace-nowrap ${row.strong ? "text-neutral-100" : ""}`}>
                  {row.cell(stats[id])}
                </td>
              ))}
            </tr>
          ))}
          <tr className={BODY_ROW}>
            <td className={`${TD} text-neutral-600`}>n for the dip rows (stock-days that beat the first high)</td>
            {GROUP_ORDER.map((id) => (
              <td key={id} className={`${TD} text-right text-neutral-600`}>
                {count(stats[id].pullbackThenHigher.n)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function SensitivityTable({ u }: { u: UniverseResult }) {
  const thresholds = Object.keys(u.structure.byThreshold).sort((a, b) => Number(a) - Number(b));
  const shape = (s: StructureStats, id: string) => s.shapes.find((x) => x.id === id);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>Group</th>
            <th className={`${TH} text-right`}>Pullback counted</th>
            <th className={`${TH} text-right`}>First high, median (middle half)</th>
            <th className={`${TH} text-right`}>First high in first 5 min</th>
            <th className={`${TH} text-right`}>First high 09:40–10:00</th>
            <th className={`${TH} text-right`}>Early push, dip, higher high</th>
            <th className={`${TH} text-right`}>Dips first, then runs</th>
            <th className={`${TH} text-right`}>Straight up</th>
            <th className={`${TH} text-right`}>Both halves of the claim</th>
          </tr>
        </thead>
        <tbody>
          {WINNER_ORDER.flatMap((id) =>
            thresholds.map((t, row) => {
              const s = u.structure.byThreshold[t][id];
              const isDefault = Number(t) === u.structure.threshold;
              return (
                <tr key={`${id}-${t}`} className={`${BODY_ROW} ${isDefault ? "text-neutral-100" : ""}`}>
                  {row === 0 && (
                    <td className={TD} rowSpan={thresholds.length}>
                      <GroupKey id={id} n={s.n} />
                    </td>
                  )}
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    {pct(Number(t))}
                    {isDefault && <span className="text-neutral-500"> (used above)</span>}
                  </td>
                  <td className={`${TD} text-right whitespace-nowrap`}>{timeSpread(s.firstHighMinute)}</td>
                  <td className={`${TD} text-right`}>{pct(s.firstHighBins[0].share)}</td>
                  <td className={`${TD} text-right`}>{pct(s.firstHighInClaimWindow.share)}</td>
                  <td className={`${TD} text-right`}>{pct(shape(s, "push-dip-higher")?.share)}</td>
                  <td className={`${TD} text-right`}>{pct(shape(s, "dip-first-higher")?.share)}</td>
                  <td className={`${TD} text-right`}>{pct(shape(s, "straight-up")?.share)}</td>
                  <td className={`${TD} text-right whitespace-nowrap`}>{shareCount(s.claim.strict, 1)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function ExamplesTable({ stats }: { stats: StructureStats }) {
  const { examples, strict } = stats.claim;
  if (examples.length === 0) {
    return <p className="text-xs text-neutral-500">No stock-day in this group fits both halves of the claim.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>Date</th>
            <th className={TH}>Symbol</th>
            <th className={`${TH} text-right`}>First high (ET)</th>
            <th className={`${TH} text-right`}>vs open</th>
            <th className={`${TH} text-right`}>Dip low vs open</th>
            <th className={`${TH} text-right`}>High of day (ET)</th>
            <th className={`${TH} text-right`}>vs open</th>
            <th className={`${TH} text-right`}>Close vs open</th>
          </tr>
        </thead>
        <tbody>
          {examples.map((e) => (
            <tr key={`${e.date}-${e.symbol}`} className={BODY_ROW}>
              <td className={`${TD} text-neutral-400`}>{e.date}</td>
              <td className={TD}>
                <Link href={`/ticker/${e.symbol}`} className="text-white hover:underline font-semibold">
                  {e.symbol}
                </Link>
              </td>
              <td className={`${TD} text-right`}>{minuteLabel(e.firstHighMinute)}</td>
              <td className={`${TD} text-right`}>{signedPct(e.firstHighPct)}</td>
              <td className={`${TD} text-right`}>{signedPct(e.pullbackLowPct)}</td>
              <td className={`${TD} text-right`}>{minuteLabel(e.hodMinute)}</td>
              <td className={`${TD} text-right`}>{signedPct(e.hodPct, 0)}</td>
              <td className={`${TD} text-right`}>{signedPct(e.closePct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {strict.count > examples.length && (
        <p className="text-xs text-neutral-500 mt-1">
          Showing the {examples.length} most recent of {count(strict.count)}.
        </p>
      )}
    </div>
  );
}

// ---------- trading rules ----------

function RuleTags({ rule, pickedId }: { rule: RuleResult; pickedId: string | null }) {
  return (
    <>
      {rule.isBaseline && (
        <span className="ml-2 rounded border border-neutral-600 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-300">
          baseline
        </span>
      )}
      {rule.id === pickedId && (
        <span className="ml-2 rounded border border-sky-500/60 bg-sky-500/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-sky-200">
          best in-sample
        </span>
      )}
    </>
  );
}

function StatCells({ s, muted }: { s: TradeStats; muted?: boolean }) {
  const tone = muted ? "text-neutral-500" : "";
  return (
    <>
      <td className={`${TD} text-right ${tone}`}>{count(s.trades)}</td>
      <td className={`${TD} text-right ${tone}`}>{pct(s.winRate)}</td>
      <td className={`${TD} text-right ${muted ? tone : "text-neutral-100"}`}>{signedPct(s.mean, 2)}</td>
      <td className={`${TD} text-right ${tone}`}>{signedPct(s.median, 2)}</td>
      <td className={`${TD} text-right ${tone}`}>{signedPct(s.p5)}</td>
      <td className={`${TD} text-right ${tone}`}>{signedPct(s.worst, 0)}</td>
      <td
        className={`${TD} text-right ${tone}`}
        title={s.dayT === null ? undefined : `${s.dayT} standard errors from zero over ${s.days} sessions`}
      >
        {signedPct(s.dayMean, 2)}
      </td>
    </>
  );
}

function RuleTable({ u }: { u: UniverseResult }) {
  const { rules } = u;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className={HEAD_ROW}>
            <th className={TH}>Rule (all {rules.sessions} sessions)</th>
            <th className={`${TH} text-right`}>Trades</th>
            <th className={`${TH} text-right`}>Win rate</th>
            <th className={`${TH} text-right`}>Mean</th>
            <th className={`${TH} text-right`}>Median</th>
            <th className={`${TH} text-right`}>5th pct</th>
            <th className={`${TH} text-right`}>Worst</th>
            <th
              className={`${TH} text-right`}
              title="Average of each session's mean trade, so a session with 200 gappers counts the same as one with 5"
            >
              Per-session mean
            </th>
            <th className={`${TH} text-right`}>Stopped out</th>
          </tr>
        </thead>
        <tbody>
          {rules.results.flatMap((rule) => [
            <tr key={rule.id} className="tabular-nums text-neutral-300 align-top">
              <td className="pt-1.5 pr-4" title={`${rule.entry} ${rule.exit}`}>
                {rule.label}
                <RuleTags rule={rule} pickedId={rules.pickedId} />
              </td>
              <StatCells s={rule.gross.all} />
              <td className={`${TD} text-right`}>{rule.stopRate === null ? "–" : pct(rule.stopRate)}</td>
            </tr>,
            <tr key={`${rule.id}-net`} className="border-b border-neutral-900 tabular-nums align-top">
              <td className="pb-1.5 pr-4 pl-4 text-xs text-neutral-500">after {pct(rules.cost)} round-trip cost</td>
              <StatCells s={rule.net.all} muted />
              <td className={TD} />
            </tr>,
          ])}
        </tbody>
      </table>
    </div>
  );
}

function SplitTable({ u }: { u: UniverseResult }) {
  const { rules } = u;
  const sorted = [...rules.results].sort((a, b) => (b.gross.inSample.mean ?? -Infinity) - (a.gross.inSample.mean ?? -Infinity));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 uppercase text-[11px] tracking-wide">
            <th className="pt-2 pr-4 font-normal" />
            <th className="pt-2 pr-4 pb-1 font-normal text-center border-b border-neutral-800" colSpan={3}>
              In sample: first {rules.split.inSample.sessions} sessions ({rules.split.inSample.first} →{" "}
              {rules.split.inSample.last})
            </th>
            <th className="pt-2 pr-4 pb-1 font-normal text-center border-b border-neutral-800" colSpan={6}>
              Out of sample: last {rules.split.outOfSample.sessions} sessions ({rules.split.outOfSample.first} →{" "}
              {rules.split.outOfSample.last})
            </th>
          </tr>
          <tr className={HEAD_ROW}>
            <th className={TH}>Rule, best in-sample mean first</th>
            <th className={`${TH} text-right`}>Trades</th>
            <th className={`${TH} text-right`}>Mean</th>
            <th className={`${TH} text-right`}>Median</th>
            <th className={`${TH} text-right`}>Trades</th>
            <th className={`${TH} text-right`}>Win rate</th>
            <th className={`${TH} text-right`}>Mean</th>
            <th className={`${TH} text-right`}>Median</th>
            <th className={`${TH} text-right`}>Mean after {pct(rules.cost)} cost</th>
            <th
              className={`${TH} text-right`}
              title="Average of each session's mean trade; in brackets, how many standard errors it is from zero"
            >
              Per-session mean (t)
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((rule) => {
            const a = rule.gross.inSample;
            const b = rule.gross.outOfSample;
            const highlight = rule.id === rules.pickedId ? "bg-sky-500/10" : rule.isBaseline ? "bg-white/5" : "";
            return (
              <tr key={rule.id} className={`${BODY_ROW} ${highlight}`}>
                <td className={TD} title={`${rule.entry} ${rule.exit}`}>
                  {rule.label}
                  <RuleTags rule={rule} pickedId={rules.pickedId} />
                </td>
                <td className={`${TD} text-right`}>{count(a.trades)}</td>
                <td className={`${TD} text-right`}>{signedPct(a.mean, 2)}</td>
                <td className={`${TD} text-right`}>{signedPct(a.median, 2)}</td>
                <td className={`${TD} text-right`}>{count(b.trades)}</td>
                <td className={`${TD} text-right`}>{pct(b.winRate)}</td>
                <td className={`${TD} text-right font-semibold text-neutral-100`}>{signedPct(b.mean, 2)}</td>
                <td className={`${TD} text-right`}>{signedPct(b.median, 2)}</td>
                <td className={`${TD} text-right`}>{signedPct(rule.net.outOfSample.mean, 2)}</td>
                <td className={`${TD} text-right whitespace-nowrap`}>
                  {signedPct(b.dayMean, 2)} <span className="text-neutral-500">({b.dayT === null ? "–" : b.dayT.toFixed(1)})</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------- section ----------

function Missing() {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold text-neutral-100">Typical shape of the day</h2>
      <p className="text-sm text-neutral-500 max-w-3xl">
        No result file yet. Run <code className="text-neutral-300">node scripts/shape-of-day.mjs</code> to build
        data/shape-of-day.json from the shared minute dataset.
      </p>
    </section>
  );
}

/** Median price path of a group at one grid time, vs the open. */
function medianAt(u: UniverseResult, id: GroupId, minute: number): number | null {
  const i = u.paths.minutes.indexOf(minute);
  return i < 0 ? null : u.paths.groups[id].price.median[i];
}

/** What stays true across the three pullback sizes and the three winner groups. */
function sensitivitySummary(u: UniverseResult): { firstFiveAhead: boolean; maxWindowShare: number; maxStrictShare: number } {
  const cells = WINNER_ORDER.flatMap((id) => Object.values(u.structure.byThreshold).map((groups) => groups[id]));
  return {
    firstFiveAhead: cells.every((s) => (s.firstHighBins[0].share ?? 0) > (s.firstHighInClaimWindow.share ?? 0)),
    maxWindowShare: Math.max(0, ...cells.map((s) => s.firstHighInClaimWindow.share ?? 0)),
    maxStrictShare: Math.max(0, ...cells.map((s) => s.claim.strict.share ?? 0)),
  };
}

function sampleLine(file: ShapeOfDayFile, u: UniverseResult, healthOnly: boolean): string {
  const d = file.dataset;
  const scope = healthOnly ? "US health stocks (Health Technology + Health Services)" : "all US stocks";
  return (
    `${scope} that gapped up 10%+ at the open or ran 30%+ from the open, last ${d.sessions + d.excludedSessions.length} sessions ` +
    `(${d.firstDate} → ${d.lastDate}) · n = ${count(u.rows)} stock-days over ${u.sessions} sessions, ${count(u.symbols)} symbols`
  );
}

export async function ShapeOfDaySection({ sector }: { sector?: string | null }) {
  const file = await readShapeOfDay();
  if (!file) return <Missing />;

  const healthOnly = sector === HEALTH_FILTER || (sector != null && HEALTH_SECTORS.includes(sector));
  const u = file.universes[healthOnly ? "health" : "all"];
  const d = file.dataset;
  const stats = u.structure.byThreshold[String(u.structure.threshold)];
  const picked = u.rules.results.find((r) => r.id === u.rules.pickedId);
  const top = u.groups.gapTop10;
  const sensitivity = sensitivitySummary(u);
  const entries = [...new Set(u.rules.results.map((r) => r.entry))];

  return (
    <section className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-neutral-100">
          Typical shape of the day: is there a 09:50 push and an 11:50 peak?
        </h2>
        <div className="inline-block rounded border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300">
          Sample: {sampleLine(file, u, healthOnly)}
        </div>
        <div className="text-xs text-neutral-500 max-w-4xl space-y-1">
          <p>
            The claim tested here: &ldquo;the most volatile stocks with the highest returns usually go up a little bit
            till 9:50, then down, then it peaks at 11:50.&rdquo; Measured on 1-minute bars, 09:30–16:00 ET, with every
            move taken from the 09:30 open. Three definitions of a winner are used, all chosen by how the day turned
            out: high of day at least +50% above the open (n={count(u.groups.hod50.n)}), at least +30% (n=
            {count(u.groups.hod30.n)}), and the best 10% of 10%+ gappers by high of day (n={count(top.n)}, all at least{" "}
            {signedPct(top.minHodPct, 0)}). They are compared with all 10%+ gappers (n={count(u.groups.gapAll.n)}).
            These are historical frequencies in this sample, not predictions.
          </p>
          {sector && !healthOnly && (
            <p className="text-amber-500/80">
              This section has whole-market and health-only results. It is not filtered to {sector}; the whole market
              is shown.
            </p>
          )}
          {healthOnly && sector !== HEALTH_FILTER && (
            <p className="text-amber-500/80">Health Technology and Health Services are combined in this section.</p>
          )}
          <p>
            Built {fmtBuilt(file.builtAt)} ET from {d.sessions} sessions
            {d.sessionsMissing > 0 ? ` (${d.sessionsMissing} sessions were not pulled yet)` : ""} · Alpaca SIP 1-minute
            bars
          </p>
        </div>
      </div>

      <Verdict items={u.verdict} />

      <div className="space-y-3">
        <SubHeading title="Typical path from the open">
          <p>
            The median +50% winner was {signedPct(medianAt(u, "hod50", 590))} above the open at 09:50,{" "}
            {signedPct(medianAt(u, "hod50", 710))} at 11:50 and {signedPct(medianAt(u, "hod50", 955))} at 15:55 (n=
            {count(u.groups.hod50.n)}). The median gapper was {signedPct(medianAt(u, "gapAll", 575))} five minutes
            after the open and {signedPct(medianAt(u, "gapAll", 955))} at 15:55 (n={count(u.groups.gapAll.n)}).
          </p>
        </SubHeading>
        <PathChart minutes={u.paths.minutes} groups={u.paths.groups} />
        <PathTable u={u} />
      </div>

      <div className="space-y-3">
        <SubHeading title="When the high of day was printed">
          <p>
            For a time to count as &ldquo;the peak&rdquo;, highs should bunch there. The table gives each window&apos;s
            share next to what an even spread over the day would give. A price with no trend at all would put fewer
            highs at mid-day and more at the open and close, so that share is shown as well.
          </p>
        </SubHeading>
        <HodHistogram
          bucketStarts={u.hod.bucketStarts}
          bucketMinutes={u.hod.bucketMinutes}
          groups={u.hod.groups}
          claim={{ start: u.hod.claimWindow.start, end: u.hod.claimWindow.end }}
        />
        <HodWindowTable u={u} />
      </div>

      <div className="space-y-3">
        <SubHeading title="Push and pullback, one stock-day at a time">
          <p>
            A first swing high is the highest price of the session at the moment price first trades{" "}
            {pct(u.structure.threshold)} below it. The pullback is the lowest price from there until that high is
            beaten. Every stock-day gets exactly one of the five shapes below.
          </p>
        </SubHeading>
        <ShapeTable stats={stats} />
        <StructureTable stats={stats} />
        <SubHeading title="Does the size of pullback change the answer?">
          <p>
            The same measurements with a 3%, 5% and 8% pullback. A bigger pullback takes longer to happen, so the
            first high moves later.{" "}
            {sensitivity.firstFiveAhead
              ? "In every winner group and at every size, more first highs still fall in the first five minutes than between 09:40 and 10:00."
              : "The first five minutes do not hold more first highs than 09:40–10:00 in every case."}{" "}
            The 09:40–10:00 share is never above {pct(sensitivity.maxWindowShare)}, and the stock-days that fit both
            halves of the claim are never above {pct(sensitivity.maxStrictShare, 1)}.
          </p>
        </SubHeading>
        <SensitivityTable u={u} />
        <SubHeading
          title={`Stock-days that did fit both halves of the claim (${count(stats.hod50.claim.strict.count)} of ${count(stats.hod50.n)} that ran +50%)`}
        >
          <p>First swing high between 09:40 and 10:00 and high of day between 11:30 and 12:10, most recent first.</p>
        </SubHeading>
        <ExamplesTable stats={stats.hod50} />
      </div>

      <div className="space-y-3">
        <SubHeading title="Can it be traded?">
          <p>
            The winners above are picked after the fact, so their path cannot be bought. These rules use only what a
            trader knows at the time. Sample: {u.rules.sampleDefinition}, n = {count(u.rules.rows)} stock-days over{" "}
            {u.rules.sessions} sessions. One trade per stock-day, equal size, filled at 1-minute bar prices. Hover a
            rule for its exact entry and exit.
          </p>
          <p>
            The second table is the test that matters: the rule with the best average on the earliest{" "}
            {u.rules.split.inSample.sessions} sessions
            {picked ? ` (${picked.label})` : ""} is checked on the latest {u.rules.split.outOfSample.sessions}, next to
            plain &ldquo;buy 09:30, sell 15:55&rdquo;.
          </p>
        </SubHeading>
        <RuleTable u={u} />
        <SplitTable u={u} />
      </div>

      <div className="space-y-2 text-xs text-neutral-500 max-w-4xl">
        <h3 className="text-sm font-semibold text-neutral-300">Read this with care</h3>
        <ul className="list-disc pl-5 space-y-1">
          <li>
            Only stocks listed today are included. Names that have since been delisted are missing, so every result
            here is somewhat flattered.
          </li>
          <li>
            The three winner groups are selected by outcome: they are the stock-days that ran, identified afterwards.
            Their paths and shapes describe what winners looked like, not what a stock held at 09:30 will do. Only the
            rule tables test something a trader could act on.
          </li>
          <li>
            No slippage, spread or commission unless a line says &ldquo;after {pct(u.rules.cost)}{" "}
            round-trip cost&rdquo;. Fills are taken at 1-minute bar prices, and spreads on these stocks are wide.
          </li>
          <li>{d.sessions} sessions is one year. A different year, or a different market mood, could look different.</li>
          {file.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        <details>
          <summary className="cursor-pointer text-neutral-400 hover:text-neutral-200">Method and definitions</summary>
          <ul className="list-disc pl-5 space-y-1 mt-2">
            <li>
              Data: Alpaca SIP 1-minute bars for every US stock-day in the window that opened at least +10% above the
              prior close or whose regular-session high was at least +30% above the open (with a liquidity floor). The
              09:30 open is the first regular-session print; the high of day is the highest 1-minute high before
              16:00, timed at the first bar that printed it. {d.dropped.thin} stock-days with too few bars and{" "}
              {d.dropped.suspect} with inconsistent prices were dropped upstream.
            </li>
            <li>
              Paths: last price (and highest price so far) every 5 minutes, as a % of the open; a bucket with no trade
              carries the last price forward.
            </li>
            <li>
              First swing high: prices are read bar by bar. Inside a bar the order of the high and the low is not
              recorded, so a bar that closed at or above its open is read as open, low, high, close and any other bar
              as open, high, low, close.
            </li>
            <li>
              Rule entries: {entries.join(" ")} Every rule sells at its stated time (09:50, 11:50 or 15:55 ET) unless
              a stop closed the trade first.
            </li>
            <li>
              Rule fills: an order sent at a time fills at the open of the first 1-minute bar at or after it, so a
              halted stock fills where it reopens. A breakout buy fills at the level, or at the bar&apos;s open if it
              opens above. A stop fills at the stop, or at the bar&apos;s open if it opens below. When the entry bar
              also touches the stop, the stop is assumed to have filled. Breakout entries are only taken before 11:50,
              so the 11:50 and 15:55 versions hold the same trades.
            </li>
            <li>
              Time split: sessions are sorted by date; the earliest {pct(file.params.inSampleShare)} choose the rule,
              the rest check it. {u.rules.pickCriterion}
            </li>
            <li>
              Verdict labels. Early push: &ldquo;supported&rdquo; needs the push-dip-higher shape to be the most
              common one and the median first high to fall between 09:40 and 10:00, at each of the three pullback
              sizes, for the +50% group; one of the two gives &ldquo;partly&rdquo;. Peak: &ldquo;supported&rdquo; needs
              11:30–12:10 to hold at least 1.5 times its even-spread share and be one of the three busiest 40-minute
              windows; &ldquo;partly&rdquo; needs it to beat both the even share and the 40 minutes either side in two
              of the three winner groups, or the median winner to be no higher at 15:55 than at 11:50. Tradeable: the
              chosen rule must stay positive out of sample after costs, with a per-session mean at least two standard
              errors above zero.
            </li>
          </ul>
        </details>
      </div>
    </section>
  );
}
