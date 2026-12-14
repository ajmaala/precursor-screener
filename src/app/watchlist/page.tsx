"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useWatchlist } from "@/components/WatchlistButton";
import { getCoreTicker } from "@/lib/data/tickers";
import type { LiveQuote } from "@/types/market";

const POLL_MS = 15_000;

/** Polls /api/quotes every 15s while the tab is visible (and immediately when it becomes visible). */
function useLiveQuotes(symbols: string[]): Map<string, LiveQuote> {
  const [quotes, setQuotes] = useState<Map<string, LiveQuote>>(new Map());
  const key = symbols.join(",");

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/quotes?symbols=${encodeURIComponent(key)}`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { quotes: LiveQuote[] };
        if (!cancelled) setQuotes(new Map(json.quotes.map((q) => [q.symbol, q])));
      } catch {
        // keep the last good quotes on a network error
      }
    };
    load();
    const id = setInterval(load, POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [key]);

  return quotes;
}

export default function WatchlistPage() {
  const { watchlist, toggle } = useWatchlist();
  const quotes = useLiveQuotes(watchlist);

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Watchlist</h1>
        <p className="text-sm text-neutral-400">
          Pinned locally in this browser — no account/backend in the MVP. Prices refresh every 15s
          while this tab is visible.
        </p>
      </div>

      {watchlist.length === 0 ? (
        <p className="text-sm text-neutral-500">
          Nothing pinned yet. Use the Watch button on a ticker&apos;s detail page.
        </p>
      ) : (
        <ul className="space-y-2">
          {watchlist.map((symbol) => {
            const ticker = getCoreTicker(symbol);
            const q = quotes.get(symbol);
            return (
              <li
                key={symbol}
                className="flex items-center justify-between gap-4 border-b border-neutral-900 pb-2 text-sm"
              >
                <Link href={`/ticker/${encodeURIComponent(symbol)}`} className="min-w-0 truncate hover:underline">
                  <span className="text-white font-semibold">{symbol}</span>
                  {ticker ? <span className="text-neutral-400"> · {ticker.name}</span> : null}
                </Link>
                <span className="flex items-center gap-3 shrink-0">
                  {q ? (
                    <>
                      <span className="tabular-nums text-neutral-200">${q.price.toFixed(2)}</span>
                      {q.changePct != null && (
                        <span className={`tabular-nums ${q.changePct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                          {q.changePct >= 0 ? "+" : ""}
                          {(q.changePct * 100).toFixed(2)}%
                        </span>
                      )}
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded border ${
                          q.source === "alpaca-iex"
                            ? "border-emerald-800 text-emerald-400"
                            : "border-neutral-700 text-neutral-500"
                        }`}
                      >
                        {q.source === "alpaca-iex" ? "live · IEX" : "15-min delayed"}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-neutral-600">no quote</span>
                  )}
                  <button
                    onClick={() => toggle(symbol)}
                    className="text-xs px-2 py-1 rounded border border-neutral-700 text-neutral-400 hover:text-neutral-200"
                  >
                    Remove
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
