import { NextRequest, NextResponse } from "next/server";
import {
  alpacaConfigured,
  fetchAlpacaIntradayBars,
  INTRADAY_TIMEFRAMES,
  type IntradayTimeframe,
} from "@/lib/data/alpaca";

/**
 * GET /api/intraday?symbol=GME&tf=5Min&sessions=1 → intraday bars (Alpaca IEX, real-time,
 * extended hours included). tf: 1Min | 5Min | 15Min | 30Min | 1Hour. sessions: 1-90.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const symbol = (sp.get("symbol") ?? "").trim().toUpperCase();
  if (!symbol) return NextResponse.json({ error: "symbol is required" }, { status: 400 });

  const tfParam = sp.get("tf") ?? "5Min";
  if (!(INTRADAY_TIMEFRAMES as readonly string[]).includes(tfParam)) {
    return NextResponse.json({ error: `tf must be one of ${INTRADAY_TIMEFRAMES.join(", ")}` }, { status: 400 });
  }
  const tf = tfParam as IntradayTimeframe;
  // Cap sessions per timeframe so a request can't pull an enormous 1-minute history.
  const maxSessions: Record<IntradayTimeframe, number> = { "1Min": 5, "5Min": 22, "15Min": 66, "30Min": 66, "1Hour": 90 };
  const sessions = Math.min(maxSessions[tf], Math.max(1, Number(sp.get("sessions") ?? 1) || 1));

  if (!alpacaConfigured()) {
    return NextResponse.json({ error: "Intraday data needs Alpaca keys." }, { status: 503 });
  }
  try {
    const bars = await fetchAlpacaIntradayBars(symbol, tf, sessions);
    return NextResponse.json({ bars }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error(`[intraday] failed for ${symbol}:`, err);
    return NextResponse.json({ error: "Intraday data unavailable." }, { status: 502 });
  }
}
