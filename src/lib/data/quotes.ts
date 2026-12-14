import type { LiveQuote } from "@/types/market";
import { alpacaConfigured, fetchAlpacaSnapshots } from "./alpaca";
import { lookupSymbols } from "./tradingview";

/**
 * Latest prices for a handful of symbols: real-time from Alpaca's free IEX feed when keys are
 * set, otherwise (or for anything Alpaca misses) 15-min delayed from the TradingView scan.
 */
export async function getLiveQuotes(symbols: string[]): Promise<LiveQuote[]> {
  const wanted = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 100);
  const quotes = new Map<string, LiveQuote>();

  if (alpacaConfigured() && wanted.length > 0) {
    try {
      for (const q of await fetchAlpacaSnapshots(wanted)) quotes.set(q.symbol, q);
    } catch (err) {
      console.error("[quotes] Alpaca snapshots failed:", err);
    }
  }

  const missing = wanted.filter((s) => !quotes.has(s));
  if (missing.length > 0) {
    try {
      for (const r of await lookupSymbols(missing)) {
        quotes.set(r.symbol, {
          symbol: r.symbol,
          price: r.price,
          changePct: r.changePct,
          time: null,
          source: "tradingview-delayed",
        });
      }
    } catch (err) {
      console.error("[quotes] TradingView lookup failed:", err);
    }
  }

  return wanted.map((s) => quotes.get(s)).filter((q): q is LiveQuote => q !== undefined);
}
