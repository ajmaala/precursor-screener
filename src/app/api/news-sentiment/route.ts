import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import type { NewsHeadline } from "@/types/news";

/**
 * Classifies each headline as positive/negative/neutral FOR THE COMPANY'S BUSINESS — a news
 * sentiment rating, not a stock price prediction. This distinction is deliberate: the user
 * asked for "a rating thinking if it's gonna go up or not," which is a directional price call
 * and conflicts with this project's existing "no buy signals/predictions" stance (see
 * MASTER_PROMPT.md Risk & framing, driven by the high-risk target audience). Sentiment-of-news
 * is a different, defensible claim — whether the news itself is favorable or unfavorable — and
 * the system prompt below is written to keep the model from crossing that line.
 */

const SYSTEM_PROMPT = `You rate news headlines for sentiment. For each headline, classify whether the news is generally POSITIVE, NEGATIVE, or NEUTRAL for the company's underlying business or valuation (e.g. an FDA approval is positive, a lawsuit is negative, a routine analyst note might be neutral).

Strict rules:
- You are rating the news itself, not predicting what the stock price will do. Never say the stock will go up or down, never give a probability of a price move.
- Base the rating only on the headline text given — don't assume facts not stated.
- Respond with exactly one line per headline, in this exact format, one per line, no other text:
INDEX|SENTIMENT|one-line reason
where INDEX is the 0-based index of the headline, SENTIMENT is exactly "positive", "negative", or "neutral", and the reason is under 15 words.`;

export async function POST(req: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not configured on the server." },
      { status: 500 }
    );
  }

  let body: { headlines?: NewsHeadline[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const headlines = body.headlines ?? [];
  if (headlines.length === 0) {
    return NextResponse.json({ sentiments: {} });
  }

  const anthropic = new Anthropic({ apiKey });
  const list = headlines.map((h, i) => `${i}: ${h.headline}`).join("\n");

  try {
    const message = await anthropic.messages.create({
      model: "claude-sonnet-5",
      max_tokens: 800,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: `Rate these headlines:\n\n${list}` }],
    });

    const text = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    const sentiments: Record<string, { sentiment: string; reason: string }> = {};
    for (const line of text.split("\n")) {
      const match = line.match(/^(\d+)\|(positive|negative|neutral)\|(.+)$/i);
      if (!match) continue;
      const [, indexStr, sentiment, reason] = match;
      const headline = headlines[Number(indexStr)];
      if (headline) {
        sentiments[headline.url] = { sentiment: sentiment.toLowerCase(), reason: reason.trim() };
      }
    }

    return NextResponse.json({ sentiments });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error calling Claude.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
