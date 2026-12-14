import type { BaseRates } from "@/lib/study/gapper-odds";
import { count, pct, signedPct } from "./format";

/**
 * Base rates for the "buy the 9:30 open, sell the same day" goal: how often a gapper's high,
 * close and low reached each distance from the open. `extra` adds the same rows for other
 * groups (the sample without a market-wide gap day, a sector filter).
 */
export function BaseRateTable({ base, extra = [], note }: { base: BaseRates; extra?: { label: string; base: BaseRates }[]; note?: string | null }) {
  const groups = [{ label: "All gappers", base }, ...extra.filter((g) => g.base.n > 0)];
  const high50 = base.highAtLeast.find((r) => r.threshold === 0.5)?.share ?? NaN;
  const close50 = base.closeAtLeast.find((r) => r.threshold === 0.5)?.share ?? NaN;
  const oneIn = (share: number) => (share > 0 ? `about 1 in ${Math.round(1 / share)}` : "never");

  return (
    <div className="space-y-3">
      <p className="text-xs text-neutral-400 max-w-3xl">
        A +50% day from the 9:30 open: the high got there on <span className="text-neutral-100 font-semibold">{pct(high50, 1)}</span> of
        gappers ({oneIn(high50)}), and the close was still that far up on{" "}
        <span className="text-neutral-100 font-semibold">{pct(close50, 1)}</span> ({oneIn(close50)}). The high is the best possible exit;
        nobody sells it exactly. The typical gapper peaked {signedPct(base.high.p50)} above the open (mean {signedPct(base.meanHigh)}, pulled
        up by a few huge days), dipped {signedPct(base.low.p50)} below it and closed {signedPct(base.close.p50)} from it (mean{" "}
        {signedPct(base.meanClose)}).
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="overflow-x-auto">
          <table className="text-sm border-collapse tabular-nums self-start w-full">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
                <th className="py-2 pr-4 font-normal">Above the open by at least</th>
                {base.highAtLeast.map((r) => (
                  <th key={r.threshold} className="py-2 pr-4 font-normal text-right">
                    {signedPct(r.threshold, 0)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g, i) => (
                <tr key={`high-${g.label}`} className={`border-b border-neutral-900 ${i === 0 ? "text-neutral-300" : "text-neutral-500"}`}>
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    High of the day reached it
                    <span className="text-[11px] text-neutral-500">{` · ${g.label}, n = ${count(g.base.n)}`}</span>
                  </td>
                  {g.base.highAtLeast.map((r) => (
                    <td key={r.threshold} className={`py-1.5 pr-4 text-right ${i === 0 ? "text-neutral-100" : "text-neutral-400"}`}>
                      {pct(r.share, 1)}
                    </td>
                  ))}
                </tr>
              ))}
              {groups.map((g, i) => (
                <tr key={`close-${g.label}`} className={`border-b border-neutral-900 ${i === 0 ? "text-neutral-300" : "text-neutral-500"}`}>
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    CLOSE was that far up
                    <span className="text-[11px] text-neutral-500">{` · ${g.label}`}</span>
                  </td>
                  {g.base.closeAtLeast.map((r) => (
                    <td key={r.threshold} className={`py-1.5 pr-4 text-right ${i === 0 ? "text-neutral-100" : "text-neutral-400"}`}>
                      {pct(r.share, 1)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="overflow-x-auto">
          <table className="text-sm border-collapse tabular-nums self-start w-full">
            <thead>
              <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-[11px] tracking-wide">
                <th className="py-2 pr-4 font-normal">Below the open by at least</th>
                {base.lowAtMost.map((r) => (
                  <th key={r.threshold} className="py-2 pr-4 font-normal text-right">
                    {signedPct(r.threshold, 0)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g, i) => (
                <tr key={`low-${g.label}`} className={`border-b border-neutral-900 ${i === 0 ? "text-neutral-300" : "text-neutral-500"}`}>
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    Low of the day reached it
                    <span className="text-[11px] text-neutral-500">{` · ${g.label}, n = ${count(g.base.n)}`}</span>
                  </td>
                  {g.base.lowAtMost.map((r) => (
                    <td key={r.threshold} className={`py-1.5 pr-4 text-right ${i === 0 ? "text-neutral-100" : "text-neutral-400"}`}>
                      {pct(r.share, 1)}
                    </td>
                  ))}
                </tr>
              ))}
              {groups.map((g, i) => (
                <tr key={`up-${g.label}`} className={`border-b border-neutral-900 ${i === 0 ? "text-neutral-300" : "text-neutral-500"}`}>
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    Closed above the open
                    <span className="text-[11px] text-neutral-500">{` · ${g.label}`}</span>
                  </td>
                  <td className={`py-1.5 pr-4 text-right ${i === 0 ? "text-neutral-100" : "text-neutral-400"}`} colSpan={g.base.lowAtMost.length}>
                    {pct(g.base.targets.closeUp, 1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {note && <p className="text-[11px] text-neutral-500 max-w-3xl">{note}</p>}
    </div>
  );
}
