import Link from "next/link";
import { getCandidates, LIVE_RULE, loadOddsData, type CandidatesResult, type OddsData } from "@/lib/study/gapper-live";
import { baseRates, DIMS, sectorMatches } from "@/lib/study/gapper-odds";
import { BaseRateTable } from "./candidates/BaseRateTable";
import { CandidatesTable, type BaseLine } from "./candidates/CandidatesTable";
import { OddsScorecard } from "./candidates/OddsScorecard";
import { RefreshButton } from "./candidates/RefreshButton";
import { clockLabel, count, dayLabel, pct } from "./candidates/format";
import { gradesOf } from "./candidates/verdicts";

/**
 * "Today's candidates": the current pre-market gappers (TradingView scanner), each with the
 * odds model's read (src/lib/study/gapper-odds.ts), next to the base rates and the model's
 * out-of-sample test. Everything shown is a historical frequency of similar past gappers.
 *
 * `sector` is the page's sector filter: a TradingView sector name, "Health (all)", or null.
 * `detail` (used by the preview page) expands the test into its full tables.
 */
export async function TodaysCandidates({ sector, detail = false }: { sector?: string | null; detail?: boolean }) {
  let result: CandidatesResult | null = null;
  let data: OddsData | null = null;
  try {
    [result, data] = await Promise.all([getCandidates(sector), loadOddsData()]);
  } catch (err) {
    console.error("[candidates] section failed:", err);
  }

  // Typographic quotes, not HTML entities: in this build an entity in a text run that follows a
  // {expression} swallows the space after the expression.
  const heading = <h2 className="text-base font-semibold text-neutral-100">Today’s candidates</h2>;
  if (!result) {
    return (
      <section className="space-y-2">
        {heading}
        <p className="text-sm text-neutral-500">The candidates table could not be built just now. Reload in a minute.</p>
      </section>
    );
  }

  const { table, news } = result;
  const filter = sector || null;
  const base: BaseLine | null = data
    ? {
        n: data.base.n,
        targets: data.base.targets,
        high: data.base.high,
        low: data.base.low,
        minutesToHigh: data.base.minutesToHigh,
        highInFirst30: data.base.highInFirst30,
      }
    : null;
  const subsetDays = data && filter ? data.days.filter((d) => sectorMatches(d.sector, filter)) : null;
  const crowded = data?.crowded ?? null;
  const extraRates = [
    ...(crowded ? [{ label: `without ${crowded.session.date}`, base: crowded.without }] : []),
    ...(subsetDays && filter ? [{ label: filter, base: baseRates(subsetDays) }] : []),
  ];
  const crowdedNote =
    crowded && data
      ? `One session, ${dayLabel(crowded.session.date)} ${crowded.session.date.slice(0, 4)}, supplies ${count(crowded.session.n)} of the ${count(data.base.n)} gapper-days ` +
        `(a typical session has ${Math.round(crowded.session.typical)}): the whole market gapped up that morning, and only ${pct(crowded.session.rates.high20, 1)} of its gappers ` +
        "traded 20%+ above the open. The grey rows give the same rates without it. The odds in the table use every session; a row is flagged when one day supplies 30% or more of its matches."
      : null;
  const openWithin2 = data && data.days.length ? data.days.filter((d) => Math.abs(d.openVsPmLastPct) <= 0.02).length / data.days.length : null;
  const showSince = table.rows.some((r) => r.since !== null);
  const day = dayLabel(table.sessionDate);
  const now = `${clockLabel(table.clock.minutes)} ET`;
  const rule = `up more than ${LIVE_RULE.minPremarketChangePct}% on the last pre-market price, ${count(LIVE_RULE.minPremarketVolume)}+ pre-market shares, $${LIVE_RULE.minPrice.toFixed(2)}+`;

  let chip: { text: string; className: string };
  let status: string;
  if (table.phase === "premarket") {
    chip = { text: "Pre-market · live", className: "border-emerald-500/50 bg-emerald-500/10 text-emerald-300" };
    status =
      `${table.sessionDate ? `${day}. ` : ""}Read at ${now}. TradingView quotes run about ${LIVE_RULE.delayMinutes} minutes late, so this is the pre-market as it stood around ` +
      `${clockLabel(table.clock.minutes - LIVE_RULE.delayMinutes)} ET. The last pre-market price stands in for the 9:30 open. Pre-market volume keeps building until the bell, ` +
      "and the history used the whole pre-market, so the read is closest to the history's just before 9:30.";
  } else if (table.phase === "open") {
    chip = { text: "Regular session", className: "border-sky-500/50 bg-sky-500/10 text-sky-200" };
    status = table.sessionInFeed
      ? `${day}. Read at ${now}. The pre-market numbers are final (frozen at 9:30) and the odds are as of the open: they do not update with the session. ` +
        `The columns on the right show what each stock has actually done since 9:30, about ${LIVE_RULE.delayMinutes} minutes late.`
      : `${day}. Read at ${now}. The bell has rung, but the ${LIVE_RULE.delayMinutes}-minute-delayed feed has not reached 9:30 yet, so there is nothing to show since the open. ` +
        "The pre-market numbers may still move for a few minutes.";
  } else {
    chip = { text: "Market closed", className: "border-amber-500/40 bg-amber-500/10 text-amber-200" };
    status = table.sessionDate
      ? `Showing the most recent session, ${day}: that day's pre-market gappers, the odds as they stood at its open, and how each one finished. ` +
        "It is not a list for the next open; that list starts filling in when the next pre-market does (4:00 ET)."
      : `Read at ${now}. The market is closed and the scanner has no pre-market session to show.`;
  }

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-3">
          {heading}
          <span className={`rounded border px-2 py-0.5 text-[11px] uppercase tracking-wide ${chip.className}`}>{chip.text}</span>
          <RefreshButton />
        </div>
        {data && (
          <div className="inline-block rounded border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[11px] text-neutral-300">
            Sample: US stocks that gapped up 10%+ with 50k+ pre-market shares, last {data.sample.sessions} sessions ({data.sample.firstDate} to{" "}
            {data.sample.lastDate}), n = {count(data.sample.n)}
          </div>
        )}
        <div className="text-xs text-neutral-500 max-w-4xl space-y-1">
          <p>{status}</p>
          <p>
            Listed: US common stocks {rule}, top {LIVE_RULE.rows} by pre-market gain
            {filter ? ` in ${filter}` : ""}. For each one, the odds are how the{" "}
            {table.model ? `${table.model.k} most similar of ${count(table.model.n)} past gappers` : "most similar past gappers"} actually traded
            from the 9:30 open to the close. They are historical frequencies of similar past gappers, not predictions or
            recommendations. Only stocks still listed today are in the history, which flatters the numbers somewhat.
          </p>
          {table.model?.fittedBefore && (
            <p>
              Because this is a finished session, the similar gappers are drawn only from days before {table.model.fittedBefore}, so no stock is
              matched with its own day.
            </p>
          )}
        </div>
      </div>

      {!data && (
        <p className="text-sm text-amber-300">
          The gapper history has not been built (run <code>node scripts/gapper-odds.mjs</code>), so the table below has no odds.
        </p>
      )}
      {data && data.sample.sessionsMissing > 0 && (
        <p className="text-xs text-amber-400">
          The history was built while {data.sample.sessionsMissing} sessions of minute data were still missing. Rebuild it once the data is complete.
        </p>
      )}

      {table.error ? (
        <p className="text-sm text-red-400">{`TradingView’s scanner could not be reached (${table.error}). Reload in a minute.`}</p>
      ) : table.rows.length === 0 ? (
        <p className="text-sm text-neutral-400">
          {table.phase === "premarket"
            ? `No stock${filter ? ` in ${filter}` : ""} is ${rule} yet.`
            : `No stock${filter ? ` in ${filter}` : ""} met the rule (${rule}) in the session's pre-market.`}
        </p>
      ) : (
        <>
          <CandidatesTable rows={table.rows} news={news} base={base} grades={gradesOf(data?.backtest ?? null)} phase={table.phase} showSince={showSince} />
          <p className="text-[11px] text-neutral-600 max-w-4xl">
            {`${table.rows.length} shown${table.matching > table.rows.length ? ` of ${table.matching} that match` : ""}. Click a row for the similar past gappers behind its numbers. ` +
              "Under each probability: how many of the similar gappers did it. A probability is green or red only when that count is clearly away from the base rate " +
              "(more than two standard errors and five points) and the test below found the number worth reading; otherwise it is left white, or grey when the test found no skill. " +
              `News is read for the top ${LIVE_RULE.newsTopN} by pre-market gain. “Unexplained move” means no headline or filing in the last 30 hours. All times ET.`}
          </p>
        </>
      )}

      {data && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-200">Base rates: what gappers do from the 9:30 open</h3>
          <BaseRateTable base={data.base} extra={extraRates} note={crowdedNote} />
        </div>
      )}

      {data?.backtest ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-200">How good are the odds? Tested on sessions the model never saw</h3>
          <OddsScorecard backtest={data.backtest} stale={data.backtestStale} detail={detail} />
          {!detail && (
            <Link href="/premarket-study/candidates" className="inline-block text-xs text-sky-300 hover:underline">
              Full test: calibration tables, which inputs matter, how the model was chosen →
            </Link>
          )}
        </div>
      ) : data ? (
        <p className="text-xs text-amber-400">
          The odds have not been tested on unseen sessions yet (run <code>node scripts/gapper-odds.mjs</code>), so treat every number in
          the table as unproven.
        </p>
      ) : null}

      {data && (
        <div className="text-[11px] leading-snug text-neutral-600 max-w-4xl space-y-1">
          <p>
            {`How the odds are made: each candidate is compared with every past gapper on ${data.config.dims.map((d) => DIMS[d.key].label.toLowerCase()).join("; ")}. ` +
              `The ${data.config.k} closest are its similar gappers; each probability is the share of them where the outcome happened, pulled slightly toward the base rate ` +
              `(as if ${data.config.shrink} extra gappers at the base rate were added) so a small count cannot produce an extreme number.`}
          </p>
          <p>
            {"Limits. The history only has stocks whose official open was at least +10%: a stock that is +12% pre-market and opens +8% has no counterpart in it. " +
              "It also only has days on which the stock traded 300k+ shares in total, which is not known at 9:30." +
              (openWithin2 !== null
                ? ` The actual open was within 2% of the last pre-market price for ${pct(openWithin2)} of past gappers, so the stand-in is usually close but not always.`
                : "") +
              " Float is today’s value, not the value on the day; market cap is not used. Average volume is estimated from TradingView’s 10- and 30-day averages " +
              "(the history used 20 sessions)."}
          </p>
        </div>
      )}
    </section>
  );
}

/** The section as /premarket-study renders it (compact test, link to the full one). */
export async function TodaysCandidatesSection({ sector }: { sector?: string | null }) {
  return <TodaysCandidates sector={sector} />;
}
