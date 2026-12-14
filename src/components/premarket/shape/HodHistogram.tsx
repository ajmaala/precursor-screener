"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { GroupId } from "@/lib/study/shape-of-day";
import {
  AXIS,
  GRID,
  INK_MUTED,
  INK_SECONDARY,
  REFERENCE,
  SERIES,
  WINNER_ORDER,
  count,
  minuteLabel,
} from "./series";
import { ToggleButton } from "./ToggleButton";

export interface HodGroup {
  n: number;
  counts: number[];
  shares: number[];
}

interface Bucket {
  start: number;
  end: number;
  share: number; // percentage points
  count: number;
  n: number;
}

function buildBuckets(starts: number[], step: number, group: HodGroup): Bucket[] {
  return starts.map((start, i) => ({
    start,
    end: start + step,
    share: (group.shares[i] ?? 0) * 100,
    count: group.counts[i] ?? 0,
    n: group.n,
  }));
}

function BucketTooltip({ active, payload }: { active?: boolean; payload?: { payload?: Bucket }[] }) {
  const bucket = payload?.[0]?.payload;
  if (!active || !bucket) return null;
  return (
    <div className="rounded border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs space-y-1">
      <div className="text-neutral-300">
        {minuteLabel(bucket.start)}–{minuteLabel(bucket.end)} ET
      </div>
      <div>
        <span className="font-semibold text-neutral-100 tabular-nums">{bucket.share.toFixed(1)}%</span>{" "}
        <span className="text-neutral-400">
          of highs of day ({count(bucket.count)} of {count(bucket.n)})
        </span>
      </div>
    </div>
  );
}

function Panel({
  id,
  group,
  starts,
  step,
  claim,
  evenShare,
  height,
}: {
  id: GroupId;
  group: HodGroup;
  starts: number[];
  step: number;
  claim: { start: number; end: number };
  evenShare: number; // percentage points per bucket
  height: string;
}) {
  const buckets = buildBuckets(starts, step, group);
  const top = Math.max(evenShare, ...buckets.map((b) => b.share));
  const tick = top > 20 ? 10 : top > 8 ? 5 : 2;
  const yMax = Math.ceil((top * 1.08) / tick) * tick;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-xs text-neutral-300">
        <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: SERIES[id].color }} />
        {SERIES[id].name}
        <span className="text-neutral-500">n={count(group.n)}</span>
      </div>
      <div className={`${height} w-full`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={buckets} margin={{ top: 16, right: 84, bottom: 0, left: 0 }} barCategoryGap={2}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="start"
              tickFormatter={minuteLabel}
              interval={2}
              tick={{ fill: INK_SECONDARY, fontSize: 11 }}
              axisLine={{ stroke: AXIS }}
              tickLine={false}
            />
            <YAxis
              domain={[0, yMax]}
              ticks={Array.from({ length: Math.round(yMax / tick) + 1 }, (_, i) => i * tick)}
              width={48}
              tick={{ fill: INK_MUTED, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => `${v}%`}
            />
            <ReferenceArea
              x1={claim.start}
              x2={claim.end - step}
              fill="#ffffff"
              fillOpacity={0.06}
              stroke="none"
              label={{ value: "11:30–12:10", position: "insideTop", fill: INK_SECONDARY, fontSize: 11 }}
            />
            <ReferenceLine
              y={evenShare}
              stroke={REFERENCE}
              label={{ value: "even spread", position: "right", fill: INK_SECONDARY, fontSize: 11 }}
            />
            <Tooltip cursor={{ fill: "#ffffff10" }} content={<BucketTooltip />} />
            <Bar dataKey="share" fill={SERIES[id].color} maxBarSize={20} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/**
 * When the high of day was printed, in 10-minute buckets: one winner group (chosen with the
 * buttons) above all gappers. The two panels share the time axis but not the share axis,
 * because 4 in 10 gappers top out in the first bucket. The window shares are in the table below.
 */
export function HodHistogram({
  bucketStarts,
  bucketMinutes,
  groups,
  claim,
}: {
  bucketStarts: number[];
  bucketMinutes: number;
  groups: Record<GroupId, HodGroup>;
  claim: { start: number; end: number };
}) {
  const [winner, setWinner] = useState<GroupId>("hod50");
  const evenShare = 100 / bucketStarts.length;
  return (
    <figure className="space-y-3">
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span className="text-neutral-500 mr-1">Winners shown</span>
        {WINNER_ORDER.map((id) => (
          <ToggleButton key={id} active={winner === id} onClick={() => setWinner(id)}>
            {SERIES[id].short}
          </ToggleButton>
        ))}
      </div>
      <Panel
        id={winner}
        group={groups[winner]}
        starts={bucketStarts}
        step={bucketMinutes}
        claim={claim}
        evenShare={evenShare}
        height="h-56"
      />
      <Panel
        id="gapAll"
        group={groups.gapAll}
        starts={bucketStarts}
        step={bucketMinutes}
        claim={claim}
        evenShare={evenShare}
        height="h-44"
      />
      <figcaption className="text-xs text-neutral-500 max-w-4xl">
        Share of each group&apos;s stock-days whose regular-session high was printed in each {bucketMinutes}-minute
        bucket (times are ET; the label is the start of the bucket). The grey line is what every bucket would hold if
        highs were spread evenly over the day ({evenShare.toFixed(1)}%); the lighter band marks 11:30–12:10. The two
        panels have different vertical scales.
      </figcaption>
    </figure>
  );
}
