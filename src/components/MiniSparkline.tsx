"use client";

import { useMemo, useState } from "react";
import { LineChart, Line, YAxis, ResponsiveContainer } from "recharts";
import type { Bar } from "@/types/market";

const RANGES = [
  { label: "1M", days: 21 },
  { label: "3M", days: 63 },
  { label: "6M", days: 126 },
  { label: "1Y", days: 252 },
];

type SentimentKey = "sp500" | "gold" | "silver" | "oil";

/**
 * Generic, direction-based market relationships — not a specific explanation of *why* today's
 * move happened, and not a prediction of what comes next. Deterministic template text, no LLM
 * call, so it's free and consistent. General enough to usually be defensible, but real markets
 * often move for more than one reason at once — this is a starting mental model, not the whole
 * story.
 */
const SENTIMENT_TEXT: Record<SentimentKey, { up: string; down: string }> = {
  sp500: {
    up: "Broad market risk appetite looks strong — investors are favoring stocks over safer assets.",
    down: "Broad market risk appetite looks weak — investors may be pulling back from stocks.",
  },
  gold: {
    up: "Gold often rises on safe-haven demand — inflation worries, geopolitical risk, or a weaker dollar.",
    down: "Gold falling can signal reduced safe-haven demand, a stronger dollar, or rising real interest rates.",
  },
  silver: {
    up: "Silver tracks gold but is also an industrial metal — a rise can reflect safe-haven demand and/or industrial optimism.",
    down: "Silver falling can reflect reduced safe-haven demand or weaker industrial-demand expectations.",
  },
  oil: {
    up: "Rising oil often reflects stronger expected demand, supply constraints, or geopolitical risk — and adds inflation pressure.",
    down: "Falling oil can reflect weaker expected demand/growth, oversupply, or easing geopolitical risk.",
  },
};

export function MiniSparkline({
  label,
  bars,
  sentimentKey,
}: {
  label: string;
  bars: Bar[];
  sentimentKey?: SentimentKey;
}) {
  const [rangeIdx, setRangeIdx] = useState(1); // default 3M

  const windowBars = useMemo(() => {
    const days = RANGES[rangeIdx].days;
    return bars.slice(Math.max(0, bars.length - days));
  }, [bars, rangeIdx]);

  if (windowBars.length < 2) {
    return (
      <div className="border border-neutral-800 rounded p-4 text-xs text-neutral-600">
        {label}: unavailable
      </div>
    );
  }

  const last = windowBars[windowBars.length - 1];
  const first = windowBars[0];
  const periodChangePct = last.close / first.close - 1;
  const dayChangePct = last.close / windowBars[windowBars.length - 2].close - 1;
  const dayUp = dayChangePct >= 0;
  const color = dayUp ? "#34d399" : "#f87171";
  const sentiment = sentimentKey ? SENTIMENT_TEXT[sentimentKey][periodChangePct >= 0 ? "up" : "down"] : null;

  return (
    <div className="border border-neutral-800 rounded p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium">{label}</span>
        <select
          value={rangeIdx}
          onChange={(e) => setRangeIdx(Number(e.target.value))}
          className="bg-neutral-900 border border-neutral-700 rounded text-[10px] px-1.5 py-0.5 text-neutral-300"
        >
          {RANGES.map((r, i) => (
            <option key={r.label} value={i}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-baseline gap-2 mt-1">
        <span className="text-2xl font-semibold tabular-nums">${last.close.toFixed(2)}</span>
        <span className={`text-sm font-medium tabular-nums ${dayUp ? "text-emerald-400" : "text-red-400"}`}>
          {dayUp ? "+" : ""}
          {(dayChangePct * 100).toFixed(1)}%
        </span>
      </div>
      <div className="h-24 mt-2">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={windowBars} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
            <YAxis domain={["auto", "auto"]} hide />
            <Line type="monotone" dataKey="close" stroke={color} dot={false} strokeWidth={1.5} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="text-[10px] text-neutral-600 mt-1">
        {periodChangePct >= 0 ? "+" : ""}
        {(periodChangePct * 100).toFixed(1)}% over {RANGES[rangeIdx].label}
      </div>
      {sentiment && <p className="text-[11px] text-neutral-500 mt-2 leading-snug">{sentiment}</p>}
    </div>
  );
}
