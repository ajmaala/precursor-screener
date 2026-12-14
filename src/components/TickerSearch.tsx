"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Header search box: type a ticker, press Enter, land on its ticker page. */
export function TickerSearch() {
  const router = useRouter();
  const [value, setValue] = useState("");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const symbol = value.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, "");
        if (!symbol) return;
        setValue("");
        router.push(`/ticker/${encodeURIComponent(symbol)}`);
      }}
      className="ml-auto"
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Ticker…  e.g. GME"
        aria-label="Go to ticker"
        // Form-filler browser extensions add attributes to inputs before React hydrates.
        suppressHydrationWarning
        className="w-40 bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-sm uppercase placeholder:normal-case placeholder:text-neutral-600 focus:outline-none focus:border-neutral-500"
      />
    </form>
  );
}
