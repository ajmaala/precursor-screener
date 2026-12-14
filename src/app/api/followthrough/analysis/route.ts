import { NextResponse } from "next/server";
import { getFollowThroughStudy, bucketTable, backtest, isHealth } from "@/lib/study/followthrough";

/** GET /api/followthrough/analysis → bucket tables + walk-forward backtest (all + health). */
export async function GET() {
  const data = await getFollowThroughStudy(true);
  if (!data) return NextResponse.json({ status: "building" }, { status: 202 });
  const health = data.events.filter((e) => isHealth(e.sector));
  const dims = ["clv", "gain", "runDay", "price", "gapShare", "relVol"] as const;
  return NextResponse.json({
    events: data.events.length,
    healthEvents: health.length,
    buckets: Object.fromEntries(dims.map((d) => [d, bucketTable(data.events, d)])),
    healthBuckets: Object.fromEntries(dims.map((d) => [d, bucketTable(health, d)])),
    backtest: backtest(data.events, "2025-01-01"),
    healthBacktest: backtest(health, "2025-01-01"),
  });
}
