import { TARGETS, verdict, type GapperBacktestFile, type Scorecard, type TargetScore } from "@/lib/study/gapper-odds";
import { count, dayLabel, pct, signedPct } from "./format";
import { backtestSentences } from "./verdicts";

/**
 * The honest test of the odds model, straight from data/gapper-odds-backtest.json: trained on
 * the sessions before a cutoff, scored once on the sessions after it. The compact form sits
 * under the candidates table; `detail` adds calibration tables, the candidates that were
 * tried, what each input contributes and the delayed-feed check.
 *
 * Text here uses typographic quotes rather than HTML entities: in this build an entity in a
 * text run that follows a {expression} swallows the space after the expression.
 */

const GRADE_STYLE = { useful: "text-emerald-400", weak: "text-amber-300", none: "text-red-400" } as const;
const MIN_BUCKET = 20;

function auc(t: TargetScore): string {
  if (!Number.isFinite(t.auc)) return "–";
  return t.aucLow !== null && t.aucHigh !== null ? `${t.auc.toFixed(2)} (${t.aucLow.toFixed(2)}–${t.aucHigh.toFixed(2)})` : t.auc.toFixed(2);
}

function ScoreTable({ card }: { card: Scorecard }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse tabular-nums">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
            <th className="py-2 pr-4 font-normal">Probability of</th>
            <th className="py-2 pr-4 font-normal" title="How often it actually happened in the test period (and in the training period)">
              Happened
            </th>
            <th className="py-2 pr-4 font-normal" title="Chance the model ranks a gapper that did it above one that did not. 0.50 = coin flip, 1.00 = perfect. In brackets: 95% range from resampling whole sessions.">
              AUC (95% range)
            </th>
            <th className="py-2 pr-4 font-normal" title="How often it happened among the fifth of test gappers the model rated most likely">
              Top fifth by the model
            </th>
            <th className="py-2 pr-4 font-normal" title="How often it happened among the fifth the model rated least likely">
              Bottom fifth
            </th>
            <th className="py-2 pr-4 font-normal" title="Average gap between the probability the model gave and how often it happened, across probability buckets">
              Calibration miss
            </th>
            <th className="py-2 pr-4 font-normal" title="Improvement in squared error over always quoting the training base rate. Above 0 = better than the base rate.">
              vs base rate
            </th>
            <th className="py-2 pr-4 font-normal">Verdict</th>
          </tr>
        </thead>
        <tbody>
          {card.targets.map((t) => {
            const v = verdict(t);
            return (
              <tr key={t.key} className="border-b border-neutral-900 text-neutral-300">
                <td className="py-1.5 pr-4 whitespace-nowrap text-neutral-200">{t.short}</td>
                <td className="py-1.5 pr-4 whitespace-nowrap">
                  {pct(t.baseRate, 1)} <span className="text-[11px] text-neutral-500">(training {pct(t.baseRateTrain, 1)})</span>
                </td>
                <td className="py-1.5 pr-4 whitespace-nowrap">{auc(t)}</td>
                <td className="py-1.5 pr-4 whitespace-nowrap">
                  {pct(t.top.actual, 1)} <span className="text-[11px] text-neutral-500">(model said {pct(t.top.predicted)})</span>
                </td>
                <td className="py-1.5 pr-4 whitespace-nowrap">
                  {pct(t.bottom.actual, 1)} <span className="text-[11px] text-neutral-500">(model said {pct(t.bottom.predicted)})</span>
                </td>
                <td className="py-1.5 pr-4">{pct(t.calibrationError, 1)} pts</td>
                <td className={`py-1.5 pr-4 ${t.skill > 0 ? "" : "text-red-400"}`}>{signedPct(t.skill)}</td>
                <td className={`py-1.5 pr-4 ${GRADE_STYLE[v.grade]}`}>{v.text}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The test with and without the one session that supplies a large share of it. */
function DominantSession({ backtest }: { backtest: GapperBacktestFile }) {
  const dominant = backtest.dominant ?? null;
  if (!dominant) return null;
  const { session, without } = dominant;
  const all = backtest.test;
  const pairs = all.targets.map((t) => ({ with: t, without: without.targets.find((x) => x.key === t.key) ?? t }));
  const held = pairs.filter((p) => verdict(p.with).grade === "useful");
  const lost = held.filter((p) => verdict(p.without).grade !== "useful");
  const high20 = session.rates.high20;
  const topAll = all.trader[0];
  const topWithout = without.trader[0];
  const conclusion =
    held.length === 0
      ? "Leaving it out does not change the picture."
      : lost.length === 0
        ? "Leaving it out lowers the scores, but the result holds: the model still ranks the big movers on the other sessions. The lower figures are the fairer ones."
        : `The result leans on that one day: without it the model no longer ranks ${lost.map((p) => p.with.short).join(", ")} usefully.`;

  return (
    <div className="space-y-1">
      <p className="text-xs text-neutral-400 max-w-3xl">
        {`One session supplies ${count(session.n)} of the ${count(all.n)} test gappers (${pct(session.share)}): ${dayLabel(session.date)} ${session.date.slice(0, 4)}, ` +
          `against ${Math.round(session.typical)} on a typical session. That many stocks only gap up together when the whole market does, so most of them were ` +
          `large stocks carried by the index rather than movers of their own: ${pct(high20, 1)} of them traded 20%+ above the open. They are easy to rate as unlikely, ` +
          `which flatters the scores above. ${conclusion}`}
      </p>
      <div className="overflow-x-auto">
        <table className="text-sm border-collapse tabular-nums">
          <thead>
            <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
              <th className="py-2 pr-6 font-normal" rowSpan={2}>
                Probability of
              </th>
              <th className="py-1 pr-6 font-normal" colSpan={2}>
                AUC (95% range)
              </th>
              <th className="py-1 pr-6 font-normal" colSpan={2}>
                Top fifth vs bottom fifth by the model
              </th>
            </tr>
            <tr className="text-left text-neutral-500 border-b border-neutral-800 text-[11px]">
              <th className="py-1 pr-6 font-normal whitespace-nowrap">All {all.sessions} sessions</th>
              <th className="py-1 pr-6 font-normal whitespace-nowrap">Without {session.date}</th>
              <th className="py-1 pr-6 font-normal whitespace-nowrap">All {all.sessions} sessions</th>
              <th className="py-1 pr-6 font-normal whitespace-nowrap">Without {session.date}</th>
            </tr>
          </thead>
          <tbody>
            {pairs.map((p) => (
              <tr key={p.with.key} className="border-b border-neutral-900 text-neutral-300">
                <td className="py-1.5 pr-6 whitespace-nowrap text-neutral-200">{p.with.short}</td>
                <td className="py-1.5 pr-6 whitespace-nowrap">{auc(p.with)}</td>
                <td className="py-1.5 pr-6 whitespace-nowrap text-neutral-100">{auc(p.without)}</td>
                <td className="py-1.5 pr-6 whitespace-nowrap">
                  {pct(p.with.top.actual, 1)} vs {pct(p.with.bottom.actual, 1)}
                </td>
                <td className="py-1.5 pr-6 whitespace-nowrap text-neutral-100">
                  {pct(p.without.top.actual, 1)} vs {pct(p.without.bottom.actual, 1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-neutral-500 max-w-3xl">
        {`Without that session there are ${count(without.n)} test gappers. The top fifth by P(high ≥ +20%) then had an open-to-high of ${signedPct(topWithout.meanHigh)} mean and ` +
          `${signedPct(topWithout.medianHigh)} median, and an open-to-close of ${signedPct(topWithout.meanClose)} mean and ${signedPct(topWithout.medianClose)} median ` +
          `(with it: ${signedPct(topAll.meanHigh)} and ${signedPct(topAll.medianHigh)}; ${signedPct(topAll.meanClose)} and ${signedPct(topAll.medianClose)}). ` +
          "The candidates table grades each probability on its worse showing of the two."}
      </p>
    </div>
  );
}

function TraderTable({ card }: { card: Scorecard }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse tabular-nums">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
            <th className="py-2 pr-4 font-normal">Test-period gappers</th>
            <th className="py-2 pr-4 font-normal">n</th>
            <th className="py-2 pr-4 font-normal" title="Open to the regular-session high: the best possible exit">
              Open to high (mean / median)
            </th>
            <th className="py-2 pr-4 font-normal" title="Open to close: what holding to the bell made">
              Open to close (mean / median)
            </th>
            <th className="py-2 pr-4 font-normal">Closed above open</th>
            <th className="py-2 pr-4 font-normal">Median low</th>
            <th className="py-2 pr-4 font-normal">High ≥ +50%</th>
          </tr>
        </thead>
        <tbody>
          {card.trader.map((g) => (
            <tr key={g.label} className="border-b border-neutral-900 text-neutral-300">
              <td className="py-1.5 pr-4 whitespace-nowrap text-neutral-200">{g.label}</td>
              <td className="py-1.5 pr-4">{count(g.n)}</td>
              <td className="py-1.5 pr-4 whitespace-nowrap">
                {signedPct(g.meanHigh)} / {signedPct(g.medianHigh)}
              </td>
              <td className="py-1.5 pr-4 whitespace-nowrap">
                <span className={g.meanClose < 0 ? "text-red-400" : "text-emerald-400"}>{signedPct(g.meanClose)}</span> /{" "}
                <span className={g.medianClose < 0 ? "text-red-400" : "text-emerald-400"}>{signedPct(g.medianClose)}</span>
              </td>
              <td className="py-1.5 pr-4">{pct(g.closedUp, 1)}</td>
              <td className="py-1.5 pr-4 text-red-400">{signedPct(g.medianLow)}</td>
              <td className="py-1.5 pr-4">{pct(g.high50, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Calibration({ t }: { t: TargetScore }) {
  return (
    <div>
      <div className="text-xs text-neutral-300 mb-1">{t.short}</div>
      <table className="text-xs border-collapse tabular-nums">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800">
            <th className="py-1 pr-3 font-normal">Model said</th>
            <th className="py-1 pr-3 font-normal text-right">n</th>
            <th className="py-1 pr-3 font-normal text-right">Avg said</th>
            <th className="py-1 font-normal text-right">It happened</th>
          </tr>
        </thead>
        <tbody>
          {t.calibration.map((c) => (
            <tr key={c.bucket} className={`border-b border-neutral-900 ${c.n < MIN_BUCKET ? "text-neutral-600" : "text-neutral-300"}`}>
              <td className="py-1 pr-3">{c.bucket}</td>
              <td className="py-1 pr-3 text-right">{c.n}</td>
              <td className="py-1 pr-3 text-right">{pct(c.predicted)}</td>
              <td className={`py-1 text-right ${c.n < MIN_BUCKET ? "" : "text-neutral-100"}`}>{pct(c.actual)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "0.70 ↓": the AUC folded above 0.5, with the direction that makes the outcome more likely. */
function alone(v: number): string {
  if (!Number.isFinite(v)) return "–";
  return v >= 0.5 ? `${v.toFixed(2)} ↑` : `${(1 - v).toFixed(2)} ↓`;
}

export function OddsScorecard({ backtest, stale = false, detail = false }: { backtest: GapperBacktestFile; stale?: boolean; detail?: boolean }) {
  const { test, train, config } = backtest;
  const top = test.trader[0];
  const all = test.trader[test.trader.length - 1];
  const best = Math.max(...backtest.selection.map((s) => s.meanSkill));

  return (
    <div className="space-y-4">
      <p className="text-xs text-neutral-400 max-w-3xl">
        {`The model was built on the ${count(train.n)} gapper-days from ${train.firstDate} to ${train.lastDate} (${train.sessions} sessions), then scored once on the ` +
          `${count(test.n)} that came after (${test.firstDate} to ${test.lastDate}, ${test.sessions} sessions), which played no part in building or choosing it. ` +
          backtestSentences(backtest).join(" ")}
      </p>
      {stale && (
        <p className="text-xs text-amber-400">
          The history file was rebuilt after this test was run. Run <code>node scripts/gapper-odds.mjs</code> to refresh the test.
        </p>
      )}
      <ScoreTable card={test} />
      <DominantSession backtest={backtest} />
      <div className="space-y-1">
        <p className="text-xs text-neutral-400 max-w-3xl">
          {`What that means for a 9:30 buyer. The fifth of test gappers the model rated most likely to trade 20%+ above the open did have bigger highs ` +
            `(${signedPct(top.meanHigh)} mean, ${signedPct(top.medianHigh)} median, against ${signedPct(all.meanHigh)} and ${signedPct(all.medianHigh)} for all of them), ` +
            `but held to the close they did worse, not better (${signedPct(top.meanClose)} mean, ${signedPct(top.medianClose)} median), and their typical dip was deeper ` +
            `(${signedPct(top.medianLow)}). The model finds the wild ones. It does not find the ones that go up and stay up.`}
        </p>
        <TraderTable card={test} />
      </div>

      {detail && (
        <>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-neutral-200">When the model said 30%, how often did it happen?</h3>
            <p className="text-xs text-neutral-500 max-w-3xl">
              {`Test period only. Buckets with fewer than ${MIN_BUCKET} gappers are greyed out. Base rates moved between the two periods (see “Happened” above), ` +
                "which shifts every bucket a little: the model learns frequencies from the past and cannot know that a quieter or hotter stretch is coming."}
            </p>
            <div className="flex flex-wrap gap-x-10 gap-y-4">
              {test.targets.map((t) => (
                <Calibration key={t.key} t={t} />
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-neutral-200">Are the “typical high / low” ranges right?</h3>
            <p className="text-xs text-neutral-500 max-w-3xl">
              If the medians and 25th–75th ranges are honest, the actual value should land below the median half the time and inside the
              range half the time.
            </p>
            <table className="text-sm border-collapse tabular-nums">
              <thead>
                <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
                  <th className="py-2 pr-4 font-normal">Test period</th>
                  <th className="py-2 pr-4 font-normal">Actual below the median (ideal 50%)</th>
                  <th className="py-2 pr-4 font-normal">Actual inside the 25th–75th range (ideal 50%)</th>
                </tr>
              </thead>
              <tbody>
                {test.bands.map((b) => (
                  <tr key={b.label} className="border-b border-neutral-900 text-neutral-300">
                    <td className="py-1.5 pr-4">{b.label}</td>
                    <td className="py-1.5 pr-4">{pct(b.belowMedian, 1)}</td>
                    <td className="py-1.5 pr-4">{pct(b.insideBand, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-neutral-200">Which inputs matter</h3>
            <p className="text-xs text-neutral-500 max-w-3xl">
              Measured on the training period only. “On its own” is the AUC of that single input (↑ = a higher value made the outcome more
              likely, ↓ = a lower value did). “Lost without it” is how much the full model’s AUC fell when the input was removed; the
              inputs overlap (they all measure how wild the stock is), so no single one is essential. Float is today’s value, not the
              value on the day. Market cap is deliberately left out: today’s market cap contains the price move that came after the gap,
              which would leak the answer into the test.
            </p>
            <div className="overflow-x-auto">
              <table className="text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="text-left text-neutral-500 border-b border-neutral-800 text-[11px] uppercase tracking-wide">
                    <th className="py-2 pr-4 font-normal" rowSpan={2}>
                      Input
                    </th>
                    <th className="py-1 pr-4 font-normal" colSpan={TARGETS.length}>
                      On its own (AUC)
                    </th>
                    <th className="py-1 pr-4 font-normal" colSpan={TARGETS.length}>
                      Lost without it (AUC)
                    </th>
                  </tr>
                  <tr className="text-left text-neutral-500 border-b border-neutral-800 text-[11px]">
                    {[0, 1].map((group) =>
                      TARGETS.map((t) => (
                        <th key={`${group}-${t.key}`} className="py-1 pr-4 font-normal whitespace-nowrap">
                          {t.short}
                        </th>
                      ))
                    )}
                  </tr>
                </thead>
                <tbody>
                  {backtest.features.map((f) => (
                    <tr key={f.key} className="border-b border-neutral-900 text-neutral-300">
                      <td className="py-1.5 pr-4 whitespace-nowrap text-neutral-200">{f.label}</td>
                      {TARGETS.map((t) => (
                        <td key={`a-${t.key}`} className="py-1.5 pr-4">
                          {alone(f.aloneAuc[t.key])}
                        </td>
                      ))}
                      {TARGETS.map((t) => (
                        <td key={`d-${t.key}`} className={`py-1.5 pr-4 ${f.aucDrop[t.key] < 0 ? "text-neutral-500" : ""}`}>
                          {f.aucDrop[t.key] < 0 ? "−" : ""}
                          {Math.abs(f.aucDrop[t.key]).toFixed(3)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-neutral-200">How the model was chosen</h3>
            <p className="text-xs text-neutral-500 max-w-3xl">
              {`${backtest.selection.length} candidates (four sets of inputs, three numbers of neighbours, two strengths of shrinkage) were compared inside the training ` +
                `period only: its later blocks were predicted from its earlier ones. The candidate with the best average improvement over the base rate was kept ` +
                `(${config.name}, ${config.k} neighbours, shrinkage ${config.shrink}), and only then was the test period scored. The differences between candidates are small.`}
            </p>
            <div className="overflow-x-auto">
              <table className="text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase tracking-wide">
                    <th className="py-1.5 pr-4 font-normal">Inputs</th>
                    <th className="py-1.5 pr-4 font-normal">Neighbours</th>
                    <th className="py-1.5 pr-4 font-normal">Shrinkage</th>
                    <th className="py-1.5 pr-4 font-normal" title="Mean improvement in squared error over the base rate across the four probabilities">
                      vs base rate
                    </th>
                    {TARGETS.map((t) => (
                      <th key={t.key} className="py-1.5 pr-4 font-normal whitespace-nowrap">
                        AUC {t.short}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {backtest.selection.map((s) => {
                    const chosen = s.meanSkill === best;
                    return (
                      <tr
                        key={`${s.config.name}-${s.config.k}-${s.config.shrink}`}
                        className={`border-b border-neutral-900 ${chosen ? "bg-emerald-500/10 text-emerald-300" : "text-neutral-400"}`}
                      >
                        <td className="py-1 pr-4 whitespace-nowrap">
                          {s.config.name}
                          {chosen && " (chosen)"}
                        </td>
                        <td className="py-1 pr-4">{s.config.k}</td>
                        <td className="py-1 pr-4">{s.config.shrink}</td>
                        <td className="py-1 pr-4">{signedPct(s.meanSkill, 2)}</td>
                        {TARGETS.map((t) => (
                          <td key={t.key} className="py-1 pr-4">
                            {s.auc[t.key].toFixed(3)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-neutral-200">The same test through a 15-minute-delayed feed</h3>
            <p className="text-xs text-neutral-500 max-w-3xl">
              TradingView quotes are about 15 minutes late, so at the 9:30 bell the table shows the pre-market as it stood at 9:15. Here
              the same test gappers are scored with only what was visible by 9:15 (the model itself is unchanged). If these numbers were
              much worse than the ones above, the live table would be weaker than the test suggests.
            </p>
            <ScoreTable card={backtest.testDelayed} />
          </div>
        </>
      )}
    </div>
  );
}
