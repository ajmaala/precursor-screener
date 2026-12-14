"use client";

import Link from "next/link";
import { Fragment, Suspense, use, useMemo, useState } from "react";
import type { Quartiles, TargetKey } from "@/lib/study/gapper-odds";
import type { CandidateRow, NewsRead, Phase } from "@/lib/study/gapper-live";
import { clockAfterOpen, compact, easternDateTime, pct, price, signedPct } from "./format";
import { oddsTone, ONE_DAY_SHARE, TONE_TEXT, type Grade } from "./verdicts";

/**
 * The candidates table: one row per pre-market gapper, the model's odds next to the base
 * rates, and (once the session is in the feed) what the stock has done since 9:30. Click a
 * row for the similar past gappers behind its numbers. News cells arrive as promises, so the
 * odds show at once and each headline read fills in when its lookup finishes.
 */

export interface BaseLine {
  n: number;
  targets: Record<TargetKey, number>;
  high: Quartiles;
  low: Quartiles;
  minutesToHigh: Quartiles;
  highInFirst30: number;
}

const PROBS: { key: TargetKey; label: string; title: string }[] = [
  { key: "high20", label: "High ≥ +20%", title: "Share of similar past gappers whose regular-session high was at least 20% above the 9:30 open" },
  { key: "high50", label: "High ≥ +50%", title: "Share whose regular-session high was at least 50% above the 9:30 open" },
  { key: "closeUp", label: "Close > open", title: "Share that closed above the 9:30 open" },
  { key: "low20", label: "Low ≤ −20%", title: "Share whose regular-session low was 20% or more below the 9:30 open" },
];

type SortKey = "gap" | "pmVolume" | TargetKey | "high" | "low" | "since";

const NEWS_STYLE: Record<string, string> = {
  "Unexplained move": "text-red-400",
  "Bullish news": "text-emerald-400",
  "Bearish news": "text-red-400",
  "Mixed news": "text-amber-300",
  "No clear catalyst": "text-neutral-300",
  "No recent news": "text-neutral-400",
};

function sortValue(r: CandidateRow, key: SortKey): number {
  if (key === "gap") return r.gapPct;
  if (key === "pmVolume") return r.pmVolume;
  if (key === "since") return r.since ? r.since.lastPct : -Infinity;
  if (!r.odds) return -Infinity;
  if (key === "high") return r.odds.high.p50;
  if (key === "low") return r.odds.low.p50;
  return r.odds.p[key];
}

function Signed({ v, digits = 1 }: { v: number; digits?: number }) {
  const cls = v > 0 ? "text-emerald-400" : v < 0 ? "text-red-400" : "text-neutral-400";
  return <span className={cls}>{signedPct(v, digits)}</span>;
}

function Range({ q }: { q: Quartiles }) {
  return (
    <>
      <div className="text-neutral-200">{signedPct(q.p50, 0)}</div>
      <div className="text-[10px] text-neutral-500 whitespace-nowrap">
        {signedPct(q.p25, 0)} to {signedPct(q.p75, 0)}
      </div>
    </>
  );
}

function NewsBody({ promise }: { promise: Promise<NewsRead> }) {
  const n = use(promise);
  if (n.status === "failed") return <span className="text-neutral-600">News lookup failed</span>;
  return (
    <div className="max-w-[22rem]">
      <div className={`font-semibold ${NEWS_STYLE[n.label ?? ""] ?? "text-neutral-300"}`}>
        {n.label}
        {n.label === "Unexplained move" && <span className="ml-1 font-normal text-[10px] uppercase text-red-400/80">no headline or filing explains it</span>}
      </div>
      {n.warnings.length > 0 && <div className="text-[10px] text-amber-400">Flags: {n.warnings.join(", ")}</div>}
      {n.headline ? (
        <>
          {n.headline.url ? (
            <a
              href={n.headline.url}
              target="_blank"
              rel="noreferrer"
              className={`line-clamp-2 hover:underline ${n.headline.fresh ? "text-neutral-300" : "text-neutral-500"}`}
              title={n.headline.headline}
            >
              {n.headline.headline}
            </a>
          ) : (
            <span className={`line-clamp-2 ${n.headline.fresh ? "text-neutral-300" : "text-neutral-500"}`}>{n.headline.headline}</span>
          )}
          <div className="text-[10px] text-neutral-500">
            {easternDateTime(n.headline.publishedAt)} ET · {n.headline.source}
            {!n.headline.fresh && <span className="text-amber-500/80"> · older than 30 hours</span>}
          </div>
        </>
      ) : (
        <div className="text-[10px] text-neutral-500">
          No headline found in any source.
          {n.found === 0 && <span className="text-amber-500/80"> Nothing came back at all, so the lookups themselves may have failed.</span>}
        </div>
      )}
    </div>
  );
}

function NewsCell({ promise }: { promise: Promise<NewsRead> | undefined }) {
  if (!promise) {
    return (
      <span className="text-neutral-600" title="Headlines are read for the top 12 by pre-market gain only (each read queries six or more sources)">
        not checked
      </span>
    );
  }
  return (
    <Suspense fallback={<span className="text-neutral-600">reading headlines…</span>}>
      <NewsBody promise={promise} />
    </Suspense>
  );
}

function Detail({ row, base }: { row: CandidateRow; base: BaseLine }) {
  const o = row.odds;
  if (!o) return <p className="text-xs text-neutral-500">No odds: the gapper history has not been built.</p>;
  return (
    <div className="flex flex-wrap gap-x-10 gap-y-3 text-xs">
      <div className="space-y-1 max-w-md">
        <div className="uppercase tracking-wide text-neutral-500 text-[11px]">What the {o.k} most similar past gappers did</div>
        <ul className="text-neutral-300 space-y-0.5">
          {PROBS.map((p) => (
            <li key={p.key}>
              {p.label}: <span className="text-neutral-100 font-semibold">{o.hits[p.key]}</span> of {o.k} ({pct(o.hits[p.key] / o.k)});
              shown as {pct(o.p[p.key])} after shrinking toward the {pct(base.targets[p.key])} base rate
            </li>
          ))}
          <li>
            Close from the open: median {signedPct(o.close.p50)}, middle half {signedPct(o.close.p25)} to {signedPct(o.close.p75)}
          </li>
          <li>
            High of the day: median {clockAfterOpen(o.minutesToHigh.p50)} ET, middle half {clockAfterOpen(o.minutesToHigh.p25)} to{" "}
            {clockAfterOpen(o.minutesToHigh.p75)} ET; {pct(o.highInFirst30)} had it inside the first 30 minutes
          </li>
        </ul>
        {o.distancePercentile >= 0.95 && (
          <p className="text-amber-400">
            Unusual setup: its nearest matches are further away than for {pct(o.distancePercentile)} of past gappers, so they resemble
            it less than usual.
          </p>
        )}
        {o.topSession && o.topSession.count >= ONE_DAY_SHARE * o.k && (
          <p className="text-amber-400">
            {`${o.topSession.count} of the ${o.k} matches are from one day (${o.topSession.date}). Stocks that gap on the same day share that day's market, so count them as fewer independent cases.`}
          </p>
        )}
      </div>
      <div>
        <div className="uppercase tracking-wide text-neutral-500 text-[11px] mb-1">Closest {o.neighbours.length} (all from the open)</div>
        <table className="tabular-nums">
          <thead>
            <tr className="text-neutral-500 text-left">
              <th className="font-normal pr-3">Date</th>
              <th className="font-normal pr-3">Ticker</th>
              <th className="font-normal pr-3 text-right">Gap</th>
              <th className="font-normal pr-3 text-right">Price</th>
              <th className="font-normal pr-3 text-right">High</th>
              <th className="font-normal pr-3 text-right">Low</th>
              <th className="font-normal pr-3 text-right">Close</th>
              <th className="font-normal text-right">High at (ET)</th>
            </tr>
          </thead>
          <tbody>
            {o.neighbours.map((n) => (
              <tr key={`${n.date}-${n.symbol}`} className="border-t border-neutral-900">
                <td className="py-0.5 pr-3 text-neutral-400">{n.date}</td>
                <td className="py-0.5 pr-3">
                  <Link href={`/ticker/${encodeURIComponent(n.symbol)}`} className="text-white hover:underline font-semibold">
                    {n.symbol}
                  </Link>
                </td>
                <td className="py-0.5 pr-3 text-right text-neutral-300">{signedPct(n.gapPct, 0)}</td>
                <td className="py-0.5 pr-3 text-right text-neutral-400">{price(n.price)}</td>
                <td className="py-0.5 pr-3 text-right text-emerald-400">{signedPct(n.highPct, 0)}</td>
                <td className="py-0.5 pr-3 text-right text-red-400">{signedPct(n.lowPct, 0)}</td>
                <td className="py-0.5 pr-3 text-right">
                  <Signed v={n.closePct} digits={0} />
                </td>
                <td className="py-0.5 text-right text-neutral-400">{clockAfterOpen(n.minutesToHigh)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CandidatesTable({
  rows,
  news,
  base,
  grades,
  phase,
  showSince,
}: {
  rows: CandidateRow[];
  news: Record<string, Promise<NewsRead>>;
  base: BaseLine | null;
  grades: Record<TargetKey, Grade>;
  phase: Phase;
  showSince: boolean;
}) {
  const [sortKey, setSortKey] = useState<SortKey>("gap");
  const [desc, setDesc] = useState(true);
  const [open, setOpen] = useState<string | null>(null);

  const sorted = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      const cmp = sortValue(a, sortKey) - sortValue(b, sortKey);
      return desc ? -cmp : cmp;
    });
    return out;
  }, [rows, sortKey, desc]);

  function header(key: SortKey, label: string, title?: string, note?: React.ReactNode) {
    const active = sortKey === key;
    return (
      <th className="py-2 pr-4 align-bottom whitespace-nowrap font-normal" title={title}>
        <button
          type="button"
          onClick={() => {
            if (active) setDesc(!desc);
            else {
              setSortKey(key);
              setDesc(true);
            }
          }}
          className={`uppercase tracking-wide hover:text-neutral-200 ${active ? "text-neutral-200" : ""}`}
        >
          {label}
          {active ? (desc ? " ↓" : " ↑") : ""}
        </button>
        {note}
      </th>
    );
  }

  const gradeNote = (key: TargetKey) =>
    grades[key] === "none" ? (
      <div className="text-[10px] normal-case text-amber-500" title="On sessions the model never saw, this number did no better than quoting the base rate">
        no skill in the test
      </div>
    ) : grades[key] === "weak" ? (
      <div className="text-[10px] normal-case text-amber-500/80" title="Only a small edge over the base rate on sessions the model never saw">
        weak in the test
      </div>
    ) : grades[key] === "untested" ? (
      <div className="text-[10px] normal-case text-amber-500/80">not tested yet</div>
    ) : null;

  const columns = 13 + (showSince ? 4 : 0);
  const lastLabel = phase === "closed" ? "Close vs open" : "Now vs open";

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 text-[11px]">
            <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal">Ticker</th>
            {header("gap", "Pre-mkt gap", "Last pre-market price vs the prior close. Before the open it stands in for the 9:30 open.")}
            <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal whitespace-nowrap" title="Pre-market high vs the prior close, and how far the last price sits below that high">
              PM high
            </th>
            {header("pmVolume", "PM volume", "Pre-market shares, and as a multiple of the average daily volume (20-day estimate)")}
            <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal" title="Float from TradingView (today's value)">
              Float
            </th>
            {PROBS.map((p) => (
              <Fragment key={p.key}>{header(p.key, p.label, p.title, gradeNote(p.key))}</Fragment>
            ))}
            {header("high", "Typical high", "Median high from the 9:30 open among similar past gappers, with the 25th to 75th percentile")}
            {header("low", "Typical low", "Median low from the 9:30 open among similar past gappers, with the 25th to 75th percentile")}
            <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal whitespace-nowrap" title="Median time of the regular-session high among similar past gappers">
              High by (ET)
            </th>
            {showSince && (
              <>
                <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal whitespace-nowrap border-l border-neutral-800 pl-4" title="The actual 9:30 open">
                  9:30 open
                </th>
                {header("since", lastLabel, "Actual move from the 9:30 open (delayed about 15 minutes)")}
                <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal whitespace-nowrap">High vs open</th>
                <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal whitespace-nowrap">Low vs open</th>
              </>
            )}
            <th className="py-2 pr-4 align-bottom uppercase tracking-wide font-normal">News read</th>
          </tr>
        </thead>
        <tbody>
          {base && (
            <tr className="border-b border-neutral-800 bg-neutral-900/50 text-neutral-400 tabular-nums">
              <td className="py-2 pr-4" colSpan={5}>
                <span className="text-neutral-200 font-semibold">Typical gapper</span>
                <span className="text-xs"> · base rates, all {base.n.toLocaleString("en-US")} past gappers</span>
              </td>
              {PROBS.map((p) => (
                <td key={p.key} className="py-2 pr-4 text-neutral-200 font-semibold">
                  {pct(base.targets[p.key])}
                </td>
              ))}
              <td className="py-2 pr-4">
                <Range q={base.high} />
              </td>
              <td className="py-2 pr-4">
                <Range q={base.low} />
              </td>
              <td className="py-2 pr-4">
                <div className="text-neutral-200">{clockAfterOpen(base.minutesToHigh.p50)}</div>
                <div className="text-[10px] text-neutral-500 whitespace-nowrap">{pct(base.highInFirst30)} in first 30 min</div>
              </td>
              {showSince && <td className="py-2 pr-4 border-l border-neutral-800" colSpan={4} />}
              <td className="py-2 pr-4" />
            </tr>
          )}
          {sorted.map((r) => {
            const o = r.odds;
            const expanded = open === r.symbol;
            return (
              <Fragment key={r.symbol}>
                <tr
                  className="border-b border-neutral-900 hover:bg-neutral-900/60 align-top tabular-nums cursor-pointer"
                  onClick={() => setOpen(expanded ? null : r.symbol)}
                >
                  <td className="py-2 pr-4">
                    <span className="text-neutral-600 mr-1">{expanded ? "▾" : "▸"}</span>
                    <Link
                      href={`/ticker/${encodeURIComponent(r.symbol)}`}
                      className="text-white hover:underline font-semibold"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {r.symbol}
                    </Link>
                    <div className="text-[10px] text-neutral-500 max-w-[10rem] truncate" title={`${r.name} · ${r.sector}`}>
                      {r.sector}
                    </div>
                  </td>
                  <td className="py-2 pr-4">
                    <div className="text-emerald-400 font-semibold">{signedPct(r.gapPct)}</div>
                    <div className="text-[10px] text-neutral-500">{price(r.pmPrice)}</div>
                  </td>
                  <td className="py-2 pr-4">
                    <div className="text-neutral-300">{signedPct(r.pmHighPct, 0)}</div>
                    <div className="text-[10px] text-neutral-500 whitespace-nowrap">
                      {r.pmFadePct > -0.005 ? "last at the high" : `last ${signedPct(r.pmFadePct, 0)} off it`}
                    </div>
                  </td>
                  <td className="py-2 pr-4">
                    <div className="text-neutral-300">{compact(r.pmVolume)}</div>
                    <div className="text-[10px] text-neutral-500 whitespace-nowrap">
                      {r.pmVolumeMultiple !== null
                        ? `${r.pmVolumeMultiple >= 10 ? r.pmVolumeMultiple.toFixed(0) : r.pmVolumeMultiple >= 0.1 ? r.pmVolumeMultiple.toFixed(1) : r.pmVolumeMultiple.toFixed(2)}× avg day`
                        : "no average"}
                    </div>
                  </td>
                  <td className="py-2 pr-4">
                    <div className="text-neutral-300">{compact(r.floatShares)}</div>
                    {r.floatShares !== null && r.floatShares > 0 && (
                      <div className="text-[10px] text-neutral-500 whitespace-nowrap" title="Pre-market volume relative to the float">
                        {r.pmVolume / r.floatShares >= 1
                          ? `traded ${(r.pmVolume / r.floatShares).toFixed(1)}× pre-mkt`
                          : `${pct(r.pmVolume / r.floatShares)} traded pre-mkt`}
                      </div>
                    )}
                  </td>
                  {PROBS.map((p) => {
                    if (!o || !base) {
                      return (
                        <td key={p.key} className="py-2 pr-4 text-neutral-600">
                          –
                        </td>
                      );
                    }
                    const grade = grades[p.key];
                    const dim = grade === "none" || grade === "untested";
                    const tone = oddsTone(p.key, o.hits[p.key], o.k, base.targets[p.key], grade);
                    return (
                      <td key={p.key} className="py-2 pr-4" title={`${o.hits[p.key]} of the ${o.k} most similar past gappers; base rate ${pct(base.targets[p.key])}`}>
                        <div className={`font-semibold ${dim ? "text-neutral-500" : TONE_TEXT[tone]}`}>{pct(o.p[p.key])}</div>
                        <div className="text-[10px] text-neutral-600">
                          {o.hits[p.key]}/{o.k}
                        </div>
                      </td>
                    );
                  })}
                  <td className="py-2 pr-4">{o ? <Range q={o.high} /> : <span className="text-neutral-600">–</span>}</td>
                  <td className="py-2 pr-4">{o ? <Range q={o.low} /> : <span className="text-neutral-600">–</span>}</td>
                  <td className="py-2 pr-4">
                    {o ? (
                      <>
                        <div className="text-neutral-200">{clockAfterOpen(o.minutesToHigh.p50)}</div>
                        <div className="text-[10px] text-neutral-500 whitespace-nowrap">{pct(o.highInFirst30)} in first 30 min</div>
                      </>
                    ) : (
                      <span className="text-neutral-600">–</span>
                    )}
                  </td>
                  {showSince &&
                    (r.since ? (
                      <>
                        <td className="py-2 pr-4 border-l border-neutral-800 pl-4">
                          <div className="text-neutral-300">{price(r.since.open)}</div>
                          <div className="text-[10px] text-neutral-500 whitespace-nowrap">
                            gap {signedPct(r.since.openGapPct, 0)}
                            {r.since.openVsPmLastPct !== null && ` · ${signedPct(r.since.openVsPmLastPct)} vs PM last`}
                          </div>
                        </td>
                        <td className="py-2 pr-4 font-semibold">
                          <Signed v={r.since.lastPct} />
                        </td>
                        <td className="py-2 pr-4">
                          <div className="text-emerald-400">{signedPct(r.since.highPct)}</div>
                          {r.since.highPct >= 0.2 && (
                            <div className="text-[10px] text-emerald-400/80">reached {r.since.highPct >= 0.5 ? "+50%" : "+20%"}</div>
                          )}
                        </td>
                        <td className="py-2 pr-4">
                          <div className="text-red-400">{signedPct(r.since.lowPct)}</div>
                          {r.since.lowPct <= -0.2 && <div className="text-[10px] text-red-400/80">hit −20%</div>}
                        </td>
                      </>
                    ) : (
                      <td className="py-2 pr-4 border-l border-neutral-800 pl-4 text-neutral-600" colSpan={4}>
                        not in the delayed feed yet
                      </td>
                    ))}
                  <td className="py-2 pr-4 text-xs" onClick={(e) => e.stopPropagation()}>
                    <NewsCell promise={news[r.symbol]} />
                  </td>
                </tr>
                {expanded && base && (
                  <tr className="border-b border-neutral-900 bg-neutral-950">
                    <td colSpan={columns} className="px-4 py-3">
                      <Detail row={r} base={base} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
