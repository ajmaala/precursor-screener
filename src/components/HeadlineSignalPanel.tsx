import Link from "next/link";
import type { HeadlineSignal } from "@/lib/news/signal";
import type { NoNewsEvidence } from "@/lib/study/catalyst-summary";

const LABEL_STYLE: Record<HeadlineSignal["label"], { text: string; ring: string; bar: string }> = {
  "Unexplained move": { text: "text-red-400", ring: "border-red-700/60", bar: "bg-red-400" },
  "Bullish news": { text: "text-emerald-400", ring: "border-emerald-700/60", bar: "bg-emerald-400" },
  "Bearish news": { text: "text-red-400", ring: "border-red-700/60", bar: "bg-red-400" },
  "Mixed news": { text: "text-amber-300", ring: "border-amber-700/50", bar: "bg-amber-300" },
  "No clear catalyst": { text: "text-neutral-300", ring: "border-neutral-700", bar: "bg-neutral-500" },
  "No recent news": { text: "text-neutral-400", ring: "border-neutral-800", bar: "bg-neutral-600" },
};

const REACTION_STYLE = {
  agree: "text-emerald-400",
  disagree: "text-amber-300",
  neutral: "text-neutral-400",
};

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 48 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
const signedPct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;

/**
 * Right-sidebar panel on the ticker page: headline sentiment + whether price confirms it.
 * `noNewsEvidence` (from the health catalyst study) backs the "stay away" warning with numbers.
 */
export function HeadlineSignalPanel({
  signal,
  noNewsEvidence = null,
}: {
  signal: HeadlineSignal;
  noNewsEvidence?: NoNewsEvidence | null;
}) {
  const style = LABEL_STYLE[signal.label];
  const sign = signal.score > 0 ? "+" : "";

  return (
    <div className={`border ${style.ring} rounded bg-neutral-950 p-4 space-y-4`}>
      <div>
        <div className="text-xs uppercase tracking-wide text-neutral-500">Headline signal</div>
        <div className={`text-2xl font-semibold mt-1 ${style.text}`}>{signal.label}</div>
        {signal.considered > 0 && (
          <div className="mt-2">
            <div className="h-1.5 rounded bg-neutral-800 overflow-hidden">
              <div className={`h-full ${style.bar}`} style={{ width: `${Math.max(4, signal.strength * 100)}%` }} />
            </div>
            <div className="flex justify-between text-xs text-neutral-500 mt-1 tabular-nums">
              <span>
                score {sign}
                {signal.score.toFixed(1)}
              </span>
              <span>
                {signal.considered} headline{signal.considered === 1 ? "" : "s"} in 14d
                {signal.latestAt ? ` · latest ${ago(signal.latestAt)}` : ""}
              </span>
            </div>
          </div>
        )}
      </div>

      {signal.label === "Unexplained move" && (
        <div className="rounded border border-red-800/60 bg-red-950/30 p-2 text-xs text-red-300">
          <div className="font-semibold uppercase tracking-wide">Stay away</div>
          No headline or SEC filing in any source explains this move. Treat it as insider or pump-driven flow.
          {noNewsEvidence && (
            <p className="mt-2 text-red-200">
              In the{" "}
              <Link href="/catalyst-study" className="underline">
                health-stock study
              </Link>{" "}
              ({noNewsEvidence.booms} one-day gains of 40%+, {noNewsEvidence.window}), the {noNewsEvidence.noNews.n}{" "}
              with no headline closed a median {signedPct(noNewsEvidence.noNews.medianNext1Close)} the next day and{" "}
              {pct(noNewsEvidence.noNews.pctClose3DownBig)} were down 20%+ three days later. The{" "}
              {noNewsEvidence.news.n} with news: {signedPct(noNewsEvidence.news.medianNext1Close)} and{" "}
              {pct(noNewsEvidence.news.pctClose3DownBig)}.
            </p>
          )}
        </div>
      )}

      {signal.note && <p className="text-xs text-neutral-400">{signal.note}</p>}

      <p className="text-[11px] text-neutral-600">
        Sources checked: Alpaca/Benzinga, Yahoo, TradingView (incl. Reuters), Google News, SEC filings ·{" "}
        {signal.articlesRead} article{signal.articlesRead === 1 ? "" : "s"} read in full
      </p>

      {signal.warnings.length > 0 && (
        <div className="rounded border border-red-800/60 bg-red-950/30 p-2 text-xs text-red-300 space-y-0.5">
          <div className="font-semibold uppercase tracking-wide">Red flags</div>
          {signal.warnings.map((w) => (
            <div key={w}>⚠ {w}</div>
          ))}
        </div>
      )}

      {signal.reaction && (
        <div className="text-sm">
          <div className="text-xs uppercase tracking-wide text-neutral-500 mb-0.5">Price reaction</div>
          <div className={REACTION_STYLE[signal.reaction.tone]}>{signal.reaction.text}</div>
        </div>
      )}

      {signal.headlines.length > 0 ? (
        <div>
          <div className="text-xs uppercase tracking-wide text-neutral-500 mb-1">Scored headlines</div>
          <ul className="space-y-2">
            {signal.headlines.slice(0, 6).map((h) => (
              <li key={`${h.publishedAt}-${h.headline}`} className="text-xs">
                <div className="flex items-start gap-2">
                  <span
                    className={`shrink-0 tabular-nums font-semibold w-9 text-right ${
                      h.score > 0 ? "text-emerald-400" : h.score < 0 ? "text-red-400" : "text-neutral-400"
                    }`}
                  >
                    {h.score > 0 ? "+" : ""}
                    {h.score.toFixed(1)}
                  </span>
                  <div className="min-w-0">
                    {h.url ? (
                      <a href={h.url} target="_blank" rel="noopener noreferrer" className="text-neutral-200 hover:underline">
                        {h.headline}
                      </a>
                    ) : (
                      <span className="text-neutral-200">{h.headline}</span>
                    )}
                    <div className="text-neutral-500">
                      {h.reasons.join(" · ")} · {ago(h.publishedAt)}
                      {h.recency < 1 ? ` (×${h.recency} older)` : ""}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-neutral-500">
          {signal.label === "No recent news"
            ? "No headlines in the last 14 days."
            : "Recent headlines didn't match any bullish or bearish catalyst rule (routine news)."}
        </p>
      )}

      <p className="text-[11px] leading-snug text-neutral-600 border-t border-neutral-800 pt-2">
        Rule-based read of headline sentiment, not a buy/sell recommendation. Bullish news on small
        caps often fades or gets sold into (offerings), so check the price reaction and red flags.
      </p>
    </div>
  );
}
