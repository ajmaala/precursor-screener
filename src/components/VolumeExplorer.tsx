"use client";

import { useMemo, useState } from "react";
import type { Bar } from "@/types/market";
import { formatShareVolume } from "@/lib/format";
import { PriceChart, type InsiderMarker } from "./PriceChart";

const RANGES = [
  { label: "1M", days: 21 },
  { label: "3M", days: 63 },
  { label: "6M", days: 126 },
  { label: "1Y", days: 252 },
  { label: "5Y", days: 1260 },
  { label: "Max", days: Infinity },
];

export function VolumeExplorer({
  bars,
  insiderMarkers,
}: {
  bars: Bar[];
  insiderMarkers?: InsiderMarker[];
}) {
  const [rangeIdx, setRangeIdx] = useState(3); // default 1Y

  const windowBars = useMemo(() => {
    const days = RANGES[rangeIdx].days;
    return days === Infinity ? bars : bars.slice(Math.max(0, bars.length - days));
  }, [bars, rangeIdx]);

  const stats = useMemo(() => {
    if (windowBars.length === 0) return null;
    const volumes = windowBars.map((b) => b.volume);
    const avgVolume = volumes.reduce((sum, v) => sum + v, 0) / volumes.length;
    const latest = windowBars[windowBars.length - 1];
    const high = Math.max(...windowBars.map((b) => b.high));
    const low = Math.min(...windowBars.map((b) => b.low));
    return { avgVolume, latest, high, low };
  }, [windowBars]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-neutral-300">Price &amp; volume history</h2>
        <select
          value={rangeIdx}
          onChange={(e) => setRangeIdx(Number(e.target.value))}
          className="bg-neutral-900 border border-neutral-700 rounded text-xs px-2 py-1 text-neutral-300"
        >
          {RANGES.map((r, i) => (
            <option key={r.label} value={i}>
              {r.label}
            </option>
          ))}
        </select>
      </div>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <Stat label="Avg daily volume" value={formatShareVolume(stats.avgVolume) + " shares"} />
          <Stat
            label={`Volume (${stats.latest.date})`}
            value={formatShareVolume(stats.latest.volume) + " shares"}
          />
          <Stat label="Period high" value={`$${stats.high.toFixed(2)}`} />
          <Stat label="Period low" value={`$${stats.low.toFixed(2)}`} />
        </div>
      )}

      <PriceChart bars={windowBars} insiderMarkers={insiderMarkers} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-neutral-800 rounded p-2">
      <div className="text-[10px] text-neutral-500 uppercase tracking-wide">{label}</div>
      <div className="font-medium tabular-nums">{value}</div>
    </div>
  );
}
