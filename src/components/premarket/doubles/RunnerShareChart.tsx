"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface RunnerBucket {
  label: string;
  n: number;
  shareHod20: number | null;
  shareHod50: number | null;
}

type BucketBy = "high" | "last";

// Two categorical slots, checked against the app's #0a0a0a surface (CVD and contrast pass).
const SERIES = [
  { key: "shareHod20", name: "High at least +20% above the open", short: "+20%", color: "#338ced" },
  { key: "shareHod50", name: "High at least +50% above the open", short: "+50%", color: "#e76624" },
] as const;

const INK = "#e5e5e5";
const INK_SECONDARY = "#a3a3a3";

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${Math.round(v * 100)}%`);

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { payload?: RunnerBucket }[];
  label?: string | number;
}) {
  const bucket = payload?.[0]?.payload;
  if (!active || !bucket) return null;
  return (
    <div className="rounded border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs space-y-1">
      <div className="text-neutral-300">
        Pre-market gain {label} <span className="text-neutral-500">· n={bucket.n.toLocaleString("en-US")}</span>
      </div>
      {SERIES.map((s) => (
        <div key={s.key} className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} />
          <span className="font-semibold text-neutral-100 tabular-nums">{pct(bucket[s.key])}</span>
          <span className="text-neutral-400">{s.name.toLowerCase()}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Share of gappers whose regular-session high reached +20% / +50% above the 9:30 open, by how
 * far they were up pre-market. The same numbers are in the table below the chart.
 */
export function RunnerShareChart({
  byPmHigh,
  byPmLast,
  baseline,
}: {
  byPmHigh: RunnerBucket[];
  byPmLast: RunnerBucket[];
  baseline: RunnerBucket;
}) {
  const [by, setBy] = useState<BucketBy>("high");
  const data = by === "high" ? byPmHigh : byPmLast;
  const lastIndex = data.length - 1;
  // One scale for both views, so switching the bucketing does not rescale the bars.
  const top = Math.max(0.1, ...[...byPmHigh, ...byPmLast].flatMap((d) => [d.shareHod20 ?? 0, d.shareHod50 ?? 0]));
  const yMax = Math.ceil((top + 0.04) * 10) / 10;
  const ticks = Array.from({ length: Math.round(yMax * 10) + 1 }, (_, i) => i / 10);

  return (
    <figure className="space-y-2 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-300">
          {SERIES.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1 text-xs">
          <span className="text-neutral-500 mr-1">Bucket by</span>
          {(
            [
              ["high", "pre-market high"],
              ["last", "last pre-market price"],
            ] as const
          ).map(([value, text]) => (
            <button
              key={value}
              type="button"
              onClick={() => setBy(value)}
              aria-pressed={by === value}
              className={`rounded border px-2 py-1 ${
                by === value
                  ? "border-sky-500/60 bg-sky-500/10 text-sky-200"
                  : "border-neutral-800 text-neutral-400 hover:text-neutral-200"
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 18, right: 8, bottom: 0, left: -12 }} barGap={2} barCategoryGap="30%">
            <CartesianGrid stroke="#262626" vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fill: INK_SECONDARY, fontSize: 11 }}
              axisLine={{ stroke: "#404040" }}
              tickLine={false}
              interval={0}
            />
            <YAxis
              domain={[0, yMax]}
              ticks={ticks}
              tick={{ fill: "#737373", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => `${Math.round(v * 100)}%`}
            />
            <Tooltip cursor={{ fill: "#ffffff10" }} content={<ChartTooltip />} />
            {SERIES.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                {/* Label only the last bucket (the pre-market doubles): the one the claim is about. */}
                <LabelList
                  dataKey={s.key}
                  content={({ x, y, width, value, index }) =>
                    index === lastIndex && typeof value === "number" ? (
                      <text
                        x={Number(x) + Number(width) / 2}
                        y={Number(y) - 6}
                        textAnchor="middle"
                        fill={INK}
                        fontSize={11}
                        fontWeight={600}
                      >
                        {pct(value)}
                      </text>
                    ) : null
                  }
                />
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="text-xs text-neutral-500">
        Share of gappers in each bucket whose regular-session high reached the level, measured from the 9:30 open.
        Bucketed by the {by === "high" ? "pre-market high" : "last pre-market price"} vs the prior close. All gappers in
        the sample (n={baseline.n.toLocaleString("en-US")}): {pct(baseline.shareHod20)} reached +20% and{" "}
        {pct(baseline.shareHod50)} reached +50%.
      </figcaption>
    </figure>
  );
}
