import type { Metadata } from "next";
import Link from "next/link";
import { PremarketDoubleSection } from "@/components/premarket/PremarketDoubleSection";

export const metadata: Metadata = {
  title: "Pre-market Doubles",
  description: "What happened to stocks that doubled pre-market.",
};


// Preview of the "Pre-market doubles" section on its own. The same section is part of /premarket-study.
export const dynamic = "force-dynamic";

const HEALTH = "Health (all)";

export default async function PremarketDoublesPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const sectorParam = Array.isArray(sp.sector) ? sp.sector[0] : sp.sector;
  const sector = sectorParam || null;
  const healthOnly = sector === HEALTH;

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Link href="/premarket-study" className="text-neutral-400 hover:text-neutral-200 hover:underline">
          ← Pre-market study
        </Link>
        <Link
          href={healthOnly ? "/premarket-study/doubles" : `/premarket-study/doubles?sector=${encodeURIComponent(HEALTH)}`}
          className={`rounded border px-2 py-1 ${
            healthOnly
              ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300"
              : "border-neutral-700 text-neutral-400 hover:text-neutral-200"
          }`}
        >
          {healthOnly ? "Health only ✓ (show all)" : "Health only"}
        </Link>
      </div>
      <PremarketDoubleSection sector={sector} />
    </div>
  );
}
