import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SectorFilter } from "@/components/SectorFilter";
import { TodaysCandidates } from "@/components/premarket/TodaysCandidatesSection";
import { MARKET_SECTORS } from "@/lib/data/tradingview";
import { HEALTH_FILTER } from "@/lib/study/gapper-odds";

export const metadata: Metadata = {
  title: "Today’s Pre-market Gappers",
  description: "Today’s pre-market gappers with historical odds from similar past gaps.",
};


export const dynamic = "force-dynamic";

/**
 * The "Today's candidates" section on its own, with the model's full out-of-sample test under
 * it (the main study page shows the compact test and links here).
 */
export default async function CandidatesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const sectorParam = Array.isArray(sp.sector) ? sp.sector[0] : sp.sector;
  const sector = sectorParam || null;

  return (
    <div className="p-6 space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-lg font-semibold">Pre-market gappers and their odds</h1>
          <div className="flex flex-wrap items-center gap-3">
            <SectorFilter sectors={[HEALTH_FILTER, ...MARKET_SECTORS]} current={sector} />
            <AutoRefresh seconds={120} />
          </div>
        </div>
        <p className="text-sm text-neutral-400 max-w-3xl">
          The list to look at before 9:30: which stocks are gapping up right now, and how stocks that looked like each of them
          actually traded from the open to the close. The numbers are frequencies counted from past gappers, not opinions and not
          predictions; the test further down shows which of them held up on sessions the model had never seen, and which did not.
        </p>
        <Link href="/premarket-study" className="inline-block text-xs text-sky-300 hover:underline">
          ← Pre-market gapper study
        </Link>
      </div>

      <TodaysCandidates sector={sector} detail />
    </div>
  );
}
