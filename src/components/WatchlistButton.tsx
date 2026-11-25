"use client";

import { useEffect, useState } from "react";

const STORAGE_KEY = "precursor.watchlist";

function readWatchlist(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function writeWatchlist(list: string[]) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function useWatchlist() {
  const [watchlist, setWatchlist] = useState<string[]>([]);

  useEffect(() => {
    setWatchlist(readWatchlist());
  }, []);

  const toggle = (symbol: string) => {
    setWatchlist((prev) => {
      const next = prev.includes(symbol)
        ? prev.filter((s) => s !== symbol)
        : [...prev, symbol];
      writeWatchlist(next);
      return next;
    });
  };

  return { watchlist, toggle };
}

export function WatchlistButton({ symbol }: { symbol: string }) {
  const { watchlist, toggle } = useWatchlist();
  const pinned = watchlist.includes(symbol);

  return (
    <button
      onClick={() => toggle(symbol)}
      className={`text-xs px-2 py-1 rounded border ${
        pinned
          ? "border-amber-500 text-amber-400"
          : "border-neutral-700 text-neutral-400 hover:text-neutral-200"
      }`}
    >
      {pinned ? "★ Watching" : "☆ Watch"}
    </button>
  );
}
