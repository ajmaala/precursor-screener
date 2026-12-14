"use client";

import { useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Band, GroupId } from "@/lib/study/shape-of-day";
import {
  AXIS,
  GRID,
  GROUP_ORDER,
  INK,
  INK_MUTED,
  INK_SECONDARY,
  REFERENCE,
  SERIES,
  WINNER_ORDER,
  count,
  minuteLabel,
  signedPct,
} from "./series";
import { ToggleButton } from "./ToggleButton";

export interface PathGroup {
  n: number;
  price: Band;
  runningHigh: Band;
}

type Stat = "median" | "mean";
type View = "price" | "runningHigh";

/** One grid time, in percentage points from the open. */
interface Point {
  m: number;
  hod50: number;
  hod30: number;
  gapTop10: number;
  gapAll: number;
  band: [number, number];
}

const HALF_HOUR_TICKS = Array.from({ length: 14 }, (_, i) => 570 + i * 30);
/** Height of the plot area inside the h-80 container: 320px minus the top margin and the x-axis band. */
const PLOT_HEIGHT = 270;

function buildPoints(
  minutes: number[],
  groups: Record<GroupId, PathGroup>,
  stat: Stat,
  view: View,
  bandId: GroupId
): Point[] {
  return minutes.map((m, i) => ({
    m,
    hod50: groups.hod50[view][stat][i] * 100,
    hod30: groups.hod30[view][stat][i] * 100,
    gapTop10: groups.gapTop10[view][stat][i] * 100,
    gapAll: groups.gapAll[view][stat][i] * 100,
    band: [groups[bandId][view].p25[i] * 100, groups[bandId][view].p75[i] * 100],
  }));
}

function yScale(points: Point[]): { domain: [number, number]; ticks: number[] } {
  const values = points.flatMap((p) => [p.hod50, p.hod30, p.gapTop10, p.gapAll, p.band[0], p.band[1]]);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo;
  const step = span > 120 ? 40 : span > 60 ? 20 : span > 30 ? 10 : 5;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  return { domain: [min, max], ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step) };
}

/**
 * Which lines get a name at their right-hand end. Names that would sit on top of each other are
 * dropped (the legend still identifies every line); the group whose band is shown goes first.
 */
function endLabels(points: Point[], domain: [number, number], first: GroupId): Set<GroupId> {
  const last = points[points.length - 1];
  if (!last) return new Set();
  const px = (v: number) => (v / (domain[1] - domain[0])) * PLOT_HEIGHT;
  return [first, ...GROUP_ORDER.filter((id) => id !== first)].reduce((kept, id) => {
    if ([...kept].every((k) => Math.abs(px(last[id]) - px(last[k])) >= 14)) kept.add(id);
    return kept;
  }, new Set<GroupId>());
}

function PathTooltip({
  active,
  label,
  points,
  bandId,
  view,
  stat,
}: {
  active?: boolean;
  label?: string | number;
  points: Point[];
  bandId: GroupId;
  view: View;
  stat: Stat;
}) {
  const point = active ? points.find((p) => p.m === Number(label)) : undefined;
  if (!point) return null;
  return (
    <div className="rounded border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs space-y-1">
      <div className="text-neutral-300">
        {minuteLabel(point.m)} ET{" "}
        <span className="text-neutral-500">
          · {stat} {view === "price" ? "price" : "high so far"} vs the 09:30 open
        </span>
      </div>
      {GROUP_ORDER.map((id) => (
        <div key={id} className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-3 rounded" style={{ background: SERIES[id].color }} />
          <span className="font-semibold text-neutral-100 tabular-nums">{signedPct(point[id] / 100)}</span>
          <span className="text-neutral-400">{SERIES[id].name}</span>
        </div>
      ))}
      <div className="text-neutral-500">
        Middle half of {SERIES[bandId].short.toLowerCase()}: {signedPct(point.band[0] / 100)} to{" "}
        {signedPct(point.band[1] / 100)}
      </div>
    </div>
  );
}

/**
 * Typical path from the 09:30 open for each group: one line per group (median or mean across
 * its stock-days) and the 25th–75th percentile band of one winner group. The same numbers at
 * the key times are in the table under the chart.
 */
export function PathChart({ minutes, groups }: { minutes: number[]; groups: Record<GroupId, PathGroup> }) {
  const [stat, setStat] = useState<Stat>("median");
  const [view, setView] = useState<View>("price");
  const [bandId, setBandId] = useState<GroupId>("hod50");

  const points = buildPoints(minutes, groups, stat, view, bandId);
  const { domain, ticks } = yScale(points);
  const labelled = endLabels(points, domain, bandId);
  const lastIndex = points.length - 1;

  return (
    <figure className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <div className="flex items-center gap-1">
          <span className="text-neutral-500 mr-1">Line</span>
          {(["median", "mean"] as const).map((value) => (
            <ToggleButton key={value} active={stat === value} onClick={() => setStat(value)}>
              {value}
            </ToggleButton>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <span className="text-neutral-500 mr-1">Measure</span>
          {(
            [
              ["price", "price"],
              ["runningHigh", "high so far"],
            ] as const
          ).map(([value, text]) => (
            <ToggleButton key={value} active={view === value} onClick={() => setView(value)}>
              {text}
            </ToggleButton>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <span className="text-neutral-500 mr-1">Shaded middle half</span>
          {WINNER_ORDER.map((id) => (
            <ToggleButton key={id} active={bandId === id} onClick={() => setBandId(id)}>
              {SERIES[id].short}
            </ToggleButton>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-300">
        {GROUP_ORDER.map((id) => (
          <span key={id} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: SERIES[id].color }} />
            {SERIES[id].name}
            <span className="text-neutral-500">n={count(groups[id].n)}</span>
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-2.5 w-4 rounded-sm"
            style={{ background: SERIES[bandId].color, opacity: 0.3 }}
          />
          25th to 75th percentile, {SERIES[bandId].short.toLowerCase()}
        </span>
      </div>

      <div className="h-80 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ top: 20, right: 84, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="m"
              type="number"
              domain={[570, 960]}
              ticks={HALF_HOUR_TICKS}
              tickFormatter={minuteLabel}
              tick={{ fill: INK_SECONDARY, fontSize: 11 }}
              axisLine={{ stroke: AXIS }}
              tickLine={false}
            />
            <YAxis
              domain={domain}
              ticks={ticks}
              width={48}
              tick={{ fill: INK_MUTED, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => `${v > 0 ? "+" : ""}${v}%`}
            />
            <ReferenceLine y={0} stroke={AXIS} />
            <ReferenceLine
              x={590}
              stroke={REFERENCE}
              label={{ value: "09:50", position: "top", fill: INK_SECONDARY, fontSize: 11 }}
            />
            <ReferenceLine
              x={710}
              stroke={REFERENCE}
              label={{ value: "11:50", position: "top", fill: INK_SECONDARY, fontSize: 11 }}
            />
            <Tooltip
              cursor={{ stroke: INK_MUTED, strokeWidth: 1 }}
              content={<PathTooltip points={points} bandId={bandId} view={view} stat={stat} />}
            />
            <Area
              dataKey="band"
              stroke="none"
              fill={SERIES[bandId].color}
              fillOpacity={0.14}
              isAnimationActive={false}
              activeDot={false}
            />
            {GROUP_ORDER.map((id) => (
              <Line
                key={id}
                dataKey={id}
                name={SERIES[id].name}
                stroke={SERIES[id].color}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                dot={false}
                activeDot={{ r: 4, stroke: "#0a0a0a", strokeWidth: 2 }}
                isAnimationActive={false}
              >
                <LabelList
                  dataKey={id}
                  content={({ x, y, index }) =>
                    index === lastIndex && labelled.has(id) ? (
                      <text x={Number(x) + 8} y={Number(y)} dy={4} fill={INK} fontSize={11}>
                        {SERIES[id].short}
                      </text>
                    ) : null
                  }
                />
              </Line>
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="text-xs text-neutral-500 max-w-4xl">
        Each line is the {stat}{" "}
        across the group&apos;s stock-days at that time, measured from the 09:30 open (
        {view === "price" ? "last price" : "highest price so far in the session"}). The shaded band is the middle half
        of {SERIES[bandId].name.toLowerCase()}. The vertical lines mark the two times in the claim. Times are ET. An
        average path hides dips that come at different times in different stocks, so the push-and-pullback tables
        further down measure each stock-day on its own.
      </figcaption>
    </figure>
  );
}
