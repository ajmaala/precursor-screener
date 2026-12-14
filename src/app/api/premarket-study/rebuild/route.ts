import { NextRequest, NextResponse } from "next/server";
import { alpacaConfigured } from "@/lib/data/alpaca";
import { getBuildStatus, startBuild, STUDY_PARAMS } from "@/lib/study/premarket-builder";

export const dynamic = "force-dynamic";

/** Build status (polled by the page's Rebuild button). */
export async function GET() {
  return NextResponse.json(getBuildStatus());
}

/**
 * Starts the incremental pre-market study build in the background and returns immediately.
 * Cached days are reused, so an update only fetches trading days not yet in data/cache.
 * Optional `?days=N` (1–250) overrides the default lookback.
 */
export async function POST(req: NextRequest) {
  // The build is a long background job that writes to data/cache: it can't run on a serverless
  // host, and on a public deployment it would let any visitor burn the API quota. Local only.
  if (process.env.VERCEL) {
    return NextResponse.json({ error: "Rebuilding the study is only available when running locally." }, { status: 403 });
  }
  if (!alpacaConfigured()) {
    return NextResponse.json({ error: "Alpaca keys are not configured." }, { status: 500 });
  }
  const daysParam = Number(req.nextUrl.searchParams.get("days"));
  const days =
    Number.isInteger(daysParam) && daysParam >= 1 && daysParam <= 250 ? daysParam : STUDY_PARAMS.lookbackDays;
  return NextResponse.json(startBuild(days), { status: 202 });
}
