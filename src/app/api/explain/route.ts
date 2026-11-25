import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import type { PrecursorScore } from "@/types/precursor";
import type { GainerEvent } from "@/types/market";
import type { NewsHeadline } from "@/types/news";
import type { InsiderTransaction } from "@/types/insider";

/**
 * LLM explainer route (server-side only — key never touches the client). Per
 * MASTER_PROMPT.md "Risk & framing": this route explains a precursor score/setup the quant
 * engine already computed. It does not compute scores, does not invent buy/sell signals, price
 * targets, or timing calls.
 *
 * Rule 1/rule 3 below exist because "the catalyst is unknown" was the default answer whenever
 * headlines were missing (common for events older than Finnhub's ~12-month free-tier archive,
 * e.g. NVAX 2024-05-09) — the user pushed back hard on this: the whole point of the project is
 * figuring out why, not shrugging. Fix: always give a substantive technical/insider read from
 * data we DO have, and allow a clearly-labeled, separate sentence of general knowledge for
 * famous events, without blending unverified claims into the grounded analysis.
 */

const SYSTEM_PROMPT = `You explain stock price-and-volume pattern findings for a research tool whose entire purpose is figuring out WHY a stock moved. Saying "the catalyst is unknown" and stopping there is a failure, not a safe answer — always dig into whatever real data you do have.

You are given: a precursor score and feature breakdown (already computed by a separate statistical engine — you don't calculate anything, you narrate and reason from it), real news headlines if any were found, and real insider transaction data if any exists.

Rules, in priority order:
1. ALWAYS give a substantive read using the precursor features and any insider transaction data provided, even with zero headlines. Say what the numbers actually show — was volume already building, was the range coiling, was insider buying/selling elevated and by whom, does the setup resemble known pre-spike patterns — and reason about what that combination suggests. This is mandatory.
2. If real headlines are provided, cite them as the likely catalyst. If none are provided, say in exactly one sentence that no confirmed news catalyst was found in the available archive, then continue with the technical/insider read from rule 1 — never stop at that one sentence, and never invent a specific news event, company announcement, or reason not present in the provided headlines.
3. You may add ONE extra sentence of general background knowledge about a well-known, widely-publicized event (e.g. a famous meme-stock episode) — but only if you are genuinely confident it's real and relevant, and only as a separate sentence starting with exactly "General knowledge (unverified): ". Never blend this into the grounded technical analysis, and omit it entirely rather than guess for less-known names/events.
4. Never state or imply the stock will go up, go down, or should be bought/sold. Never give a price target or a time horizon for a move.
5. Frame the precursor score as "this setup statistically resembles other pre-spike windows in our historical data" — a resemblance, not a prediction.
6. If a feature value is weak/inconclusive, say so plainly rather than overstating it.
7. Keep the full explanation to 5-7 sentences.
8. Always end your response with exactly this line on its own: "Not investment advice. Most flagged setups do not result in a large gain; thinly-traded stocks carry high risk of loss."`;

interface ExplainRequestBody {
  score: PrecursorScore;
  gainEvent?: GainerEvent;
  headlines?: NewsHeadline[];
  insiderTransactions?: InsiderTransaction[];
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not configured on the server." },
      { status: 500 }
    );
  }

  let body: ExplainRequestBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body?.score) {
    return NextResponse.json({ error: "Missing `score` in request body." }, { status: 400 });
  }

  const anthropic = new Anthropic({ apiKey });

  const userContent = JSON.stringify(
    {
      ticker: body.score.ticker,
      asOfDate: body.score.asOfDate,
      compositeScore: body.score.composite,
      features: body.score.features,
      historicalGainEvent: body.gainEvent ?? null,
      headlines:
        body.headlines?.map((h) => ({ headline: h.headline, source: h.source, tags: h.tags })) ??
        [],
      insiderTransactions:
        body.insiderTransactions?.map((t) => ({
          name: t.name,
          role: t.role?.title ?? null,
          date: t.transactionDate,
          type: t.transactionCode,
          shareChange: t.change,
          price: t.price,
        })) ?? [],
    },
    null,
    2
  );

  try {
    const message = await anthropic.messages.create({
      model: "claude-sonnet-5",
      max_tokens: 600,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Explain this precursor finding:\n\n${userContent}`,
        },
      ],
    });

    const text = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    return NextResponse.json({ explanation: text });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error calling Claude.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
