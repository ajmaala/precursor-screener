import Link from "next/link";
import { Suspense } from "react";
import { getTickerOdds, LIVE_RULE, loadOddsData, mayBeGapping, type SinceOpen } from "@/lib/study/gapper-live";
import type { BaseRates, Odds, TargetKey } from "@/lib/study/gapper-odds";
import { clock12AfterOpen, count, dayLabel, pct, price, signedPct } from "./format";
import { backtestSentences, gradesOf, oddsTone, ONE_DAY_SHARE, type Grade, type Tone } from "./verdicts";

/**
 * The odds model's read on ONE stock, for the "What the data says" panel on the ticker page.
 * Renders only when the stock is gapping (before the open: up 10%+ pre-market on 50k+ shares;
 * once the open is in the feed: opened 10%+ up): the four probabilities next to their base
 * rates, the typical high / low / close and time of the high, the most similar past gappers,
 * what the stock has done since 9:30, and how far the test says the odds can be trusted.
 *
 * Costs nothing for a stock with no pre-market move, and one cached scanner request otherwise.
 * It streams in after the rest of the panel, returns null when there is nothing to say, and
 * never throws.
 */

const ODDS: { key: TargetKey; label: string }[] = [
  { key: "high20", label: "Trades 20%+ above the open" },
  { key: "high50", label: "Trades 50%+ above the open" },
  { key: "closeUp", label: "Closes above the open" },
  { key: "low20", label: "Drops 20% below the open" },
];

const TONE_STYLE: Record<Tone, { text: string; bar: string }> = {
  good: { text: "text-emerald-400", bar: "bg-emerald-400" },
  bad: { text: "text-red-400", bar: "bg-red-400" },
  neutral: { text: "text-neutral-200", bar: "bg-neutral-400" },
};

interface MeterData {
  key: TargetKey;
  label: string;
  p: number;
  base: number;
  tone: Tone;
  grade: Grade;
  hits: number;
}

type View =
  | { kind: "note"; text: string }
  | {
      kind: "odds";
      odds: Odds;
      base: BaseRates;
      meters: MeterData[];
      when: string;
      since: SinceOpen | null;
      final: boolean;
      pmHighKnown: boolean;
      /** How good the odds are, from the backtest file; null when they have not been tested. */
      quality: string | null;
    };

/** Everything that can fail happens here, so the component below only lays data out. */
async function loadView(symbol: string): Promise<View | null> {
  try {
    const [read, data] = await Promise.all([getTickerOdds(symbol), loadOddsData()]);
    if (!read || !read.found || !data) return null;
    const odds = read.inputs?.odds ?? null;
    // A mover the history does not cover: say why there are no odds, or say nothing.
    if (!odds) return read.note ? { kind: "note", text: read.note } : null;

    const grades = gradesOf(data.backtest);
    const final = read.phase === "closed";
    const when =
      read.state.kind === "opened"
        ? final
          ? `${dayLabel(read.sessionDate)}, as of that day's 9:30 open.`
          : "As of today's 9:30 open. They do not update during the session."
        : read.phase === "open"
          ? "From the pre-market; the delayed feed has not reached the open yet."
          : `From the pre-market so far (quotes run about ${LIVE_RULE.delayMinutes} min late). They settle at 9:30.`;
    return {
      kind: "odds",
      odds,
      base: data.base,
      meters: ODDS.map((o) => ({
        key: o.key,
        label: o.label,
        p: odds.p[o.key],
        base: data.base.targets[o.key],
        tone: oddsTone(o.key, odds.hits[o.key], odds.k, data.base.targets[o.key], grades[o.key]),
        grade: grades[o.key],
        hits: odds.hits[o.key],
      })),
      when,
      since: read.since,
      final,
      pmHighKnown: read.pmHighKnown,
      quality: data.backtest ? backtestSentences(data.backtest, { brief: true, cautious: true }).join(" ") : null,
    };
  } catch (err) {
    console.error(`[ticker-odds] ${symbol}:`, err);
    return null;
  }
}

function Meter({ m, k }: { m: MeterData; k: number }) {
  const unproven = m.grade === "none" || m.grade === "untested";
  const style = unproven ? { text: "text-neutral-500", bar: "bg-neutral-600" } : TONE_STYLE[m.tone];
  return (
    <div title={`${m.hits} of the ${k} most similar past gappers; ${pct(m.base)} of all gappers`}>
      <div className="flex justify-between items-baseline text-xs gap-2">
        <span className="text-neutral-400">{m.label}</span>
        <span className="tabular-nums whitespace-nowrap">
          <span className={`text-base font-semibold ${style.text}`}>{pct(m.p)}</span>
          <span className="text-neutral-500"> vs {pct(m.base)} typical</span>
        </span>
      </div>
      <div className="relative h-1.5 rounded bg-neutral-800 mt-1">
        <div className={`h-full rounded ${style.bar}`} style={{ width: `${Math.min(100, Math.max(2, m.p * 100))}%` }} />
        <div className="absolute -top-0.5 h-2.5 w-px bg-neutral-200" style={{ left: `${Math.min(100, Math.max(0, m.base * 100))}%` }} />
      </div>
      {m.grade === "none" && (
        <div className="text-[10px] text-amber-500/90 mt-0.5">No better than the base rate when tested: read it as {pct(m.base)}.</div>
      )}
      {m.grade === "weak" && <div className="text-[10px] text-amber-500/80 mt-0.5">Only a small edge over the base rate when tested.</div>}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-xs uppercase tracking-wide text-neutral-500 mb-1">{children}</div>;
}

function MedianRow({ label, value, all, title, className }: { label: string; value: string; all: string; title: string; className?: string }) {
  return (
    <tr className="border-t border-neutral-900">
      <td className="py-1 pr-2 text-neutral-400">{label}</td>
      <td className={`py-1 text-right font-medium ${className ?? "text-neutral-100"}`} title={title}>
        {value}
      </td>
      <td className="py-1 pl-2 text-right text-neutral-500">{all}</td>
    </tr>
  );
}

async function TickerOddsBody({ symbol }: { symbol: string }) {
  const view = await loadView(symbol);
  if (!view) return null;
  if (view.kind === "note") return <p className="text-xs text-neutral-400">{view.text}</p>;

  const { odds, base, since, final } = view;
  const middle = (lo: string, hi: string) => `Middle half of the similar gappers: ${lo} to ${hi}`;
  const closeTone = odds.close.p50 > 0 ? "text-emerald-400" : odds.close.p50 < 0 ? "text-red-400" : "text-neutral-100";

  return (
    <div className="space-y-4">
      <div>
        <Label>Odds from the {odds.k} most similar past gappers</Label>
        <p className="text-[11px] leading-snug text-neutral-500 mb-2">
          {view.when} Matched on gap size, fade from the pre-market high, pre-market volume, price and float among {count(odds.n)} past
          gappers.
        </p>
        <div className="space-y-3">
          {view.meters.map((m) => (
            <Meter key={m.key} m={m} k={odds.k} />
          ))}
        </div>
        {!view.pmHighKnown && (
          <p className="text-[11px] text-amber-400 mt-2">The scanner had no pre-market high, so the last pre-market price stands in for it.</p>
        )}
        {odds.distancePercentile >= 0.95 && (
          <p className="text-[11px] text-amber-400 mt-2">Unusual setup: even its closest matches are not very close, so lean on the base rates.</p>
        )}
        {odds.topSession && odds.topSession.count >= ONE_DAY_SHARE * odds.k && (
          <p className="text-[11px] text-amber-400 mt-2">
            {`${odds.topSession.count} of the ${odds.k} matches are from one day (${odds.topSession.date}). Stocks that gap on the same day share that day's market, so count them as fewer cases.`}
          </p>
        )}
      </div>

      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="text-neutral-500">
            <th className="text-left font-normal pb-1">Median, from the 9:30 open</th>
            <th className="text-right font-normal pb-1">Similar ({odds.k})</th>
            <th className="text-right font-normal pb-1 pl-2">All gappers</th>
          </tr>
        </thead>
        <tbody>
          <MedianRow
            label="High of the day"
            value={signedPct(odds.high.p50)}
            all={signedPct(base.high.p50)}
            title={middle(signedPct(odds.high.p25), signedPct(odds.high.p75))}
            className="text-emerald-400"
          />
          <MedianRow
            label="Low of the day"
            value={signedPct(odds.low.p50)}
            all={signedPct(base.low.p50)}
            title={middle(signedPct(odds.low.p25), signedPct(odds.low.p75))}
            className="text-red-400"
          />
          <MedianRow
            label="Close"
            value={signedPct(odds.close.p50)}
            all={signedPct(base.close.p50)}
            title={middle(signedPct(odds.close.p25), signedPct(odds.close.p75))}
            className={closeTone}
          />
          <MedianRow
            label="Time of the high (ET)"
            value={clock12AfterOpen(odds.minutesToHigh.p50)}
            all={clock12AfterOpen(base.minutesToHigh.p50)}
            title={middle(`${clock12AfterOpen(odds.minutesToHigh.p25)} ET`, `${clock12AfterOpen(odds.minutesToHigh.p75)} ET`)}
          />
        </tbody>
      </table>

      {since && (
        <div>
          <Label>{final ? "How it finished" : "Since 9:30 (about 15 min late)"}</Label>
          <p className="text-xs text-neutral-300 tabular-nums">
            Opened at {price(since.open)}, {signedPct(since.openGapPct)} vs the prior close
            {since.openVsPmLastPct !== null && ` (${signedPct(since.openVsPmLastPct)} vs the last pre-market price)`}. {final ? "Closed" : "Now"}{" "}
            <span className={since.lastPct > 0 ? "text-emerald-400" : since.lastPct < 0 ? "text-red-400" : ""}>{signedPct(since.lastPct)}</span>{" "}
            from the open; high <span className="text-emerald-400">{signedPct(since.highPct)}</span>, low{" "}
            <span className="text-red-400">{signedPct(since.lowPct)}</span>.
          </p>
        </div>
      )}

      <div>
        <Label>Most similar past gappers</Label>
        <ul className="text-xs tabular-nums divide-y divide-neutral-900">
          {odds.neighbours.slice(0, 6).map((n) => (
            <li key={`${n.symbol}-${n.date}`} className="flex justify-between gap-2 py-1">
              <span className="whitespace-nowrap">
                <Link href={`/ticker/${encodeURIComponent(n.symbol)}`} className="text-white font-semibold hover:underline">
                  {n.symbol}
                </Link>{" "}
                <span className="text-neutral-500">
                  {n.date.slice(2)} gap {signedPct(n.gapPct, 0)}
                </span>
              </span>
              <span className="whitespace-nowrap text-neutral-400">
                high <span className="text-emerald-400">{signedPct(n.highPct, 0)}</span> · close{" "}
                <span className={n.closePct > 0 ? "text-emerald-400" : "text-red-400"}>{signedPct(n.closePct, 0)}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-[11px] text-neutral-600 mt-1">High and close measured from each one’s 9:30 open.</p>
      </div>

      <div>
        <Label>How good are these odds</Label>
        {view.quality ? (
          <p className="text-[11px] leading-snug text-neutral-400">{view.quality}</p>
        ) : (
          <p className="text-[11px] leading-snug text-amber-400">They have not been tested on unseen sessions yet, so treat them as unproven.</p>
        )}
      </div>
    </div>
  );
}

export async function TickerOddsBlock({ symbol }: { symbol: string }) {
  // Decided from a lookup the page has already made, so a stock with no pre-market move
  // renders nothing and costs nothing.
  if (!(await mayBeGapping(symbol))) return null;
  return (
    <Suspense fallback={<p className="text-xs text-neutral-600">Working out the odds from similar past gappers…</p>}>
      <TickerOddsBody symbol={symbol} />
    </Suspense>
  );
}
