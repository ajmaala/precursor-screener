"use client";

import { useWatchlist } from "@/components/WatchlistButton";
import { getTicker } from "@/lib/data/tickers";

export default function WatchlistPage() {
  const { watchlist, toggle } = useWatchlist();

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Watchlist</h1>
        <p className="text-sm text-neutral-400">
          Pinned locally in this browser — no account/backend in the MVP.
        </p>
      </div>

      {watchlist.length === 0 ? (
        <p className="text-sm text-neutral-500">
          Nothing pinned yet. Use the Watch button on a ticker&apos;s detail page.
        </p>
      ) : (
        <ul className="space-y-2">
          {watchlist.map((symbol) => {
            const ticker = getTicker(symbol);
            return (
              <li
                key={symbol}
                className="flex items-center justify-between border-b border-neutral-900 pb-2 text-sm"
              >
                <span>
                  {ticker?.name ?? symbol} ({symbol})
                </span>
                <button
                  onClick={() => toggle(symbol)}
                  className="text-xs px-2 py-1 rounded border border-neutral-700 text-neutral-400 hover:text-neutral-200"
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
