import type { Metadata } from "next";
import Link from "next/link";
import { ShapeOfDaySection } from "@/components/premarket/ShapeOfDaySection";

export const metadata: Metadata = {
  title: "Shape of the Day",
  description: "Typical intraday paths of gapping stocks: when the high and low of the day come.",
};


// The section reads data/shape-of-day.json on each request, so a rebuilt file shows up at once.
export const dynamic = "force-dynamic";

const HEALTH_FILTER = "Health (all)";

function tabClass(active: boolean): string {
  return `rounded border px-2 py-1 text-xs ${
    active
      ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300"
      : "border-neutral-700 text-neutral-400 hover:text-neutral-200"
  }`;
}

/** Preview of the "shape of the day" section on its own (it also appears on /premarket-study). */
export default async function ShapeOfDayPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const sectorParam = Array.isArray(sp.sector) ? sp.sector[0] : sp.sector;
  const sector = sectorParam || null;
  const healthOnly = sector === HEALTH_FILTER || sector === "Health Technology" || sector === "Health Services";

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-lg font-semibold">Shape of the day</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/premarket-study/shape" className={tabClass(!healthOnly)}>
            All US stocks
          </Link>
          <Link href={`/premarket-study/shape?sector=${encodeURIComponent(HEALTH_FILTER)}`} className={tabClass(healthOnly)}>
            Health only
          </Link>
          <Link href="/premarket-study" className="text-xs text-neutral-400 hover:text-neutral-200">
            Full pre-market study
          </Link>
        </div>
      </div>
      <ShapeOfDaySection sector={sector} />
    </div>
  );
}
