"use client";

import { useEffect, useState } from "react";
import type { LiveQuote } from "@/types/market";

/**
 * Big price + change readout for the ticker page header, with the pre-market price beside it.
 * Starts from the server-rendered (delayed) values and then polls /api/quotes every 15s for the
 * live IEX price.
 */
export function LivePrice({
  symbol,
  initialPrice,
  initialChangePct,
  premarketPrice = null,
  premarketChangePct = null,
}: {
  symbol: string;
  initialPrice: number | null;
  initialChangePct: number | null;
  premarketPrice?: number | null;
  premarketChangePct?: number | null;
}) {
  const [quote, setQuote] = useState<LiveQuote | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/quotes?symbols=${encodeURIComponent(symbol)}`);
        const json = (await res.json()) as { quotes: LiveQuote[] };
        if (!cancelled && json.quotes[0]) setQuote(json.quotes[0]);
      } catch {
        // keep showing the last known price
      }
    };
    load();
    const id = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol]);

  const price = quote?.price ?? initialPrice;
  const change = quote?.changePct ?? initialChangePct;
  if (price == null) return <span className="text-neutral-500">No quote</span>;
  const up = (change ?? 0) >= 0;
  const preUp = (premarketChangePct ?? 0) >= 0;
  const fmt = (v: number) => `$${v.toFixed(v < 1 ? 4 : 2)}`;

  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      <div>
        <div className="text-[10px] uppercase tracking-wide text-neutral-500">
          {quote?.source === "alpaca-iex" ? (
            <>
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1 align-middle" />
              Live · IEX
              {quote.time
                ? ` · ${new Date(quote.time).toLocaleTimeString("en-US", { timeZone: "America/Toronto" })} ET`
                : ""}
            </>
          ) : (
            "Price · ~15 min delayed"
          )}
        </div>
        <div className="flex items-baseline gap-3">
          <span className="text-3xl font-semibold tabular-nums">{fmt(price)}</span>
          {change != null && (
            <span className={`text-lg font-medium tabular-nums ${up ? "text-emerald-400" : "text-red-400"}`}>
              {up ? "+" : ""}
              {(change * 100).toFixed(2)}%
            </span>
          )}
        </div>
      </div>

      {premarketPrice != null && (
        <div className="border-l border-neutral-800 pl-6">
          <div className="text-[10px] uppercase tracking-wide text-amber-400">Pre-market</div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-neutral-100">{fmt(premarketPrice)}</span>
            {premarketChangePct != null && (
              <span className={`text-base font-medium tabular-nums ${preUp ? "text-emerald-400" : "text-red-400"}`}>
                {preUp ? "+" : ""}
                {(premarketChangePct * 100).toFixed(2)}%
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
