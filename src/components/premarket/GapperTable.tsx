"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { GapperTableRow } from "@/lib/study/premarket-types";

type SortKey =
  | "date"
  | "symbol"
  | "gapPct"
  | "pmHighPct"
  | "hodFromClosePct"
  | "hodFromOpenPct"
  | "minutesToHod"
  | "lowFromOpenPct"
  | "closeVsOpenPct";

const PAGE = 150;

function etTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: "America/Toronto",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function etDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Toronto",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function Pct({ v, digits = 1 }: { v: number; digits?: number }) {
  const cls = v > 0 ? "text-emerald-400" : v < 0 ? "text-red-400" : "text-neutral-400";
  return (
    <span className={cls}>
      {v > 0 ? "+" : ""}
      {(v * 100).toFixed(digits)}%
    </span>
  );
}

export function GapperTable({ rows }: { rows: GapperTableRow[] }) {
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [desc, setDesc] = useState(true);
  const [limit, setLimit] = useState(PAGE);

  const sorted = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      let cmp: number;
      if (sortKey === "date") cmp = a.date.localeCompare(b.date) || a.gapPct - b.gapPct;
      else if (sortKey === "symbol") cmp = a.symbol.localeCompare(b.symbol);
      else cmp = a[sortKey] - b[sortKey];
      return desc ? -cmp : cmp;
    });
    return out;
  }, [rows, sortKey, desc]);

  function header(key: SortKey, label: string, title?: string) {
    const active = sortKey === key;
    return (
      <th className="py-2 pr-4 whitespace-nowrap" title={title}>
        <button
          type="button"
          onClick={() => {
            if (active) setDesc(!desc);
            else {
              setSortKey(key);
              setDesc(key !== "symbol");
            }
          }}
          className={`uppercase tracking-wide hover:text-neutral-200 ${active ? "text-neutral-200" : ""}`}
        >
          {label}
          {active ? (desc ? " ↓" : " ↑") : ""}
        </button>
      </th>
    );
  }

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="text-left text-neutral-500 border-b border-neutral-800 text-xs">
              {header("date", "Date")}
              {header("symbol", "Ticker")}
              <th className="py-2 pr-4 uppercase tracking-wide">Catalyst headline</th>
              {header("gapPct", "Gap @ open", "09:30 open vs prior close")}
              {header("pmHighPct", "PM high", "Pre-market high vs prior close")}
              {header("hodFromClosePct", "HOD", "Regular-session high vs prior close")}
              {header("hodFromOpenPct", "HOD vs open", "Regular-session high vs the open")}
              <th className="py-2 pr-4 uppercase tracking-wide whitespace-nowrap">HOD time ET</th>
              {header("minutesToHod", "Min to HOD", "Minutes from 09:30 to the regular-session high")}
              {header("lowFromOpenPct", "Low vs open", "Regular-session low vs the open (worst drawdown)")}
              {header("closeVsOpenPct", "Close vs open")}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, limit).map((r) => (
              <tr key={`${r.date}-${r.symbol}`} className="border-b border-neutral-900 hover:bg-neutral-900/60 align-top">
                <td className="py-2 pr-4 text-neutral-400 tabular-nums whitespace-nowrap">{r.date}</td>
                <td className="py-2 pr-4">
                  <Link
                    href={`/ticker/${encodeURIComponent(r.symbol)}`}
                    className="text-white hover:underline font-semibold"
                  >
                    {r.symbol}
                  </Link>
                  <div className="text-[10px] text-neutral-500 max-w-[9rem] truncate" title={`${r.companyName} · ${r.sector}`}>
                    {r.sector}
                  </div>
                </td>
                <td className="py-2 pr-4 max-w-[26rem]">
                  {r.hasNews ? (
                    <>
                      <a
                        href={r.headlineUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-neutral-300 hover:underline line-clamp-2"
                        title={r.headline}
                      >
                        {r.headline}
                      </a>
                      <div className="text-[10px] text-neutral-500">
                        {etDateTime(r.headlineTime)} ET
                        {r.tags.length > 0 && <span className="text-sky-400/80"> · {r.tags.join(", ")}</span>}
                        {r.newsCount > 1 && <span> · {r.newsCount} headlines</span>}
                      </div>
                    </>
                  ) : (
                    <span className="text-neutral-600">No matched overnight news</span>
                  )}
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.gapPct} />
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.pmHighPct} />
                  <div className="text-[10px] text-neutral-500">{etTime(r.pmHighTime)}</div>
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.hodFromClosePct} />
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.hodFromOpenPct} />
                </td>
                <td className="py-2 pr-4 tabular-nums text-neutral-300">{etTime(r.hodTime)}</td>
                <td className="py-2 pr-4 tabular-nums text-neutral-300">
                  {r.minutesToHod}
                  {r.hodInPremarket && (
                    <span
                      className="ml-1 rounded bg-violet-500/15 px-1 text-[10px] text-violet-300"
                      title="The pre-market high was above the regular-session high"
                    >
                      PM high
                    </span>
                  )}
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.lowFromOpenPct} />
                </td>
                <td className="py-2 pr-4 tabular-nums">
                  <Pct v={r.closeVsOpenPct} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > limit && (
        <button
          type="button"
          onClick={() => setLimit(limit + PAGE * 4)}
          className="text-xs text-neutral-400 hover:text-neutral-200"
        >
          Show more ({sorted.length - limit} hidden)
        </button>
      )}
    </div>
  );
}
