import type { MarketRow } from "@/types/market";
import type { NewsHeadline } from "@/types/news";
import { keywordRegex } from "./keywords";

/**
 * Headline signal for the ticker page: scores recent headlines bullish/bearish with a
 * transparent rule list, weights them by recency, and checks whether today's price action
 * agrees. Deliberately a news-sentiment read, NOT a buy/sell recommendation (see
 * MASTER_PROMPT.md "Risk & framing"): good news on a small cap can still dump on an offering,
 * so the panel shows its reasons and the market's reaction instead of a verdict to act on.
 *
 * Weights started hand-written and were then adjusted against the health catalyst study
 * (data/catalyst-study.json and data/proposed-signal-weights.json: 559 small-cap health stocks,
 * 2026-04-30 to 2026-11-24, 10,773 news days, 146 one-day gains of +40% or more). That sample is
 * thin (most categories have a handful of booms), so only changes with a decent count behind
 * them were applied, and less far than the raw numbers suggest. Each changed rule says why.
 */

interface Rule {
  phrases: string[];
  weight: number;
  reason: string;
  /** Only match in the headline: phrases that are routine boilerplate inside article bodies. */
  headlineOnly?: boolean;
  /** Extra raw patterns for things phrases can't express (e.g. dollar amounts). */
  regex?: RegExp[];
  /** Skip the rule when the headline also matches this (context that changes the meaning). */
  unless?: RegExp;
}

const RULES: Rule[] = [
  // Bullish
  { phrases: ["fda approval", "fda approves", "receives fda", "granted approval"], weight: 3, reason: "Regulatory approval" },
  { phrases: ["met primary endpoint", "positive topline", "positive results", "positive data"], weight: 3, reason: "Positive trial/clinical data" },
  { phrases: ["breakthrough therapy", "fast track", "orphan drug designation"], weight: 1.5, reason: "FDA designation" },
  { phrases: ["to be acquired", "agrees to be acquired", "acquired by", "buyout offer", "takeover offer", "go-private"], weight: 3, reason: "Being acquired (buyout premium)" },
  // Analyst opinions barely move these stocks: bullish ratings/initiations 0 booms in 460 news
  // days, price-target raises 0 in 192, upgrades 2 in 94. Kept as mild positives only.
  { phrases: ["upgrade", "upgraded to buy", "upgraded to outperform"], weight: 1.5, reason: "Analyst upgrade" },
  { phrases: ["raises price target", "raised price target", "price target raised", "boosts price target", "lifts price target"], weight: 1, reason: "Price target raised" },
  { phrases: ["initiates coverage with buy", "initiates bullish", "bullish rating", "with buy rating", "outperform rating", "overweight rating"], weight: 0.5, reason: "Bullish analyst rating" },
  { phrases: ["beats estimates", "tops estimates", "beat expectations", "record revenue", "record quarter"], weight: 2, reason: "Earnings beat / record results" },
  { phrases: ["raises guidance", "raises outlook", "raises forecast", "boosts guidance"], weight: 2, reason: "Guidance raised" },
  { phrases: ["wins contract", "awarded contract", "contract award", "secures order", "receives order", "purchase order", "supply agreement"], weight: 1.5, reason: "New contract/order" },
  // Headline only: a partnership in the headline boomed 3 times in 212 news days (about 3x the
  // base rate); the word appearing only in the article body, 1 in 541 (below the base rate).
  { phrases: ["partnership", "collaboration", "strategic alliance", "joint venture", "licensing agreement"], weight: 1, reason: "Partnership", headlineOnly: true },
  { phrases: ["share repurchase", "buyback", "repurchase program"], weight: 1, reason: "Buyback" },
  { phrases: ["insider buying", "ceo buys", "director buys", "purchases shares"], weight: 1, reason: "Insider buying" },
  { phrases: ["short squeeze"], weight: 1, reason: "Short-squeeze chatter" },
  {
    phrases: ["powers", "deploys", "selected by", "chosen by", "signs agreement", "definitive agreement", "letter of intent", "memorandum of understanding", "launches platform", "goes live", "commercial launch", "first commercial"],
    weight: 1.5,
    reason: "Business win / deployment",
  },
  {
    // A dollar figure in the headline (deal size, order value, funding) is what small-cap
    // traders key on, e.g. "Powers Over $25 Million in Insured ALCI Credits".
    phrases: [],
    regex: [/\$\s?\d[\d,.]*\s?(?:million|billion|mm|bn|m|b)\b/i],
    weight: 1,
    reason: "Dollar-sized deal/funding",
    headlineOnly: true,
    // A dollar figure in an offering, debt or earnings headline is not a deal.
    unless: /\b(?:offering|registered direct|private placement|at-the-market|warrants?|notes|debt|loan|net loss|revenue|earnings|results|quarter|q[1-4])\b/i,
  },
  {
    phrases: ["non-dilutive", "credit facility", "secures financing", "secures funding", "receives funding", "grant award", "awarded grant", "insured credits", "tax credits"],
    weight: 1.5,
    reason: "Non-dilutive funding/assets",
  },
  {
    // 5 booms in 225 news days (about 5x the base rate) without a matching rise in big drops.
    phrases: ["artificial intelligence", "ai-powered", "blockchain", "bitcoin treasury", "crypto treasury", "digital asset treasury", "quantum", "stablecoin", "nuclear", "drone"],
    weight: 1.5,
    reason: "Hot-sector theme",
  },
  {
    // Private placements behaved differently from public offerings: 6 booms in 86 news days
    // (7%), against 0 in 174 for public / registered-direct / ATM deals. Still dilution, and big
    // drops were also more common than usual, so only a small positive.
    phrases: ["private placement", "pipe financing", "pipe offering"],
    weight: 0.5,
    reason: "Private placement / PIPE",
  },
  {
    phrases: ["successfully completes", "completes enrollment", "completed enrollment", "process validation", "submits nda", "nda submission", "files nda", "pdufa date", "pivotal trial", "key milestone"],
    weight: 1.5,
    reason: "Development milestone",
  },
  // Bearish
  // Public / registered-direct / ATM offerings: 0 booms in 174 news days and 9% fell 20%+ that
  // day (about 5x the usual rate). Private placements are scored separately above.
  { phrases: ["public offering", "priced offering", "pricing of", "registered direct", "at-the-market", "atm offering", "stock offering", "secondary offering", "proposed offering"], weight: -2.5, reason: "Share offering (dilution)" },
  { phrases: ["dilution", "warrant exercise", "warrant inducement", "convertible notes", "equity line"], weight: -2, reason: "Dilution risk", headlineOnly: true },
  // A shelf is permission to sell later, not a sale: only 4% of 49 news days fell 20%+.
  { phrases: ["shelf registration", "form s-3", "s-3 registration", "files s-3", "mixed shelf"], weight: -1.5, reason: "Shelf registration (future dilution)" },
  // 22% of 18 "strategic alternatives" news days fell 20%+ and none boomed (small sample).
  { phrases: ["strategic alternatives", "strategic review", "exploring alternatives", "explore strategic"], weight: -1, reason: "Strategic review" },
  // Reverse splits are deliberately NOT scored: they're mechanical (often to keep the listing)
  // and frequently precede big low-float moves; the user flagged scoring them bearish as wrong.
  { phrases: ["delisting notice", "deficiency notice", "non-compliance", "noncompliance", "to be delisted", "delisting determination"], weight: -2.5, reason: "Listing compliance problem", headlineOnly: true },
  { phrases: ["bankruptcy", "chapter 11", "going concern", "insolvency"], weight: -3, reason: "Bankruptcy/going-concern risk" },
  { phrases: ["complete response letter", "crl", "fda rejects", "fails to meet", "did not meet", "trial halted", "clinical hold"], weight: -3, reason: "Regulatory/clinical setback" },
  // Downgrades are the one analyst action that matters: 11% of 92 news days fell 20%+ (about
  // 6x the usual rate). Clinical setbacks are worse still (20–38%), already at the maximum.
  { phrases: ["downgrade", "downgraded"], weight: -2.5, reason: "Analyst downgrade" },
  { phrases: ["lowers price target", "cuts price target", "price target lowered", "price target cut", "slashes price target"], weight: -1.5, reason: "Price target cut" },
  { phrases: ["sell rating", "underperform rating", "underweight rating", "bearish rating"], weight: -1.5, reason: "Bearish analyst rating" },
  { phrases: ["misses estimates", "misses expectations", "missed estimates", "revenue miss", "earnings miss"], weight: -2, reason: "Earnings miss" },
  { phrases: ["cuts guidance", "lowers guidance", "lowers outlook", "cuts outlook", "withdraws guidance"], weight: -2, reason: "Guidance cut" },
  // Mostly law-firm "investigation" press releases, which are noise: under 1% of 162 news
  // days fell 20%+, below the usual rate.
  { phrases: ["lawsuit", "class action", "sec investigation", "subpoena", "fraud"], weight: -0.5, reason: "Legal/regulatory trouble" },
  { phrases: ["recall"], weight: -1.5, reason: "Product recall" },
  { phrases: ["resigns", "steps down", "terminated"], weight: -1, reason: "Executive departure" },
  { phrases: ["layoffs", "restructuring", "workforce reduction"], weight: -0.5, reason: "Layoffs/restructuring" },
];

const COMPILED = RULES.map((r) => ({ ...r, patterns: [...r.phrases.map(keywordRegex), ...(r.regex ?? [])] }));

/**
 * Market roundups ("Top Premarket Gainers", "Morning Market Movers: A, B, C", "12 Health Care
 * Stocks Moving...") list many tickers and explain nothing: never scored, never an explanation.
 */
const ROUNDUP = /\b(?:movers|gainers|losers|decliners|most active|stocks (?:moving|to watch|on the move|that are moving)|see big swings|52-week (?:highs|lows))\b/i;

/**
 * Reaction pieces ("Why is X stock sliding today?") describe a move rather than cause it. They
 * still count as coverage, but a real catalyst headline is preferred when quoting the news.
 */
const REACTION = /^(?:why|here's why|what's going on with|what is going on with)\b|\b(?:shares|stock) (?:are|is) (?:trading|moving|soaring|surging|jumping|plunging|falling|sliding|tumbling|rising)\b|\bstock (?:soars|surges|jumps|plunges|falls|slides|tumbles|rockets|skyrockets)\b/i;

/** Coverage that says outright there is nothing behind the move ("...Without Company News"). */
const NO_NEWS = /\bwithout (?:any |apparent |company |clear |obvious |specific )*(?:news|catalyst)\b|\bno (?:apparent |company |clear |obvious |specific )*(?:news|catalyst|reason)\b|\bfor no (?:apparent |clear |obvious )?reason\b|\bunexplained\b/i;

/** Article text counts for half as much as the headline. */
const BODY_WEIGHT = 0.5;
const BODY_LEDE_CHARS = 1500;

/**
 * The part of an article worth scoring: summary + the opening of the body, cut before the
 * boilerplate (safe-harbor risk language mentions offerings/dilution/bankruptcy in almost
 * every small-cap press release, which would make everything look bearish).
 */
function articleLede(n: SignalInput): string {
  let body = n.content ?? "";
  // Case-sensitive "About X" (the company boilerplate heading), case-insensitive safe-harbor.
  const cut = body.search(/[Ff]orward-[Ll]ooking [Ss]tatements|[Ss]afe [Hh]arbor|\bAbout [A-Z][A-Za-z]/);
  if (cut > 200) body = body.slice(0, cut);
  return `${n.summary ?? ""} ${body.slice(0, BODY_LEDE_CHARS)}`.trim();
}

export type SignalInput = NewsHeadline & { summary?: string | null; content?: string | null };

export interface ScoredHeadline {
  headline: string;
  url: string;
  publishedAt: string;
  score: number; // raw rule score before recency weighting
  recency: number; // 0-1 multiplier
  reasons: string[];
  readArticle: boolean; // whether article text (not just the headline) was available
}

export type SignalLabel = "Unexplained move" | "Bullish news" | "Bearish news" | "Mixed news" | "No clear catalyst" | "No recent news";

export interface HeadlineSignal {
  label: SignalLabel;
  score: number; // recency-weighted sum
  strength: number; // 0-1, for the meter
  headlines: ScoredHeadline[]; // the ones that matched a rule, newest first
  considered: number; // recent headlines looked at
  latestAt: string | null;
  reaction: { text: string; tone: "agree" | "disagree" | "neutral" } | null;
  warnings: string[]; // dilution/delisting-type red flags, always surfaced
  /** Context about today's move vs. today's news (e.g. a big move with no news in any feed). */
  note: string | null;
  articlesRead: number;
}

function recencyWeight(iso: string, now: number): number {
  const hours = (now - new Date(iso).getTime()) / 3_600_000;
  if (hours <= 24) return 1;
  if (hours <= 72) return 0.6;
  if (hours <= 7 * 24) return 0.3;
  return 0.1;
}

const RED_FLAG_REASONS = new Set([
  "Share offering (dilution)",
  "Dilution risk",
  "Shelf registration (future dilution)",
  "Listing compliance problem",
  "Bankruptcy/going-concern risk",
]);

export function computeHeadlineSignal(news: SignalInput[], row: MarketRow | null, now = Date.now()): HeadlineSignal {
  const cutoff = now - 14 * 24 * 3_600_000;
  const recent = news
    .filter((n) => new Date(n.publishedAt).getTime() >= cutoff)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, 15);

  const scored: ScoredHeadline[] = [];
  const warnings = new Set<string>();
  for (const n of recent) {
    if (ROUNDUP.test(n.headline)) continue;
    let score = 0;
    const reasons: string[] = [];
    const lede = articleLede(n);
    for (const rule of COMPILED) {
      if (rule.unless?.test(n.headline)) continue;
      if (rule.patterns.some((re) => re.test(n.headline))) {
        score += rule.weight;
        reasons.push(rule.reason);
        if (RED_FLAG_REASONS.has(rule.reason)) warnings.add(rule.reason);
      } else if (!rule.headlineOnly && lede && rule.patterns.some((re) => re.test(lede))) {
        score += rule.weight * BODY_WEIGHT;
        reasons.push(`${rule.reason} (in article)`);
        if (RED_FLAG_REASONS.has(rule.reason)) warnings.add(rule.reason);
      }
    }
    if (reasons.length > 0) {
      scored.push({
        headline: n.headline,
        url: n.url,
        publishedAt: n.publishedAt,
        score,
        recency: recencyWeight(n.publishedAt, now),
        reasons,
        readArticle: Boolean(n.content || n.summary),
      });
    }
  }

  const total = scored.reduce((sum, h) => sum + h.score * h.recency, 0);
  const label: SignalLabel =
    recent.length === 0
      ? "No recent news"
      : scored.length === 0
        ? "No clear catalyst"
        : total >= 1.5
          ? "Bullish news"
          : total <= -1.5
            ? "Bearish news"
            : "Mixed news";

  // Does the tape agree with the headlines? Uses today's move, pre-market and rel. volume.
  let reaction: HeadlineSignal["reaction"] = null;
  if (row && (label === "Bullish news" || label === "Bearish news")) {
    const move = row.premarketChangePct != null && Math.abs(row.premarketChangePct) > Math.abs(row.changePct)
      ? row.premarketChangePct
      : row.changePct;
    const heavy = (row.relativeVolume ?? 0) >= 2;
    const pct = `${move >= 0 ? "+" : ""}${(move * 100).toFixed(1)}%`;
    const bullish = label === "Bullish news";
    if (Math.abs(move) < 0.01) {
      reaction = { text: `Price flat (${pct}) — market hasn't reacted yet.`, tone: "neutral" };
    } else if ((move > 0) === bullish) {
      reaction = {
        text: `Price ${bullish ? "up" : "down"} ${pct}${heavy ? " on heavy volume" : ""} — market is agreeing with the news.`,
        tone: "agree",
      };
    } else {
      reaction = {
        text: `Price ${move > 0 ? "up" : "down"} ${pct} despite ${bullish ? "bullish" : "bearish"} headlines — market is not confirming.`,
        tone: "disagree",
      };
    }
  }

  // Is today's move explained by fresh news? Flags big moves with nothing in any feed, which
  // usually means low-float momentum, a filing, or news our sources don't carry.
  let note: string | null = null;
  let unexplained = false;
  if (row) {
    // Describe whichever is bigger: the regular-session move or today's pre-market move.
    const pm = row.premarketChangePct ?? 0;
    const usePm = Math.abs(pm) > Math.abs(row.changePct);
    const moveValue = usePm ? pm : row.changePct;
    const pct = `${moveValue >= 0 ? "+" : ""}${(moveValue * 100).toFixed(1)}%${usePm ? " pre-market" : ""}`;
    if (Math.abs(moveValue) >= 0.1) {
      const fresh = recent.filter(
        (n) => !ROUNDUP.test(n.headline) && now - new Date(n.publishedAt).getTime() <= 30 * 3_600_000
      );
      const scoreOf = new Map(scored.map((h) => [h.headline, Math.abs(h.score)]));
      const saysNoNews = fresh.find((n) => NO_NEWS.test(n.headline));
      // What counts as an explanation: a company announcement or filing, or a "why is it
      // moving" piece only when a catalyst was actually identified in it.
      const primary = fresh.filter(
        (n) => !NO_NEWS.test(n.headline) && (!REACTION.test(n.headline) || scoreOf.has(n.headline))
      );
      if (primary.length > 0) {
        // Quote the likeliest catalyst: highest rule score first, newest first among equals.
        const best = [...primary].sort((a, b) => (scoreOf.get(b.headline) ?? 0) - (scoreOf.get(a.headline) ?? 0))[0];
        note = `Fresh news in the last 30h alongside a ${pct} move: "${best.headline}"`;
        if (saysNoNews) note += ` Other coverage says there is no company news behind it: "${saysNoNews.headline}"`;
      } else if (saysNoNews) {
        unexplained = true;
        note = `Coverage of this ${pct} move says there is no company news behind it: "${saysNoNews.headline}"`;
      } else if (fresh.length > 0) {
        note = `Only "why is it moving" coverage found for this ${pct} move, with no company announcement or filing: "${fresh[0].headline}". Read it before trusting the move.`;
      } else {
        unexplained = true;
        note = `Big move (${pct}) with no fresh headline or filing in any source. Older headlines below did not cause it.`;
      }
    }
  }

  return {
    label: unexplained ? "Unexplained move" : label,
    score: total,
    note,
    articlesRead: recent.filter((n) => n.content || n.summary).length,
    strength: Math.min(1, Math.abs(total) / 6),
    headlines: scored,
    considered: recent.length,
    latestAt: recent[0]?.publishedAt ?? null,
    reaction,
    warnings: [...warnings],
  };
}
