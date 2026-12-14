import Link from "next/link";
import type { Forecast, SpikeFeatures } from "@/lib/study/followthrough";

function pct(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return "–";
  return `${(v * 100).toFixed(digits)}%`;
}

function signed(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "–";
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
}

function Odds({ label, p, base, goodWhenHigh }: { label: string; p: number; base: number; goodWhenHigh: boolean }) {
  const better = goodWhenHigh ? p > base + 0.03 : p < base - 0.03;
  const worse = goodWhenHigh ? p < base - 0.03 : p > base + 0.03;
  const color = better ? "text-emerald-400" : worse ? "text-red-400" : "text-neutral-200";
  const bar = better ? "bg-emerald-400" : worse ? "bg-red-400" : "bg-neutral-400";
  return (
    <div>
      <div className="flex justify-between items-baseline text-xs">
        <span className="text-neutral-400">{label}</span>
        <span className="tabular-nums">
          <span className={`text-base font-semibold ${color}`}>{pct(p)}</span>
          <span className="text-neutral-500"> vs {pct(base)} typical</span>
        </span>
      </div>
      <div className="h-1.5 rounded bg-neutral-800 overflow-hidden mt-1">
        <div className={`h-full ${bar}`} style={{ width: `${Math.min(100, Math.max(2, p * 100))}%` }} />
      </div>
    </div>
  );
}

/**
 * "Will it keep running?" panel: odds for the session after a +20% day, from the most similar
 * historical spikes (see src/lib/study/followthrough.ts). All returns are measured from the
 * spike day's close.
 */
export function FollowThroughPanel({
  spikeDate,
  features,
  forecast,
  totalEvents,
}: {
  spikeDate: string;
  features: SpikeFeatures;
  forecast: Forecast;
  totalEvents: number;
}) {
  const s = forecast.similar;
  const b = forecast.base;
  const verdict =
    forecast.pFlop20 >= 0.3
      ? { text: "High flop risk", className: "text-red-400" }
      : forecast.pPop10 >= 0.45 && forecast.pFlop20 < 0.2
        ? { text: "Better-than-usual odds of another push", className: "text-emerald-400" }
        : { text: "Typical spike: fade is the base case", className: "text-amber-300" };

  return (
    <div className="border border-neutral-700 rounded bg-neutral-950 p-4 space-y-4">
      <div>
        <div className="text-xs uppercase tracking-wide text-neutral-500">After the spike · will it keep running?</div>
        <div className={`text-lg font-semibold mt-1 ${verdict.className}`}>{verdict.text}</div>
        <div className="text-xs text-neutral-500 mt-1">
          Spike {spikeDate}: {signed(features.gain, 0)}, closed {pct(features.clv)} up its range,{" "}
          {features.relVol.toFixed(0)}x volume, day {features.runDay} of the run.
        </div>
      </div>

      <div className="space-y-3">
        <Odds label="Next day closes green" p={forecast.pNextGreen} base={b.pNextGreen} goodWhenHigh />
        <Odds label="Next day trades 10%+ above this close" p={forecast.pPop10} base={0.36} goodWhenHigh />
        <Odds label="Down 20%+ three days later" p={forecast.pFlop20} base={b.pDown20By3} goodWhenHigh={false} />
      </div>

      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="text-neutral-500 text-left">
            <th className="font-normal py-1">Median, from spike close</th>
            <th className="font-normal py-1 text-right">Similar ({s.n})</th>
            <th className="font-normal py-1 text-right">All spikes</th>
          </tr>
        </thead>
        <tbody className="text-neutral-200">
          <tr className="border-t border-neutral-900">
            <td className="py-1 text-neutral-400">Next-day high</td>
            <td className="py-1 text-right">{signed(s.medNextHigh)}</td>
            <td className="py-1 text-right text-neutral-500">{signed(b.medNextHigh)}</td>
          </tr>
          <tr className="border-t border-neutral-900">
            <td className="py-1 text-neutral-400">Next-day low</td>
            <td className="py-1 text-right">{signed(s.medNextLow)}</td>
            <td className="py-1 text-right text-neutral-500">{signed(b.medNextLow)}</td>
          </tr>
          <tr className="border-t border-neutral-900">
            <td className="py-1 text-neutral-400">Next-day close</td>
            <td className="py-1 text-right">{signed(s.medNextClose)}</td>
            <td className="py-1 text-right text-neutral-500">{signed(b.medNextClose)}</td>
          </tr>
          <tr className="border-t border-neutral-900">
            <td className="py-1 text-neutral-400">Close 3 days later</td>
            <td className="py-1 text-right">{signed(s.medClose3)}</td>
            <td className="py-1 text-right text-neutral-500">{signed(b.medClose3)}</td>
          </tr>
        </tbody>
      </table>

      <div>
        <div className="text-xs uppercase tracking-wide text-neutral-500 mb-1">Most similar past spikes</div>
        <ul className="text-xs tabular-nums divide-y divide-neutral-900">
          {forecast.examples.map((e) => (
            <li key={`${e.symbol}-${e.date}`} className="flex justify-between py-1">
              <span>
                <Link href={`/ticker/${encodeURIComponent(e.symbol)}`} className="text-white font-semibold hover:underline">
                  {e.symbol}
                </Link>{" "}
                <span className="text-neutral-500">
                  {e.date} {signed(e.features.gain, 0)}
                </span>
              </span>
              <span className={e.outcome.nextClose >= 0 ? "text-emerald-400" : "text-red-400"}>
                next day {signed(e.outcome.nextClose, 0)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <p className="text-[11px] leading-snug text-neutral-600 border-t border-neutral-800 pt-2">
        Frequencies from {totalEvents.toLocaleString()} past +20% days (2016 on, ~600 volatile US stocks), matched on
        gain size, close position, gap share, volume, price and run length. Tested on 2025–26 data it never saw: the
        flop odds hold up well (AUC 0.72), the green-day odds only slightly beat a coin flip (AUC 0.55). Daily bars
        only; stocks that later delisted are missing, so real results are somewhat worse. Not a recommendation.
      </p>
    </div>
  );
}
