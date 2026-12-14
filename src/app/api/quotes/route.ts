import { NextRequest, NextResponse } from "next/server";
import { getLiveQuotes } from "@/lib/data/quotes";

/** GET /api/quotes?symbols=GME,AMC → latest prices (Alpaca IEX real-time, else delayed). */
export async function GET(req: NextRequest) {
  const symbols = (req.nextUrl.searchParams.get("symbols") ?? "").split(",");
  const quotes = await getLiveQuotes(symbols);
  return NextResponse.json({ quotes }, { headers: { "Cache-Control": "no-store" } });
}
