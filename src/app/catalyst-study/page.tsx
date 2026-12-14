import type { Metadata } from "next";
import { promises as fs } from "fs";
import path from "path";
import Link from "next/link";
import type { CatalystStudy, CategoryStats, ExampleEvent, FollowGroup } from "@/lib/study/catalyst-types";

export const metadata: Metadata = {
  title: "Health Catalyst Study",
  description: "Which news catalysts preceded big moves in health-care stocks, measured across real events.",
};


// Reads the JSON written by scripts/catalyst-study.mjs on each request, so a rerun shows up
// without a rebuild.
export const dynamic = "force-dynamic";

interface WeightsFile {
  currentRules: { rule: string; currentWeight: number; proposedWeight: number; confidence: string }[];
  taxonomyCategories: { category: string; proposedWeight: number; confidence: string }[];
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(process.cwd(), "data", file), "utf-8")) as T;
  } catch {
    return null;
  }
}

const pct = (x: number | null | undefined, digits = 1) => (x == null ? "–" : `${(x * 100).toFixed(digits)}%`);
const signedPct = (x: number | null | undefined, digits = 0) =>
  x == null ? "–" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`;

function moveClass(x: number | null | undefined) {
  if (x == null) return "text-neutral-600";
  return x > 0 ? "text-emerald-400" : x < 0 ? "text-red-400" : "text-neutral-400";
}

function liftClass(c: CategoryStats) {
  if (c.nBoom < 2 || c.n < 20) return "text-neutral-500";
  if (c.lift >= 2) return "text-emerald-400 font-semibold";
  if (c.lift < 1) return "text-red-400";
  return "text-neutral-200";
}

function etTime(iso: string) {
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso)) + " ET"
  );
}

function TickerLink({ symbol }: { symbol: string }) {
  return (
    <Link href={`/ticker/${encodeURIComponent(symbol)}`} className="text-white hover:underline font-semibold">
      {symbol}
    </Link>
  );
}

const TH = "py-2 pr-4";
const TD = "py-1.5 pr-4 tabular-nums";

function polarityDot(p: CategoryStats["polarity"]) {
  const cls = p === "bull" ? "bg-emerald-500" : p === "bear" ? "bg-red-500" : "bg-neutral-500";
  return <span className={`inline-block w-1.5 h-1.5 rounded-full mr-2 align-middle ${cls}`} />;
}

function CategoryTable({
  rows,
  weights,
  showCurrent,
  baseLabel,
}: {
  rows: CategoryStats[];
  weights?: Map<string, { cur?: number; proposed: number; confidence: string }>;
  showCurrent?: boolean;
  baseLabel: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
            <th className={TH}>Category</th>
            <th className={TH}>n {baseLabel}</th>
            <th className={TH}>Booms</th>
            <th className={TH}>Control (&lt;5%)</th>
            <th className={TH}>Hit rate</th>
            <th className={TH}>Lift</th>
            <th className={TH}>Shrunk lift</th>
            <th className={TH}>Median boom gain</th>
            <th className={TH}>Dilution after (1-3d)</th>
            <th className={TH}>Same-day offering</th>
            <th className={TH}>P(drop ≤ −20%)</th>
            {weights ? (
              <>
                {showCurrent ? <th className={TH}>Current wt</th> : null}
                <th className={TH}>Proposed wt</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const w = weights?.get(c.id);
            return (
              <tr key={c.id} className="border-b border-neutral-900 hover:bg-neutral-900/60">
                <td className="py-1.5 pr-4 text-neutral-200">
                  {polarityDot(c.polarity)}
                  {c.label}
                  {c.n < 20 || c.nBoom < 2 ? <span className="ml-2 text-[10px] uppercase text-neutral-600">small n</span> : null}
                </td>
                <td className={TD}>{c.n}</td>
                <td className={TD}>{c.nBoom}</td>
                <td className={`${TD} text-neutral-400`}>{c.nControl}</td>
                <td className={TD}>{pct(c.hitRate)}</td>
                <td className={`${TD} ${liftClass(c)}`}>{c.lift.toFixed(2)}</td>
                <td className={`${TD} text-neutral-400`}>{c.shrunkLift.toFixed(2)}</td>
                <td className={`${TD} ${moveClass(c.medianBoomGain)}`}>{signedPct(c.medianBoomGain)}</td>
                <td className={TD}>
                  {c.dilutionAfterPct == null ? "–" : `${pct(c.dilutionAfterPct, 0)} (${c.dilutionAfterN})`}
                </td>
                <td className={TD}>{pct(c.concurrentOfferingPct, 0)}</td>
                <td className={`${TD} text-neutral-400`}>{pct(c.dropRate)}</td>
                {weights ? (
                  <>
                    {showCurrent ? <td className={`${TD} text-neutral-400`}>{w?.cur ?? "–"}</td> : null}
                    <td className={TD}>
                      {w ? (
                        <>
                          <span className={w.proposed > 0 ? "text-emerald-400" : w.proposed < 0 ? "text-red-400" : "text-neutral-400"}>
                            {w.proposed > 0 ? "+" : ""}
                            {w.proposed}
                          </span>
                          <span className="ml-1 text-[10px] text-neutral-600">{w.confidence}</span>
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                  </>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FollowTable({ rows }: { rows: FollowGroup[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
            <th className={TH}>Group</th>
            <th className={TH}>n</th>
            <th className={TH}>Median boom</th>
            <th className={TH}>Median next-day close</th>
            <th className={TH}>% next day green</th>
            <th className={TH}>Median next-day high</th>
            <th className={TH}>Median close +3 sessions</th>
            <th className={TH}>% down 20%+ after 3</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key} className="border-b border-neutral-900 hover:bg-neutral-900/60">
              <td className="py-1.5 pr-4 text-neutral-200">
                {g.label}
                {g.n < 10 ? <span className="ml-2 text-[10px] uppercase text-neutral-600">small n</span> : null}
              </td>
              <td className={TD}>{g.n}</td>
              <td className={`${TD} ${moveClass(g.medianGain)}`}>{signedPct(g.medianGain)}</td>
              <td className={`${TD} ${moveClass(g.medianNext1Close)}`}>{signedPct(g.medianNext1Close, 1)}</td>
              <td className={TD}>{pct(g.pctNext1Green, 0)}</td>
              <td className={`${TD} ${moveClass(g.medianNext1High)}`}>{signedPct(g.medianNext1High, 1)}</td>
              <td className={`${TD} ${moveClass(g.medianClose3)}`}>{signedPct(g.medianClose3, 1)}</td>
              <td className={TD}>
                {pct(g.pctClose3DownBig, 0)}
                <span className="ml-1 text-[10px] text-neutral-600">({g.nWithClose3})</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExampleCard({ e }: { e: ExampleEvent }) {
  return (
    <li className="border border-neutral-800 rounded p-3 space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <TickerLink symbol={e.ticker} />
        <span className="text-neutral-500 tabular-nums">{e.date}</span>
        <span className="text-emerald-400 font-semibold tabular-nums">{signedPct(e.gain)}</span>
        <span className="text-xs px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-300">{e.categoryLabel ?? "no category"}</span>
        {e.timing ? <span className="text-xs text-neutral-500">{e.timing}</span> : null}
        {e.concurrentOffering ? <span className="text-xs text-red-400">same-day offering</span> : null}
        {e.offeringWithin3d ? <span className="text-xs text-red-400">offering within 3d</span> : null}
        <span className="text-xs text-neutral-500 tabular-nums">
          next day <span className={moveClass(e.next1Close)}>{signedPct(e.next1Close, 0)}</span> · +3 sessions{" "}
          <span className={moveClass(e.close3)}>{signedPct(e.close3, 0)}</span>
        </span>
      </div>
      {e.headline ? (
        <div className="text-sm text-neutral-200">
          {e.url ? (
            <a href={e.url} target="_blank" rel="noreferrer" className="hover:underline">
              {e.headline}
            </a>
          ) : (
            e.headline
          )}
          {e.publishedEt ? <span className="ml-2 text-xs text-neutral-500">{e.publishedEt}</span> : null}
        </div>
      ) : (
        <div className="text-sm text-neutral-500 italic">No primary headline in the catalyst window.</div>
      )}
      {e.excerpt ? <p className="text-xs text-neutral-400 leading-relaxed">{e.excerpt}</p> : null}
    </li>
  );
}

function Section({ title, children, sub }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {sub ? <div className="text-xs text-neutral-500 max-w-3xl">{sub}</div> : null}
      {children}
    </section>
  );
}

export default async function CatalystStudyPage() {
  const study = await readJson<CatalystStudy>("catalyst-study.json");
  const weightsFile = await readJson<WeightsFile>("proposed-signal-weights.json");

  if (!study) {
    return (
      <div className="p-6 space-y-2">
        <h1 className="text-lg font-semibold">Health Catalyst Study</h1>
        <p className="text-sm text-neutral-400">
          No study data yet. Run <code className="text-neutral-200">node scripts/catalyst-study.mjs</code> to build
          data/catalyst-study.json.
        </p>
      </div>
    );
  }

  const s = study.sample;
  const ruleWeights = new Map(
    (weightsFile?.currentRules ?? []).map((r) => [r.rule, { cur: r.currentWeight, proposed: r.proposedWeight, confidence: r.confidence }])
  );
  const catWeights = new Map(
    (weightsFile?.taxonomyCategories ?? []).map((r) => [r.category, { proposed: r.proposedWeight, confidence: r.confidence }])
  );
  const noNewsShare = s.booms > 0 ? s.boomsNoNewsAtAll / s.booms : 0;
  const unexplainedShare = s.booms > 0 ? (s.boomsNoNewsAtAll + s.boomsReactionOnly) / s.booms : 0;

  const tiles: [string, string, string][] = [
    ["Booms (≥ +40%)", String(s.booms), `${s.tickers} tickers · ${s.tradingDays.toLocaleString()} ticker-days`],
    ["News days", s.newsDays.toLocaleString(), `${s.primaryArticles.toLocaleString()} primary articles`],
    ["Base rate", pct(s.baseRateNewsDay, 2), `P(boom | news day) · any day ${pct(s.baseRateAnyDay, 2)}`],
    [
      "Booms with no news",
      pct(noNewsShare, 0),
      `${pct(unexplainedShare, 0)} no primary headline · ${s.boomsLateExplained ?? 0} explained only next morning`,
    ],
    [
      "Offering within 3d of boom",
      pct(study.dilution.boomOfferingWithin3dPct, 0),
      `vs ${pct(study.dilution.baselineOfferingWithin3dPct, 1)} after any news day`,
    ],
  ];

  return (
    <div className="p-6 space-y-8 max-w-[1400px]">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">Health Catalyst Study</h1>
        <p className="text-sm text-neutral-400 max-w-3xl">
          Which news preceded +40% single-day moves in health stocks (biotech, pharma, medtech), and which
          good-sounding news did not. Historical frequencies on this sample, not predictions.
        </p>
        <p className="text-xs text-neutral-500">
          Window {study.params.studyStart} → {study.params.studyEnd} · {study.params.newsSource} · built{" "}
          {etTime(study.generatedAt)}
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {tiles.map(([label, value, sub]) => (
          <div key={label} className="border border-neutral-800 rounded p-3">
            <div className="text-xs text-neutral-500 uppercase tracking-wide">{label}</div>
            <div className="text-xl font-semibold tabular-nums">{value}</div>
            <div className="text-xs text-neutral-500">{sub}</div>
          </div>
        ))}
      </div>

      <Section
        title="Catalyst categories, sorted by lift"
        sub={
          <>
            Each row counts news days (ticker-days with at least one primary headline) carrying the tag. Hit rate = share
            that closed ≥ +40%; lift = hit rate ÷ base rate ({pct(s.baseRateNewsDay, 2)}). Shrunk lift pulls small
            samples toward 1. Grey rows have n &lt; 20 or fewer than 2 booms. Dot: green = bullish-sounding, red =
            bearish, grey = neutral. News days with no category: {study.noCategoryNewsDays.nBoom}/
            {study.noCategoryNewsDays.n} boomed (lift {study.noCategoryNewsDays.lift.toFixed(2)}).
          </>
        }
      >
        <CategoryTable rows={study.categories} weights={catWeights} baseLabel="days" />
      </Section>

      <Section
        title="Current signal.ts rules, evaluated as-is"
        sub="Each article run through computeHeadlineSignal individually; a day carries a rule if any article matched it (headline or article body). Proposed weights: bullish rules from boom lift, bearish rules from the ≥20% drop lift; see data/proposed-signal-weights.json."
      >
        <CategoryTable rows={study.signalRules} weights={ruleWeights} showCurrent baseLabel="days" />
      </Section>

      <Section
        title="Context: what surrounds booms (all ticker-days, news or not)"
        sub={`Base rate here is P(boom) over every ticker-day: ${pct(s.baseRateAnyDay, 2)}.`}
      >
        <CategoryTable rows={study.contexts} baseLabel="ticker-days" />
      </Section>

      <Section
        title="Follow-through: is a boom with no headline worse?"
        sub={
          <>
            Tests the rule &ldquo;if no headline explains the momentum, treat it as a pump and stay away&rdquo;. All
            returns are measured from the boom day&apos;s close. {study.followThrough.note}
          </>
        }
      >
        <FollowTable rows={study.followThrough.groups} />
        <h3 className="text-sm font-semibold pt-2">By catalyst timing</h3>
        <FollowTable rows={study.followThrough.byTiming} />
        <h3 className="text-sm font-semibold pt-2">By primary catalyst category</h3>
        <FollowTable rows={study.followThrough.byCategory} />
      </Section>

      <Section title="Contrasts: similar-sounding news, different outcomes">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
                <th className={TH}>Pair</th>
                <th className={TH}>A</th>
                <th className={TH}>Booms / n</th>
                <th className={TH}>Lift</th>
                <th className={TH}>B</th>
                <th className={TH}>Booms / n</th>
                <th className={TH}>Lift</th>
              </tr>
            </thead>
            <tbody>
              {study.contrasts.map((c) => (
                <tr key={c.title} className="border-b border-neutral-900">
                  <td className="py-1.5 pr-4 text-neutral-300">{c.title}</td>
                  <td className="py-1.5 pr-4 text-neutral-200">{c.a.label}</td>
                  <td className={TD}>
                    {c.a.nBoom} / {c.a.n}
                  </td>
                  <td className={TD}>{c.a.lift.toFixed(2)}</td>
                  <td className="py-1.5 pr-4 text-neutral-200">{c.b.label}</td>
                  <td className={TD}>
                    {c.b.nBoom} / {c.b.n}
                  </td>
                  <td className={TD}>{c.b.lift.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Sounds good but doesn't boom"
        sub="Bullish-sounding categories with n ≥ 15 whose shrunk lift is at or below ~1, with sample control days (closed under +5%)."
      >
        <div className="grid md:grid-cols-2 gap-3">
          {study.doesntBoom.map(({ category: c, controlExamples }) => (
            <div key={c.id} className="border border-neutral-800 rounded p-3 space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-semibold text-sm">{c.label}</span>
                <span className="text-xs text-neutral-500 tabular-nums">
                  {c.nBoom}/{c.n} boomed · hit {pct(c.hitRate)} · lift {c.lift.toFixed(2)} · P(+15%) {pct(c.popRate)}
                </span>
              </div>
              <ul className="space-y-1">
                {controlExamples.map((x) => (
                  <li key={`${x.ticker}-${x.date}-${x.headline}`} className="text-xs text-neutral-400">
                    <TickerLink symbol={x.ticker} /> <span className="tabular-nums">{x.date}</span>{" "}
                    <span className={moveClass(x.move)}>{signedPct(x.move, 1)}</span> — {x.headline}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <h3 className="text-sm font-semibold pt-2">Frequent good-sounding headline phrases with zero booms</h3>
        <div className="flex flex-wrap gap-2">
          {study.phrases.goodSoundingNonBoom.map((p) => (
            <span key={p.phrase} className="text-xs px-2 py-1 rounded bg-neutral-900 border border-neutral-800 text-neutral-300">
              &ldquo;{p.phrase}&rdquo; <span className="text-neutral-500">0/{p.newsDays}</span>
            </span>
          ))}
        </div>
      </Section>

      <Section
        title="Headline phrases most over-represented on boom days"
        sub="Uni/bi/trigrams in primary headlines (company names removed), boom days vs control days, ranked by log-odds z-score. Counts are days."
      >
        <div className="flex flex-wrap gap-2">
          {study.phrases.boomEnriched.map((p) => (
            <span key={p.phrase} className="text-xs px-2 py-1 rounded bg-neutral-900 border border-neutral-800 text-neutral-200">
              &ldquo;{p.phrase}&rdquo;{" "}
              <span className="text-neutral-500">
                {p.boomDays}/{p.newsDays} · z {p.z.toFixed(1)}
              </span>
            </span>
          ))}
        </div>
      </Section>

      <Section title="Examples: biggest booms in the window" sub="Headline shown is the one carrying the primary catalyst; excerpt is the cleaned article text.">
        <ul className="space-y-2">
          {study.topBooms.map((e) => (
            <ExampleCard key={`${e.ticker}-${e.date}`} e={e} />
          ))}
        </ul>
      </Section>

      <Section title="Booms with no primary headline" sub="No article at all, or only roundup/reaction pieces, in the prior-close-to-close window.">
        <ul className="space-y-2">
          {study.noNewsBooms.map((e) => (
            <ExampleCard key={`${e.ticker}-${e.date}`} e={e} />
          ))}
        </ul>
      </Section>

      <Section title="Methodology">
        <ul className="list-disc pl-5 space-y-1 text-sm text-neutral-400 max-w-4xl">
          {study.methodology.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </Section>

      <Section title="Caveats and sample size">
        <ul className="list-disc pl-5 space-y-1 text-sm text-neutral-400 max-w-4xl">
          {study.caveats.map((m) => (
            <li key={m}>{m}</li>
          ))}
          <li>
            Sample: {s.tickers} tickers ({s.tickersWithNews} with any news), {s.articles.toLocaleString()} articles (
            {s.reactionArticles} reaction/roundup excluded), {s.newsDays.toLocaleString()} news days, {s.booms} booms (
            {s.boomsWithPrimaryNews} with a primary headline), {s.controls.toLocaleString()} control days, {s.mids} mid
            days. Articles per month:{" "}
            {Object.entries(s.articlesPerMonth)
              .map(([m, n]) => `${m}: ${n}`)
              .join(", ")}
            .
          </li>
        </ul>
      </Section>
    </div>
  );
}
