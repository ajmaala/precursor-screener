"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

interface BuildStatus {
  running: boolean;
  daysTotal: number;
  daysDone: number;
  daysFromCache: number;
  currentDay: string | null;
  requests: number;
  error: string | null;
}

/**
 * Starts the incremental study build (POST) and polls its status, refreshing the server page
 * as days complete. Cached days are reused, so "update" only fetches new trading days.
 */
export function RebuildButton() {
  const router = useRouter();
  const [status, setStatus] = useState<BuildStatus | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const lastDone = useRef(-1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      try {
        const res = await fetch("/api/premarket-study/rebuild", { cache: "no-store" });
        const st = (await res.json()) as BuildStatus;
        if (cancelled) return;
        setStatus(st);
        if (st.daysDone !== lastDone.current) {
          if (lastDone.current !== -1) router.refresh();
          lastDone.current = st.daysDone;
        }
        if (st.running) timer.current = setTimeout(poll, 3000);
      } catch {
        // Status polling is best-effort.
      }
    }
    poll();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [router]);

  async function start() {
    setFailed(null);
    try {
      const res = await fetch("/api/premarket-study/rebuild", { method: "POST" });
      const st = (await res.json()) as BuildStatus & { error?: string };
      if (!res.ok) {
        setFailed(st.error ?? `HTTP ${res.status}`);
        return;
      }
      setStatus(st);
      lastDone.current = st.daysDone;
      if (timer.current) clearTimeout(timer.current);
      const poll = async () => {
        const r = await fetch("/api/premarket-study/rebuild", { cache: "no-store" });
        const s = (await r.json()) as BuildStatus;
        setStatus(s);
        if (s.daysDone !== lastDone.current) {
          lastDone.current = s.daysDone;
          router.refresh();
        }
        if (s.running) timer.current = setTimeout(poll, 3000);
        else router.refresh();
      };
      timer.current = setTimeout(poll, 2000);
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err));
    }
  }

  const running = status?.running ?? false;
  return (
    <div className="flex items-center gap-3 text-xs">
      <button
        type="button"
        onClick={start}
        disabled={running}
        className="rounded border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-neutral-200 hover:border-neutral-500 disabled:opacity-50"
      >
        {running ? "Building…" : "Rebuild / update"}
      </button>
      {running && status && (
        <span className="text-neutral-400 tabular-nums">
          {status.daysDone}/{status.daysTotal || "?"} days
          {status.currentDay ? ` · working on ${status.currentDay}` : ""} · {status.requests} API requests
        </span>
      )}
      {!running && status?.error && <span className="text-red-400">Last build failed: {status.error}</span>}
      {failed && <span className="text-red-400">{failed}</span>}
    </div>
  );
}
