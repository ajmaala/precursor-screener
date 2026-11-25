"use client";

import { useMemo, useState } from "react";
import type { NewsHeadline } from "@/types/news";

const tagColor: Record<string, string> = {
  Earnings: "border-sky-700 text-sky-400",
  Guidance: "border-sky-700 text-sky-400",
  "FDA/Clinical": "border-emerald-700 text-emerald-400",
  "M&A": "border-purple-700 text-purple-400",
  "Analyst Action": "border-amber-700 text-amber-400",
  "Legal/Regulatory": "border-red-700 text-red-400",
  "Partnership/Contract": "border-purple-700 text-purple-400",
  "Offering/Dilution": "border-orange-700 text-orange-400",
  "Short Squeeze/Social": "border-pink-700 text-pink-400",
  "Product/Launch": "border-emerald-700 text-emerald-400",
};

const sentimentStyle: Record<string, string> = {
  positive: "border-emerald-700 text-emerald-400",
  negative: "border-red-700 text-red-400",
  neutral: "border-neutral-700 text-neutral-400",
};

interface Sentiment {
  sentiment: "positive" | "negative" | "neutral";
  reason: string;
}

export function NewsPanel({ headlines }: { headlines: NewsHeadline[] }) {
  const [showAll, setShowAll] = useState(false);
  const [sentiments, setSentiments] = useState<Record<string, Sentiment> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tagged = useMemo(() => headlines.filter((h) => h.tags.length > 0), [headlines]);
  const visible = showAll ? headlines : tagged;

  const rateSentiment = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/news-sentiment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headlines: visible }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to rate sentiment.");
      setSentiments(data.sentiments);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error.");
    } finally {
      setLoading(false);
    }
  };

  if (headlines.length === 0) {
    return (
      <p className="text-sm text-neutral-600">
        No headlines found for this window (or FINNHUB_API_KEY isn&apos;t configured).
      </p>
    );
  }

  if (visible.length === 0) {
    return (
      <p className="text-sm text-neutral-600">
        {headlines.length} headline{headlines.length === 1 ? "" : "s"} found, but none matched a
        catalyst category.{" "}
        <button onClick={() => setShowAll(true)} className="text-sky-400 hover:underline">
          Show all {headlines.length} anyway
        </button>
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-neutral-600">
          Showing {visible.length} of {headlines.length} headlines
          {!showAll && headlines.length > visible.length && (
            <>
              {" "}
              (filtered to catalyst-tagged —{" "}
              <button onClick={() => setShowAll(true)} className="text-sky-400 hover:underline">
                show all
              </button>
              )
            </>
          )}
        </p>
        <button
          onClick={rateSentiment}
          disabled={loading}
          className="text-xs px-2 py-1 rounded bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 disabled:opacity-50"
        >
          {loading ? "Rating…" : "Rate sentiment"}
        </button>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}

      <ul className="divide-y divide-neutral-900 text-sm">
        {visible.map((h) => {
          const sentiment = sentiments?.[h.url];
          return (
            <li key={h.url} className="py-2 flex flex-col gap-1">
              <div className="flex items-baseline gap-2">
                <span className="text-neutral-600 text-xs shrink-0 tabular-nums">
                  {h.publishedAt.slice(0, 16).replace("T", " ")}
                </span>
                <span className="text-neutral-500 text-xs shrink-0">{h.source}</span>
                <a
                  href={h.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neutral-200 hover:text-sky-400 hover:underline"
                >
                  {h.headline}
                </a>
              </div>
              <div className="flex gap-1 flex-wrap items-center">
                {h.tags.map((tag) => (
                  <span
                    key={tag}
                    className={`text-[10px] px-1.5 py-0.5 rounded border ${tagColor[tag] ?? "border-neutral-700 text-neutral-400"}`}
                  >
                    {tag}
                  </span>
                ))}
                {sentiment && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded border ${sentimentStyle[sentiment.sentiment]}`}
                    title={sentiment.reason}
                  >
                    news sentiment: {sentiment.sentiment}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
