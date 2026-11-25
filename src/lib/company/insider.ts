import type { InsiderTransaction, InsiderSentimentMonth } from "@/types/insider";
import { finnhubGet } from "@/lib/finnhub/client";
import { readCache, writeCache } from "@/lib/data/cache";
import { getInsiderRole } from "./secEdgar";

/**
 * Real SEC Form 4 insider transactions and Finnhub's derived monthly insider-sentiment score
 * (MSPR, roughly -100..100, positive = net insider buying). Confirmed live against PLUG: real
 * transactions (e.g. CEO Andy Marsh buying on 2025-10-03, the actual spike day) and a real MSPR
 * of 99.65 for September 2025, the month before that October spike.
 *
 * Unlike general macro news, this endpoint supports real historical date ranges — so unlike
 * macroActivity, insiderActivity is a genuine precursor feature usable for both historical
 * events and the forward scanner.
 */

interface FinnhubInsiderTxItem {
  name: string;
  transactionDate: string;
  filingDate: string;
  transactionCode: string;
  share: number;
  change: number;
  transactionPrice: number;
  id: string;
}

async function fetchInsiderTransactions(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<InsiderTransaction[]> {
  const json = await finnhubGet<{ data: FinnhubInsiderTxItem[] }>("stock/insider-transactions", {
    symbol,
    from: fromDate,
    to: toDate,
  });

  return (json.data ?? [])
    .map((item) => ({
      name: item.name,
      transactionDate: item.transactionDate,
      filingDate: item.filingDate,
      transactionCode: item.transactionCode,
      shares: item.share,
      change: item.change,
      price: item.transactionPrice ?? null,
      accessionId: item.id,
    }))
    .sort((a, b) => a.transactionDate.localeCompare(b.transactionDate));
}

/**
 * Enriches transactions with real titles from SEC EDGAR (see secEdgar.ts). Each lookup is two
 * SEC requests and independently cached by accession id, so repeat views are free; a failed
 * lookup for one insider just leaves `role` null rather than failing the whole batch.
 */
export async function enrichWithRoles(
  symbol: string,
  transactions: InsiderTransaction[]
): Promise<InsiderTransaction[]> {
  const roles = await Promise.all(
    transactions.map((t) => getInsiderRole(symbol, t.accessionId).catch(() => null))
  );
  return transactions.map((t, i) => ({ ...t, role: roles[i] }));
}

export async function getInsiderTransactions(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<InsiderTransaction[]> {
  const cacheKey = `insider_tx_${symbol}_${fromDate}_${toDate}`;
  const cached = await readCache<InsiderTransaction[]>(cacheKey);
  if (cached) return cached;

  try {
    const transactions = await fetchInsiderTransactions(symbol, fromDate, toDate);
    await writeCache(cacheKey, transactions);
    return transactions;
  } catch {
    return [];
  }
}

async function fetchInsiderSentiment(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<InsiderSentimentMonth[]> {
  const json = await finnhubGet<{ data: InsiderSentimentMonth[] }>("stock/insider-sentiment", {
    symbol,
    from: fromDate,
    to: toDate,
  });
  return json.data ?? [];
}

export async function getInsiderSentiment(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<InsiderSentimentMonth[]> {
  const cacheKey = `insider_sentiment_${symbol}_${fromDate}_${toDate}`;
  const cached = await readCache<InsiderSentimentMonth[]>(cacheKey);
  if (cached) return cached;

  try {
    const sentiment = await fetchInsiderSentiment(symbol, fromDate, toDate);
    await writeCache(cacheKey, sentiment);
    return sentiment;
  } catch {
    return [];
  }
}

/**
 * Normalizes MSPR (~-100..100) to 0-1, matching the convention used elsewhere (e.g.
 * benchmarkCorrelation's -1..1 mapping) for feeding into the composite score.
 */
export function normalizeMspr(mspr: number): number {
  return Math.min(1, Math.max(0, (mspr + 100) / 200));
}
