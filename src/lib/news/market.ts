import type { MarketRow } from "@/types/market";
import { lookupSymbols } from "@/lib/data/tradingview";
import { tagHeadline } from "./keywords";

/**
 * Market-wide "latest news" feed for the dashboard: the newest headlines across all tickers
 * (Alpaca news API, free with the Alpaca keys), kept only when the tagged ticker is a US-listed
 * stock and joined with its live market row (price, change, pre-market, rel. volume). The raw
 * feed includes many non-US symbols (e.g. Helsinki/Athens listings), which the US market lookup
 * filters out.
 */

export interface StockNewsItem {
  publishedAt: string;
  headline: string;
  source: string;
  url: string;
  summary: string | null;
  tags: string[];
  row: MarketRow; // the US stock the headline is about
  otherSymbols: string[]; // other US tickers tagged on the same headline
}

interface AlpacaNewsItem {
  created_at: string;
  headline: string;
  source: string;
  url: string | null;
  summary: string;
  symbols: string[];
}

const PAGES = 3; // 3 x 50 headlines, enough to still have plenty after dropping non-US tickers
const MEMO_TTL_MS = 60_000;
let memo: { at: number; items: Promise<StockNewsItem[]> } | null = null;

async function fetchRawNews(): Promise<AlpacaNewsItem[]> {
  const all: AlpacaNewsItem[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const qs = new URLSearchParams({ limit: "50", sort: "desc" });
    if (pageToken) qs.set("page_token", pageToken);
    const res = await fetch(`https://data.alpaca.markets/v1beta1/news?${qs.toString()}`, {
      headers: {
        "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID ?? "",
        "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET_KEY ?? "",
      },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Alpaca news error: HTTP ${res.status}`);
    const json = (await res.json()) as { news?: AlpacaNewsItem[]; next_page_token?: string | null };
    all.push(...(json.news ?? []));
    pageToken = json.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return all;
}

async function loadLatestStockNews(): Promise<StockNewsItem[]> {
  const raw = (await fetchRawNews()).filter((n) => n.headline && n.symbols?.length);
  const symbols = [...new Set(raw.flatMap((n) => n.symbols))].filter((s) => /^[A-Z][A-Z0-9.]{0,6}$/.test(s));
  const rows = new Map((await lookupSymbols(symbols)).map((r) => [r.symbol, r] as const));

  const items: StockNewsItem[] = [];
  for (const n of raw) {
    const us = n.symbols.filter((s) => rows.has(s));
    if (us.length === 0) continue;
    items.push({
      publishedAt: n.created_at,
      headline: n.headline,
      source: n.source || "Benzinga",
      url: n.url ?? "",
      summary: n.summary || null,
      tags: tagHeadline(n.headline),
      row: rows.get(us[0])!,
      otherSymbols: us.slice(1),
    });
  }
  return items;
}

/** Newest US-stock headlines, optionally limited to one TradingView sector. */
export async function getLatestStockNews(limit = 25, sector?: string | null): Promise<StockNewsItem[]> {
  if (!process.env.ALPACA_API_KEY_ID || !process.env.ALPACA_API_SECRET_KEY) return [];
  if (!memo || Date.now() - memo.at > MEMO_TTL_MS) {
    const items = loadLatestStockNews();
    memo = { at: Date.now(), items };
    items.catch(() => {
      memo = null;
    });
  }
  const items = await memo.items;
  return (sector ? items.filter((i) => i.row.sector === sector) : items).slice(0, limit);
}
