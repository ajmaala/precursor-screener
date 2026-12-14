/**
 * Throttled Alpaca helpers for bulk historical work (the pre-market gapper study). Separate
 * from alpaca.ts so long batch jobs share one rate limiter: the free plan allows 200
 * requests/min per account, so every request here goes through a ~90/min gate and 429s back off.
 */

const DATA_URL = "https://data.alpaca.markets";
const TRADING_URL = "https://paper-api.alpaca.markets";
// The 200/min account limit is shared with other jobs (e.g. the market-minutes script at
// ~100/min), so batch work here stays at ~90/min and backs off on 429.
const MIN_INTERVAL_MS = Math.ceil(60_000 / 90);

// On globalThis so a dev-server hot reload can't create a second, independent limiter.
const gate = ((globalThis as unknown as { __alpacaHistoryGate?: { nextSlot: number; count: number } })
  .__alpacaHistoryGate ??= { nextSlot: 0, count: 0 });

/** Total requests made by this process since start (for progress reporting). */
export function alpacaRequestCount(): number {
  return gate.count;
}

/** Hands out request slots MIN_INTERVAL_MS apart; safe to call from concurrent workers. */
async function throttle(): Promise<void> {
  const now = Date.now();
  const slot = Math.max(now, gate.nextSlot);
  gate.nextSlot = slot + MIN_INTERVAL_MS;
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

async function throttledGet<T>(base: string, path: string, params: Record<string, string>): Promise<T> {
  const qs = new URLSearchParams(params);
  for (let attempt = 0; ; attempt++) {
    await throttle();
    gate.count++;
    const res = await fetch(`${base}${path}?${qs.toString()}`, {
      headers: {
        "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID ?? "",
        "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET_KEY ?? "",
      },
      cache: "no-store",
    });
    if (res.ok) return res.json() as Promise<T>;
    if ((res.status === 429 || res.status >= 500) && attempt < 10) {
      // Push the shared gate back too, so concurrent workers pause instead of piling on.
      const wait = Math.min(60_000, 5_000 * (attempt + 1));
      gate.nextSlot = Math.max(gate.nextSlot, Date.now() + wait);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    throw new Error(`Alpaca error (${path}): HTTP ${res.status} ${await res.text()}`);
  }
}

export interface RawBar {
  t: string; // ISO timestamp of the bar start
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/**
 * SIP bars for many symbols over [start, end], chunked by symbol and following page tokens.
 * Symbols Alpaca doesn't know (non-US listings) simply come back empty.
 */
export async function fetchBarsMany(
  symbols: string[],
  timeframe: "1Min" | "30Min" | "1Day",
  start: string,
  end: string,
  chunkSize = 200,
  feed: "sip" | "iex" = "sip"
): Promise<Map<string, RawBar[]>> {
  const out = new Map<string, RawBar[]>();
  for (let i = 0; i < symbols.length; i += chunkSize) {
    const chunk = symbols.slice(i, i + chunkSize);
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = {
        symbols: chunk.join(","),
        timeframe,
        start,
        end,
        adjustment: "split",
        feed,
        limit: "10000",
      };
      if (pageToken) params.page_token = pageToken;
      const json = await throttledGet<{ bars: Record<string, RawBar[]> | null; next_page_token: string | null }>(
        DATA_URL,
        "/v2/stocks/bars",
        params
      );
      for (const [sym, bars] of Object.entries(json.bars ?? {})) {
        const list = out.get(sym) ?? [];
        list.push(...bars);
        out.set(sym, list);
      }
      pageToken = json.next_page_token ?? undefined;
    } while (pageToken);
  }
  for (const list of out.values()) list.sort((a, b) => a.t.localeCompare(b.t));
  return out;
}

export interface NewsItem {
  id: number;
  created_at: string;
  headline: string;
  summary: string;
  symbols: string[];
  source: string;
  url: string;
}

/** News between start and end (ISO), newest first; market-wide unless `symbols` is given. */
export async function fetchNewsRange(start: string, end: string, symbols?: string[]): Promise<NewsItem[]> {
  const out: NewsItem[] = [];
  let pageToken: string | undefined;
  do {
    const params: Record<string, string> = { start, end, limit: "50", sort: "desc" };
    if (symbols?.length) params.symbols = symbols.join(",");
    if (pageToken) params.page_token = pageToken;
    const json = await throttledGet<{ news: NewsItem[]; next_page_token: string | null }>(
      DATA_URL,
      "/v1beta1/news",
      params
    );
    out.push(...json.news);
    pageToken = json.next_page_token ?? undefined;
  } while (pageToken);
  return out;
}

export interface CalendarDay {
  date: string; // YYYY-MM-DD
  open: string; // HH:MM ET
  close: string; // HH:MM ET (13:00 on half days)
}

/** NYSE trading calendar (Alpaca trading API, works with the same paper keys). */
export async function fetchTradingCalendar(start: string, end: string): Promise<CalendarDay[]> {
  const json = await throttledGet<CalendarDay[]>(TRADING_URL, "/v2/calendar", { start, end });
  return json.map((d) => ({ date: d.date, open: d.open, close: d.close }));
}
