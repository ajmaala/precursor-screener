"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface TimeBucketDatum {
  label: string;
  count: number;
  pct: number;
}

/** Histogram of when the high of day was set (pre-market bar drawn in a separate colour). */
export function TimeToHodChart({ data }: { data: TimeBucketDatum[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <CartesianGrid stroke="#262626" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: "#a3a3a3", fontSize: 11 }}
            axisLine={{ stroke: "#404040" }}
            tickLine={false}
            interval={0}
          />
          <YAxis
            tick={{ fill: "#737373", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: number) => `${Math.round(v * 100)}%`}
          />
          <Tooltip
            cursor={{ fill: "#ffffff10" }}
            contentStyle={{ background: "#171717", border: "1px solid #404040", fontSize: 12 }}
            labelStyle={{ color: "#e5e5e5" }}
            formatter={(value, _name, item) => {
              const d = item.payload as TimeBucketDatum;
              return [`${(Number(value) * 100).toFixed(1)}% (n=${d.count})`, "Share of gappers"];
            }}
          />
          <Bar dataKey="pct" isAnimationActive={false} radius={[3, 3, 0, 0]}>
            {data.map((d) => (
              <Cell key={d.label} fill={d.label.includes("pre-market") ? "#a78bfa" : "#38bdf8"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
