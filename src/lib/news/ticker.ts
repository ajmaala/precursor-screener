import type { NewsHeadline } from "@/types/news";
import { tagHeadline } from "./keywords";
import { fetchFinnhubNews } from "./finnhub";
import { lookupSymbols } from "@/lib/data/tradingview";
import { getCikForSymbol } from "@/lib/company/secEdgar";

/**
 * Latest news for one ticker, newest first, merged from several free sources because no single
 * free feed is complete (seen live: Alpaca's feed had nothing on JAGX's +109% day, while Yahoo
 * carried the 9:00 ET press release that moved it):
 *   - Alpaca news API (Benzinga + partners): includes full article text (include_content).
 *   - Yahoo Finance RSS: company press releases (wires) with a summary paragraph.
 *   - Yahoo Finance search news: adds MT Newswires, GuruFocus, etc.
 *   - TradingView news: wires + Reuters + TradingView recaps, with full article text via its
 *     story endpoint (fetched for the newest stories only).
 *   - SEC EDGAR filings (8-K items, offerings, shelf registrations): the primary source,
 *     often the only "news" behind a small-cap move.
 *   - Google News: aggregates Benzinga, Stock Titan, GlobeNewswire, PR Newswire and others.
 *   - Finnhub company news when FINNHUB_API_KEY is set.
 * Duplicates (same story from several sources) are merged, keeping the richest text.
 * Not disk-cached: this is "latest news"; a 2-minute memo stops refresh bursts.
 */

export interface TickerHeadline extends NewsHeadline {
  summary: string | null;
  /** Article body as plain text when the source provides it (Alpaca, TradingView), else null. */
  content: string | null;
  /** TradingView story id, used to fetch the full article body on demand. */
  tvStoryId?: string;
}

const memo = new Map<string, { at: number; items: Promise<TickerHeadline[]> }>();
const MEMO_TTL_MS = 2 * 60_000;
const CONTENT_MAX_CHARS = 6000;

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function make(
  headline: string,
  source: string,
  url: string,
  publishedAt: string,
  summary: string | null,
  content: string | null
): TickerHeadline {
  return {
    headline,
    source,
    url,
    publishedAt,
    tags: tagHeadline(headline),
    summary: summary || null,
    content: content ? content.slice(0, CONTENT_MAX_CHARS) : null,
  };
}

// --- Alpaca -------------------------------------------------------------------------------

interface AlpacaNewsItem {
  headline: string;
  source: string;
  url: string | null;
  created_at: string;
  summary: string;
  content?: string;
}

async function fetchAlpacaNews(symbol: string, limit: number): Promise<TickerHeadline[]> {
  if (!process.env.ALPACA_API_KEY_ID || !process.env.ALPACA_API_SECRET_KEY) return [];
  const qs = new URLSearchParams({
    symbols: symbol,
    limit: String(Math.min(limit, 50)),
    sort: "desc",
    include_content: "true",
  });
  const res = await fetch(`https://data.alpaca.markets/v1beta1/news?${qs.toString()}`, {
    headers: {
      "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID,
      "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET_KEY,
    },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Alpaca news error: HTTP ${res.status}`);
  const json = (await res.json()) as { news?: AlpacaNewsItem[] };
  return (json.news ?? [])
    .filter((n) => n.headline)
    .map((n) =>
      make(n.headline, n.source || "Benzinga", n.url ?? "", n.created_at, n.summary, n.content ? htmlToText(n.content) : null)
    );
}

// --- Yahoo ----------------------------------------------------------------------------------

const YAHOO_HEADERS = { "User-Agent": "Mozilla/5.0" };

function xmlField(item: string, tag: string): string | null {
  const m = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return null;
  return htmlToText(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, ""));
}

async function fetchYahooRss(symbol: string): Promise<TickerHeadline[]> {
  const qs = new URLSearchParams({ s: symbol.replace(/\./g, "-"), region: "US", lang: "en-US" });
  const res = await fetch(`https://feeds.finance.yahoo.com/rss/2.0/headline?${qs.toString()}`, {
    headers: YAHOO_HEADERS,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Yahoo RSS error: HTTP ${res.status}`);
  const xml = await res.text();
  const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  return items.flatMap((item) => {
    const title = xmlField(item, "title");
    const date = xmlField(item, "pubDate");
    if (!title || !date || Number.isNaN(Date.parse(date))) return [];
    return [make(title, "Yahoo Finance", xmlField(item, "link") ?? "", new Date(date).toISOString(), xmlField(item, "description"), null)];
  });
}

interface YahooSearchNews {
  title: string;
  publisher: string;
  link: string;
  providerPublishTime: number;
}

async function fetchYahooSearch(symbol: string): Promise<TickerHeadline[]> {
  const qs = new URLSearchParams({ q: symbol, newsCount: "20", quotesCount: "0" });
  const res = await fetch(`https://query1.finance.yahoo.com/v1/finance/search?${qs.toString()}`, {
    headers: YAHOO_HEADERS,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Yahoo search error: HTTP ${res.status}`);
  const json = (await res.json()) as { news?: YahooSearchNews[] };
  return (json.news ?? [])
    .filter((n) => n.title && n.providerPublishTime)
    .map((n) => make(n.title, n.publisher || "Yahoo Finance", n.link ?? "", new Date(n.providerPublishTime * 1000).toISOString(), null, null));
}

// --- TradingView ----------------------------------------------------------------------------

const TV_NEWS = "https://news-headlines.tradingview.com/v2";
const TV_FULL_TEXT_STORIES = 8;

interface TvHeadline {
  id: string;
  title: string;
  published: number;
  source?: string;
  provider?: string;
  storyPath?: string;
}

async function tvExchangeFor(symbol: string): Promise<string | null> {
  try {
    const [row] = await lookupSymbols([symbol]);
    return row && row.symbol === symbol ? row.exchange : null;
  } catch {
    return null;
  }
}

async function fetchTradingViewNews(symbol: string): Promise<TickerHeadline[]> {
  const exchange = await tvExchangeFor(symbol);
  if (!exchange) return [];
  const qs = new URLSearchParams({ client: "web", lang: "en", symbol: `${exchange}:${symbol}` });
  const res = await fetch(`${TV_NEWS}/headlines?${qs.toString()}`, { headers: YAHOO_HEADERS, cache: "no-store" });
  if (!res.ok) throw new Error(`TradingView news error: HTTP ${res.status}`);
  const json = (await res.json()) as { items?: TvHeadline[] };
  return (json.items ?? [])
    .filter((n) => n.title && n.published)
    .slice(0, 60)
    .map((n) => ({
      ...make(
        n.title,
        n.source || "TradingView",
        n.storyPath ? `https://www.tradingview.com${n.storyPath}` : "",
        new Date(n.published * 1000).toISOString(),
        null,
        null
      ),
      tvStoryId: n.id,
    }));
}

/** TradingView's story body is a small AST of nodes with string leaves. */
function astText(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(astText).join(" ");
  if (node && typeof node === "object" && "children" in node) {
    return astText((node as { children: unknown }).children);
  }
  return "";
}

async function fetchTradingViewStory(id: string): Promise<{ summary: string | null; content: string | null }> {
  const qs = new URLSearchParams({ id, lang: "en" });
  const res = await fetch(`${TV_NEWS}/story?${qs.toString()}`, { headers: YAHOO_HEADERS, cache: "no-store" });
  if (!res.ok) return { summary: null, content: null };
  const json = (await res.json()) as { shortDescription?: string; astDescription?: unknown };
  const content = astText(json.astDescription).replace(/\s+/g, " ").trim();
  return { summary: json.shortDescription || null, content: content || null };
}

// --- SEC EDGAR filings ----------------------------------------------------------------------

const SEC_UA = process.env.SEC_EDGAR_USER_AGENT || "Precursor-App (unconfigured-contact@example.com)";

const SEC_FORMS: Record<string, string> = {
  "8-K": "current report",
  "6-K": "foreign issuer report",
  "424B5": "prospectus supplement, public offering of shares",
  "424B4": "prospectus, public offering of shares",
  "424B3": "prospectus, resale or offering of shares",
  "S-1": "registration statement, stock offering",
  "S-1/A": "registration statement (amended), stock offering",
  "S-3": "Form S-3 shelf registration",
  "S-3/A": "Form S-3 shelf registration (amended)",
  "F-3": "shelf registration",
  "SC 13D": "activist or 5%+ holder stake",
  "SC 13D/A": "activist or 5%+ holder stake (amended)",
  "SC 13G": "5%+ passive holder stake",
  "10-Q": "quarterly report",
  "10-K": "annual report",
  "NT 10-Q": "late quarterly report notice",
  "NT 10-K": "late annual report notice",
};

const SEC_8K_ITEMS: Record<string, string> = {
  "1.01": "Material agreement",
  "1.02": "Agreement terminated",
  "1.03": "Bankruptcy",
  "2.01": "Acquisition or disposition completed",
  "2.02": "Earnings results",
  "2.03": "New debt obligation",
  "3.01": "Delisting notice",
  "3.02": "Unregistered share sale",
  "3.03": "Change to shareholder rights",
  "4.01": "Auditor change",
  "5.01": "Change in control",
  "5.02": "Executive or director change",
  "5.03": "Charter amendment",
  "5.07": "Shareholder vote results",
  "7.01": "Reg FD disclosure",
  "8.01": "Other events",
};

interface SecRecent {
  accessionNumber: string[];
  acceptanceDateTime: string[];
  form: string[];
  items?: string[];
  primaryDocument: string[];
}

async function fetchSecFilings(symbol: string): Promise<TickerHeadline[]> {
  const cik = await getCikForSymbol(symbol);
  if (!cik) return [];
  const res = await fetch(`https://data.sec.gov/submissions/CIK${cik.padStart(10, "0")}.json`, {
    headers: { "User-Agent": SEC_UA },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`SEC filings error: HTTP ${res.status}`);
  const recent = ((await res.json()) as { filings?: { recent?: SecRecent } }).filings?.recent;
  if (!recent) return [];
  const cutoff = Date.now() - 45 * 86_400_000;
  const out: TickerHeadline[] = [];
  for (let i = 0; i < recent.form.length && out.length < 15; i++) {
    const kind = SEC_FORMS[recent.form[i]];
    const at = Date.parse(recent.acceptanceDateTime[i]);
    if (!kind || Number.isNaN(at)) continue;
    if (at < cutoff) break; // newest first
    const items = (recent.items?.[i] ?? "")
      .split(",")
      .map((c) => SEC_8K_ITEMS[c.trim()])
      .filter(Boolean);
    const title = `SEC ${recent.form[i]}: ${items.length ? items.join(", ") : kind}`;
    const acc = recent.accessionNumber[i].replace(/-/g, "");
    out.push(
      make(title, "SEC EDGAR", `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/${recent.primaryDocument[i]}`, new Date(at).toISOString(), null, null)
    );
  }
  return out;
}

// --- Google News ----------------------------------------------------------------------------

/** Legal suffixes that headlines usually drop ("Tesla, Inc." is written "Tesla"). */
const DROPPABLE_SUFFIX = /^(?:inc|corp|corporation|co|company|ltd|limited|plc|sa|nv|ag|se|lp|llc|class)\.?$/i;

/**
 * A phrase specific enough to identify the company in a headline: the first two words of its
 * name ("Galaxy Payroll", "Jaguar Health"), or the first word alone when the second is only a
 * legal suffix. One generic word is not enough: matching on "Galaxy" pulled in articles about
 * a different company, and "Founder" matched "Co-Founder".
 */
function companyPhrase(name: string): string | null {
  const words = name
    .replace(/[^A-Za-z0-9&' .-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  if (words.length >= 2 && !DROPPABLE_SUFFIX.test(words[1])) return `${words[0]} ${words[1]}`;
  return words[0].length >= 5 ? words[0] : null;
}

/** True when a headline really is about this ticker: its symbol or its company phrase. */
function mentionMatcher(symbol: string, phrase: string | null): (title: string) => boolean {
  const sym = symbol.replace(/\./g, "\\.");
  // Short tickers are often ordinary words (ON, ALL, NOW), so require "(SYM)", "$SYM" or ": SYM".
  const symbolRe =
    symbol.length >= 4
      ? new RegExp(`(?<![A-Za-z0-9])${sym}(?![A-Za-z0-9])`)
      : new RegExp(`(?:\\(|\\$|:\\s?)${sym}(?![A-Za-z0-9])`);
  const escaped = phrase ? phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : null;
  const phraseRe = escaped ? new RegExp(`(?<![A-Za-z-])${escaped}(?![A-Za-z])`, "i") : null;
  // The same letters on a foreign exchange are a different company: "(KLSE:OMH)", "CHIA:OMH".
  const foreignRe = new RegExp(
    `\\b(?!NASDAQ\\b|NYSE\\b|AMEX\\b|NYSEAMERICAN\\b|NYSEMKT\\b|OTC\\b)[A-Z]{2,12}\\s?:\\s?${sym}(?![A-Za-z0-9])`
  );
  return (title) => (!foreignRe.test(title) && symbolRe.test(title)) || Boolean(phraseRe?.test(title));
}

async function fetchGoogleNews(symbol: string): Promise<TickerHeadline[]> {
  const [row] = await lookupSymbols([symbol]).catch(() => []);
  const phrase = row?.symbol === symbol ? companyPhrase(row.name) : null;
  const q = phrase ? `"${symbol}" OR "${phrase}" stock when:7d` : `"${symbol}" stock when:7d`;
  const qs = new URLSearchParams({ q, hl: "en-US", gl: "US", ceid: "US:en" });
  const res = await fetch(`https://news.google.com/rss/search?${qs.toString()}`, { headers: YAHOO_HEADERS, cache: "no-store" });
  if (!res.ok) throw new Error(`Google News error: HTTP ${res.status}`);
  const xml = await res.text();
  const mentions = { test: mentionMatcher(symbol, phrase) };
  return (xml.match(/<item>[\s\S]*?<\/item>/gi) ?? []).flatMap((item) => {
    const rawTitle = xmlField(item, "title");
    const date = xmlField(item, "pubDate");
    if (!rawTitle || !date || Number.isNaN(Date.parse(date))) return [];
    // Google appends " - Publisher"; search results are noisy, so require a real mention.
    const split = rawTitle.lastIndexOf(" - ");
    const title = split > 0 ? rawTitle.slice(0, split) : rawTitle;
    const publisher = split > 0 ? rawTitle.slice(split + 3) : "Google News";
    // Also drop quote/profile pages that Google indexes as "news" ("... latest stock news and headlines").
    if (
      !mentions.test(title) ||
      /stock price|share price|stock quote|quote & history|latest stock news|news and headlines|stock forecast|historical prices|options chain|stock valuation|stock analysis|peer comparison/i.test(title)
    ) {
      return [];
    }
    return [make(title, publisher, xmlField(item, "link") ?? "", new Date(date).toISOString(), null, null)];
  });
}

// --- Finnhub --------------------------------------------------------------------------------

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

async function fetchFinnhub(symbol: string): Promise<TickerHeadline[]> {
  if (!process.env.FINNHUB_API_KEY) return [];
  const items = await fetchFinnhubNews(symbol, isoDaysAgo(30), isoDaysAgo(0));
  return items.map((h) => ({ ...h, summary: null, content: null }));
}

// --- Merge ----------------------------------------------------------------------------------

/** Same story from different sources: compare normalized titles (wires truncate with "..."). */
function storyKey(headline: string): string {
  return headline
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 60);
}

function richness(h: TickerHeadline): number {
  return (h.content ? 2 : 0) + (h.summary ? 1 : 0);
}

async function loadNews(symbol: string, limit: number): Promise<TickerHeadline[]> {
  const sources: [string, Promise<TickerHeadline[]>][] = [
    ["Alpaca", fetchAlpacaNews(symbol, limit)],
    ["Yahoo RSS", fetchYahooRss(symbol)],
    ["Yahoo search", fetchYahooSearch(symbol)],
    ["TradingView", fetchTradingViewNews(symbol)],
    ["SEC filings", fetchSecFilings(symbol)],
    ["Google News", fetchGoogleNews(symbol)],
    ["Finnhub", fetchFinnhub(symbol)],
  ];
  const results = await Promise.all(
    sources.map(([name, p]) =>
      p.catch((err) => {
        console.error(`[news] ${name} failed for ${symbol}:`, err instanceof Error ? err.message : err);
        return [] as TickerHeadline[];
      })
    )
  );

  const byStory = new Map<string, TickerHeadline>();
  for (const item of results.flat()) {
    const key = storyKey(item.headline);
    const existing = byStory.get(key);
    if (!existing) {
      byStory.set(key, item);
      continue;
    }
    // Keep the earliest timestamp (first time the story hit the tape) and the richest text.
    const best = richness(item) > richness(existing) ? { ...item } : { ...existing };
    best.publishedAt = item.publishedAt < existing.publishedAt ? item.publishedAt : existing.publishedAt;
    best.summary = best.summary ?? item.summary ?? existing.summary;
    best.content = best.content ?? item.content ?? existing.content;
    best.tvStoryId = best.tvStoryId ?? item.tvStoryId ?? existing.tvStoryId;
    byStory.set(key, best);
  }

  const merged = [...byStory.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit);

  // Read the full article for the newest stories that only have a headline/summary so far.
  const needBody = merged.filter((h) => !h.content && h.tvStoryId).slice(0, TV_FULL_TEXT_STORIES);
  await Promise.all(
    needBody.map(async (h) => {
      try {
        const story = await fetchTradingViewStory(h.tvStoryId!);
        h.content = story.content ? story.content.slice(0, CONTENT_MAX_CHARS) : null;
        h.summary = h.summary ?? story.summary;
      } catch {
        // headline-only is fine
      }
    })
  );
  return merged;
}

export function getTickerNews(symbol: string, limit = 50): Promise<TickerHeadline[]> {
  const key = `${symbol}:${limit}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.items;
  const items = loadNews(symbol, limit);
  memo.set(key, { at: Date.now(), items });
  items.catch(() => memo.delete(key));
  return items;
}
