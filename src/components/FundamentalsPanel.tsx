import type { Fundamentals } from "@/types/company";
import { formatMarketCap } from "@/lib/format";

export function FundamentalsPanel({ fundamentals }: { fundamentals: Fundamentals | null }) {
  if (!fundamentals) {
    return <p className="text-sm text-neutral-600">Fundamentals unavailable right now.</p>;
  }

  const rows: [string, string][] = [
    ["P/E (TTM)", fundamentals.peTTM != null ? fundamentals.peTTM.toFixed(2) : "n/a"],
    ["EPS (TTM)", fundamentals.epsTTM != null ? `$${fundamentals.epsTTM.toFixed(2)}` : "n/a"],
    [
      "Market cap",
      fundamentals.marketCapitalization != null ? formatMarketCap(fundamentals.marketCapitalization) : "n/a",
    ],
    [
      "52-week range",
      fundamentals.week52High != null && fundamentals.week52Low != null
        ? `$${fundamentals.week52Low.toFixed(2)} – $${fundamentals.week52High.toFixed(2)}`
        : "n/a",
    ],
    ["Beta", fundamentals.beta != null ? fundamentals.beta.toFixed(2) : "n/a"],
    [
      "Dividend yield (TTM)",
      fundamentals.dividendYieldTTM != null ? `${fundamentals.dividendYieldTTM.toFixed(2)}%` : "n/a",
    ],
    [
      "Avg volume (10d)",
      fundamentals.avgVolume10Day != null ? `${fundamentals.avgVolume10Day.toFixed(2)}M shares` : "n/a",
    ],
    [
      "Avg volume (3mo)",
      fundamentals.avgVolume3Month != null ? `${fundamentals.avgVolume3Month.toFixed(2)}M shares` : "n/a",
    ],
  ];

  return (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="border border-neutral-800 rounded p-2">
            <div className="text-[10px] text-neutral-500 uppercase tracking-wide">{label}</div>
            <div className="font-medium tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <p className="text-xs text-neutral-600 mt-2">
        &quot;n/a&quot; on P/E, EPS, or dividend yield usually means the metric doesn&apos;t apply
        (e.g. no profit, or no dividend paid) — not missing data.
      </p>
    </div>
  );
}
