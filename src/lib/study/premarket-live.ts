/**
 * Live inputs for the intraday forecast of one ticker (server only): pre-open features from
 * TradingView + Alpaca, and, once the session is under way, the opening read from 1-min IEX
 * bars. Every Alpaca call goes through the shared throttle in alpaca-history.ts.
 */
import { fetchBarsMany, fetchNewsRange } from "@/lib/data/alpaca-history";
import { lookupSymbols } from "@/lib/data/tradingview";
import type { GapFeatures } from "./premarket-forecast";
import { computeOpening, OPEN_MINUTES, OPENING_MARKS, type MinuteBar, type OpeningRead } from "./premarket-opening";
import { etMinutes, etToIso, mentionsCompany, nyToday, tagsFor } from "./premarket-util";

export interface LiveGapInputs {
  symbol: string;
  name: string;
  features: GapFeatures;
  opening: OpeningRead | null; // latest completed opening mark, when the market is open
  headline: string | null;
  headlineUrl: string | null;
  notes: string[]; // data caveats to show next to the forecast
}

/**
 * Pre-open features for `symbol` today:
 * - prior close and last pre-market price from TradingView (premarket_close / premarket_change);
 * - pre-market high and volume from SIP 1-min bars up to 16 minutes ago (the free plan's SIP
 *   delay; same feed as the history), falling back to TradingView's pre-market volume;
 * - 30-day average volume from TradingView (the history uses a 20-session SIP average);
 * - catalyst tags from today's overnight Alpaca headlines that name the company.
 * Returns null when the symbol isn't a US common stock on TradingView.
 */
export async function getLiveGapInputs(symbol: string): Promise<LiveGapInputs | null> {
  const sym = symbol.trim().toUpperCase();
  const [row] = await lookupSymbols([sym]);
  if (!row) return null;
  const notes: string[] = [];
  const today = nyToday();
  const now = Date.now();
  const nowMin = etMinutes(new Date(now).toISOString(), today);

  // Prior close: premarket change is measured from it.
  let prevClose = row.price;
  if (row.premarketPrice != null && row.premarketChangePct != null) {
    prevClose = row.premarketPrice / (1 + row.premarketChangePct);
  } else if (nowMin >= OPEN_MINUTES) {
    prevClose = row.price / (1 + row.changePct);
  }

  // Pre-market from SIP (16-min delayed).
  let pmHigh: number | null = null;
  let pmLast: number | null = row.premarketPrice;
  let pmVolume: number | null = row.premarketVolume;
  const sipEnd = Math.min(now - 16 * 60_000, Date.parse(etToIso(today, "09:29")));
  if (sipEnd > Date.parse(etToIso(today, "04:00"))) {
    const sip = (await fetchBarsMany([sym], "1Min", etToIso(today, "04:00"), new Date(sipEnd).toISOString())).get(sym) ?? [];
    if (sip.length > 0) {
      pmHigh = Math.max(...sip.map((b) => b.h));
      pmVolume = sip.reduce((s, b) => s + b.v, 0);
      if (pmLast === null) pmLast = sip[sip.length - 1].c;
      if (nowMin < OPEN_MINUTES) notes.push("Pre-market high/volume from SIP bars up to 16 min ago (free-plan delay).");
    }
  }
  if (pmLast === null) return null;
  pmHigh = Math.max(pmHigh ?? pmLast, pmLast);
  if (pmVolume === null) {
    pmVolume = 0;
    notes.push("No pre-market volume available yet.");
  }
  notes.push("Average volume is TradingView's 30-day average (history uses a 20-session SIP average).");

  // Overnight news (prior close ≈ 16:00 ET yesterday or earlier; 20 h back covers it).
  let headline: string | null = null;
  let headlineUrl: string | null = null;
  let tags: string[] = [];
  let hasNews = false;
  try {
    const news = await fetchNewsRange(
      new Date(Date.parse(etToIso(today, "09:30")) - 17.5 * 3_600_000).toISOString(),
      new Date(Math.min(now, Date.parse(etToIso(today, "09:30")))).toISOString(),
      [sym]
    );
    const relevant = news
      .filter((n) => n.symbols.length <= 5 && mentionsCompany(n, sym, row.name))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (relevant.length > 0) {
      hasNews = true;
      headline = relevant[0].headline;
      headlineUrl = relevant[0].url;
      tags = [...new Set(relevant.flatMap((n) => tagsFor(n.headline)))];
    }
  } catch {
    notes.push("News lookup failed; catalyst tags unknown.");
  }

  // Opening read from real-time IEX bars once at least 5 minutes of the session are in.
  let opening: OpeningRead | null = null;
  if (nowMin >= OPEN_MINUTES + 5) {
    const iex =
      (await fetchBarsMany([sym], "1Min", etToIso(today, "04:00"), new Date(now).toISOString(), 200, "iex")).get(sym) ??
      [];
    const toMinute = (b: { t: string; o: number; h: number; l: number; c: number; v: number }): MinuteBar => ({
      m: etMinutes(b.t, today),
      o: b.o,
      h: b.h,
      l: b.l,
      c: b.c,
      v: b.v,
    });
    const bars = iex.map(toMinute);
    const pm = bars.filter((b) => b.m >= 240 && b.m < OPEN_MINUTES);
    const rth = bars.filter((b) => b.m >= OPEN_MINUTES && b.m < 960);
    const elapsed = nowMin - OPEN_MINUTES;
    const mark = [...OPENING_MARKS].reverse().find((m) => m <= elapsed);
    if (mark !== undefined && rth.length > 0 && pm.length > 0) {
      // Volume ratios use IEX for both the window and the pre-market, so they stay consistent
      // with the SIP history's ratios; volume vs the daily average is left out (IEX is partial).
      const iexPmVol = pm.reduce((s, b) => s + b.v, 0);
      const iexPmMinutes = OPEN_MINUTES - pm[0].m;
      opening = computeOpening(rth, mark, pmHigh, iexPmVol, iexPmMinutes, null, false);
      notes.push(
        `Opening read at ${mark} min from real-time IEX bars. IEX is a slice of total volume, so only same-feed ratios (window vs pre-market rate) are used.`
      );
    }
  }

  return {
    symbol: sym,
    name: row.name,
    features: {
      pmLastPct: pmLast / prevClose - 1,
      pmHighPct: pmHigh / prevClose - 1,
      pmVolume,
      avgDailyVolume: row.avgVolume30d,
      prevClose,
      sector: row.sector,
      tags,
      hasNews,
    },
    opening,
    headline,
    headlineUrl,
    notes,
  };
}
