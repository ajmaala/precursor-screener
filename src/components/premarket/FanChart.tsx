"use client";

import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface FanPoint {
  label: string; // "09:35" …
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/** Fan chart of % from the 09:30 open: p10–p90 and p25–p75 bands with the median line. */
export function FanChart({ data }: { data: FanPoint[] }) {
  const rows = [
    { label: "09:30", band90: [0, 0], band50: [0, 0], p50: 0 },
    ...data.map((d) => ({
      label: d.label,
      band90: [d.p10 * 100, d.p90 * 100],
      band50: [d.p25 * 100, d.p75 * 100],
      p50: d.p50 * 100,
    })),
  ];
  return (
    <div className="h-72 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
          <CartesianGrid stroke="#262626" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: "#a3a3a3", fontSize: 11 }} axisLine={{ stroke: "#404040" }} tickLine={false} />
          <YAxis
            tick={{ fill: "#737373", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}%`}
          />
          <ReferenceLine y={0} stroke="#525252" strokeDasharray="3 3" />
          <Tooltip
            contentStyle={{ background: "#171717", border: "1px solid #404040", fontSize: 12 }}
            labelStyle={{ color: "#e5e5e5" }}
            formatter={(value, name) => {
              const fmt = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(1)}%`;
              const label = name === "band90" ? "p10–p90" : name === "band50" ? "p25–p75" : "median";
              return [Array.isArray(value) ? `${fmt(Number(value[0]))} to ${fmt(Number(value[1]))}` : fmt(Number(value)), label];
            }}
          />
          <Area dataKey="band90" stroke="none" fill="#38bdf8" fillOpacity={0.12} isAnimationActive={false} />
          <Area dataKey="band50" stroke="none" fill="#38bdf8" fillOpacity={0.28} isAnimationActive={false} />
          <Line dataKey="p50" stroke="#e5e5e5" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
