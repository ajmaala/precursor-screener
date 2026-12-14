"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Sector dropdown that stores the choice in the URL (?sector=...), so the server page can
 * filter on it and the filtered view is shareable/bookmarkable. Other query params are kept.
 */
export function SectorFilter({ sectors, current }: { sectors: string[]; current: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  return (
    <label className="inline-flex items-center gap-2 text-xs text-neutral-400">
      Sector
      <select
        value={current ?? ""}
        onChange={(e) => {
          const params = new URLSearchParams(searchParams.toString());
          if (e.target.value) params.set("sector", e.target.value);
          else params.delete("sector");
          const qs = params.toString();
          router.push(qs ? `${pathname}?${qs}` : pathname);
        }}
        className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-sm text-neutral-200 focus:outline-none focus:border-neutral-500"
      >
        <option value="">All sectors</option>
        {sectors.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </label>
  );
}
