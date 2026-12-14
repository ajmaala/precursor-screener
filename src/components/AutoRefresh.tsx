"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-renders the current server page every `seconds` (router.refresh keeps client state) and
 * shows when the data was last refreshed. Pauses while the tab is hidden.
 */
export function AutoRefresh({ seconds = 60, label }: { seconds?: number; label?: string }) {
  const router = useRouter();
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      router.refresh();
      setLastRefresh(new Date());
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);

  return (
    <span className="text-xs text-neutral-600 tabular-nums">
      {label ? `${label} · ` : ""}auto-refresh every {seconds}s
      {lastRefresh ? ` · updated ${lastRefresh.toLocaleTimeString("en-US", { timeZone: "America/Toronto" })} ET` : ""}
    </span>
  );
}
