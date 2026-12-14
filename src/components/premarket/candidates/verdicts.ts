import { clearlyDifferent, gradeOf, TARGETS, verdict, type GapperBacktestFile, type TargetKey } from "@/lib/study/gapper-odds";
import { pct } from "./format";

/**
 * How far each probability can be trusted, read from the backtest file (never hard-coded), and
 * the colouring rule that follows from it. Pure, so server and client components share it.
 */

export type Grade = "useful" | "weak" | "none" | "untested";

/** The cautious grade of each probability (see gradeOf), or "untested" without a backtest file. */
export function gradesOf(backtest: GapperBacktestFile | null): Record<TargetKey, Grade> {
  const out = {} as Record<TargetKey, Grade>;
  for (const t of TARGETS) out[t.key] = (backtest ? gradeOf(backtest, t.key) : null) ?? "untested";
  return out;
}

/** For which outcomes a HIGHER probability is the good news. */
const GOOD_WHEN_HIGH: Record<TargetKey, boolean> = { high20: true, high50: true, closeUp: true, low20: false };

export type Tone = "good" | "bad" | "neutral";

/**
 * Green or red only when the neighbours' frequency is clearly away from the base rate AND the
 * backtest found the probability worth reading. A probability with no out-of-sample skill is
 * never coloured.
 */
export function oddsTone(key: TargetKey, hits: number, k: number, base: number, grade: Grade): Tone {
  if (grade === "none" || grade === "untested") return "neutral";
  const direction = clearlyDifferent(hits, k, base);
  if (direction === 0) return "neutral";
  return (direction > 0) === GOOD_WHEN_HIGH[key] ? "good" : "bad";
}

export const TONE_TEXT: Record<Tone, string> = {
  good: "text-emerald-400",
  bad: "text-red-400",
  neutral: "text-neutral-200",
};

const PHRASE: Record<TargetKey, string> = {
  high20: "trade 20%+ above the open",
  high50: "trade 50%+ above the open",
  closeUp: "close above the open",
  low20: "drop 20% below the open",
};

function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** A session's neighbour count from which a candidate's matches are flagged as leaning on one day. */
export const ONE_DAY_SHARE = 0.3;

/**
 * One or two plain sentences on how good the odds are, built from the test-period scores.
 * `cautious` quotes the test with the dominant session left out (the fairer figures when one
 * market-wide gap day flatters the whole-period ones); `brief` drops the per-outcome numbers
 * for narrow panels. Each outcome is graded on its worse showing either way.
 */
export function backtestSentences(backtest: GapperBacktestFile, options: { brief?: boolean; cautious?: boolean } = {}): string[] {
  const { brief = false, cautious = false } = options;
  const dominant = backtest.dominant ?? null;
  const card = cautious && dominant ? dominant.without : backtest.test;
  const scored = card.targets.map((t) => ({ t, grade: gradeOf(backtest, t.key) ?? verdict(t).grade }));
  const detail = (x: (typeof scored)[number]) =>
    brief
      ? PHRASE[x.t.key]
      : `${PHRASE[x.t.key]} (its top fifth ${pct(x.t.top.actual)} vs its bottom fifth ${pct(x.t.bottom.actual)}, AUC ${x.t.auc.toFixed(2)})`;
  const useful = scored.filter((x) => x.grade === "useful");
  const weak = scored.filter((x) => x.grade === "weak");
  const none = scored.filter((x) => x.grade === "none");
  const out: string[] = [];
  const tested =
    `Tested on ${card.n.toLocaleString("en-US")} later gappers it had never seen` +
    (cautious && dominant ? ` (leaving out ${dominant.session.date}, one market-wide gap day that would flatter it)` : "");
  if (useful.length > 0) {
    const lead = useful[0].t;
    out.push(
      `${tested}, the model separated the big movers well: it ranked which ones ${list(useful.map(detail))}` +
        (brief ? ` (for +20%: ${pct(lead.top.actual)} of its top fifth vs ${pct(lead.bottom.actual)} of its bottom fifth).` : ".")
    );
  } else {
    out.push(`${tested}, the model did not rank any of these outcomes usefully.`);
  }
  const poor: string[] = [];
  if (weak.length > 0) {
    poor.push(`It had only a small edge on which ones ${list(weak.map((x) => `${PHRASE[x.t.key]} (AUC ${x.t.auc.toFixed(2)})`))}.`);
  }
  if (none.length > 0) {
    poor.push(
      `It could barely tell which ones ${list(none.map((x) => `${PHRASE[x.t.key]} (AUC ${x.t.auc.toFixed(2)}, where 0.50 is a coin flip)`))}, ` +
        "and was no more accurate there than quoting the base rate: read that number as the base rate."
    );
  }
  if (poor.length > 0) out.push(poor.join(" "));
  return out;
}
