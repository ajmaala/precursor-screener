import { NextRequest, NextResponse } from "next/server";
import { getFollowThroughStudy, outcomeStats } from "@/lib/study/followthrough";

/**
 * GET /api/followthrough → study status/summary.
 * GET /api/followthrough?wait=1 → waits for the first build (fetches ~600 symbols' history).
 */
export async function GET(req: NextRequest) {
  const wait = req.nextUrl.searchParams.get("wait") === "1";
  const data = await getFollowThroughStudy(wait);
  if (!data) return NextResponse.json({ status: "building" }, { status: 202 });
  return NextResponse.json({
    status: "ready",
    builtAt: data.builtAt,
    symbols: data.symbols,
    events: data.events.length,
    overall: outcomeStats(data.events),
  });
}
