"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-renders the server page on demand. The table is cached for about a minute on the server,
 * so pressing it more often than that returns the same numbers.
 */
export function RefreshButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-50"
    >
      {pending ? "Refreshing…" : "Refresh"}
    </button>
  );
}
