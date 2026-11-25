"use client";

import { useRef, useState } from "react";
import type { PrecursorScore } from "@/types/precursor";
import type { GainerEvent, Bar } from "@/types/market";
import type { NewsHeadline } from "@/types/news";
import type { InsiderTransaction } from "@/types/insider";
import { PriceChart, type InsiderMarker } from "./PriceChart";

const featureLabels: Record<string, string> = {
  relativeVolume: "Relative volume (vs. 30d baseline)",
  volatilityContraction: "Volatility contraction",
  rangeTightening: "Range tightening (coiling)",
  proximityToHighLow: "Proximity to recent high/low",
  benchmarkCorrelation: "Sector benchmark correlation",
  macroActivity: "Macro news activity",
  insiderActivity: "Insider buying/selling",
};

const featureExplanations: Record<string, string> = {
  relativeVolume:
    "Recent average volume vs. the 30 days before that. Above 1.0 means volume was already picking up ahead of the spike — higher is a stronger signal.",
  volatilityContraction:
    'Longer-window volatility (ATR) divided by recent-window volatility. Above 1.0 means the stock had gone quiet right before the spike — lower day-to-day swings, sometimes called "coiling."',
  rangeTightening:
    "Same idea as volatility contraction, measured on the daily high-low range specifically. Above 1.0 means daily ranges had been narrowing.",
  proximityToHighLow:
    "Where price sat within its recent trading range: 0 = at the recent low, 1 = at the recent high. Values near 1 mean the stock was already pushing toward new highs before the spike.",
  benchmarkCorrelation:
    'How closely the stock tracked a related sector ETF (e.g. gold miners for a gold miner) in the days before the spike, from -1 (opposite direction) to 1 (moved together). "n/a" means no relevant benchmark exists for this sector.',
  macroActivity:
    'Sector-relevant macro news volume (Fed, inflation, geopolitical) right now. Always "n/a" here — this only exists for the forward scanner, not history (Finnhub\'s general news has no date-range support).',
  insiderActivity:
    'Normalized from real SEC Form 4 filings — Finnhub\'s monthly insider-sentiment score for the month before the spike. Above 0.5 means net insider buying that month, below 0.5 means net selling. "n/a" means no insider filings on record for that period.',
};

const compositeExplanation =
  "A single 0-1 score blending the features above using the weights in src/lib/precursor/config.ts. Higher means the pre-spike window more closely resembled the setups seen before other historical big gainers in this data — it's a resemblance score, not a probability. Weights are still placeholders (see MASTER_PROMPT.md \"Precursor parameters\").";

export function TradeIdeaCard({
  tickerName,
  tickerSymbol,
  chartBars,
  precursorWindow,
  spikeDate,
  insiderMarkers,
  score,
  gainEvent,
  headlines,
  insiderTransactions,
}: {
  tickerName: string;
  tickerSymbol: string;
  chartBars: Bar[];
  precursorWindow?: { start: string; end: string };
  spikeDate: string;
  insiderMarkers?: InsiderMarker[];
  score: PrecursorScore;
  gainEvent: GainerEvent;
  headlines: NewsHeadline[];
  insiderTransactions: InsiderTransaction[];
}) {
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const captureRef = useRef<HTMLDivElement>(null);

  const handleExplain = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score, gainEvent, headlines, insiderTransactions }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to generate explanation.");
      setExplanation(data.explanation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error.");
    } finally {
      setLoading(false);
    }
  };

  const handleExportPdf = async () => {
    if (!captureRef.current) return;
    setExporting(true);
    try {
      const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([
        import("html2canvas-pro"),
        import("jspdf"),
      ]);
      const canvas = await html2canvas(captureRef.current, { backgroundColor: "#0a0a0a", scale: 2 });
      const imgData = canvas.toDataURL("image/png");
      const pdf = new jsPDF({
        orientation: canvas.width > canvas.height ? "landscape" : "portrait",
        unit: "px",
        format: [canvas.width, canvas.height],
      });
      pdf.addImage(imgData, "PNG", 0, 0, canvas.width, canvas.height);
      pdf.save(`${tickerSymbol}_${gainEvent.date}_trade_idea.pdf`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div ref={captureRef} className="bg-black p-2 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">Spike detail</h2>
        <PriceChart
          bars={chartBars}
          precursorWindow={precursorWindow}
          spikeDate={spikeDate}
          insiderMarkers={insiderMarkers}
        />
      </div>

      <div>
        <h2 className="text-sm font-semibold text-neutral-300 mb-2">
          Precursor breakdown as of {score.asOfDate} (day before the spike)
        </h2>
        <table className="w-full text-sm border-collapse max-w-3xl">
          <tbody>
            {Object.entries(score.features).map(([key, value]) => (
              <tr key={key} className="border-b border-neutral-900 align-top">
                <td className="py-2 pr-4 text-neutral-400 whitespace-nowrap">
                  {featureLabels[key] ?? key}
                </td>
                <td className="py-2 pr-4 whitespace-nowrap">
                  {value === null ? <span className="text-neutral-600">n/a</span> : value.toFixed(2)}
                </td>
                <td className="py-2 pr-4 text-xs text-neutral-500">{featureExplanations[key]}</td>
              </tr>
            ))}
            <tr className="align-top">
              <td className="py-2 pr-4 font-semibold whitespace-nowrap">Composite precursor score</td>
              <td className="py-2 pr-4 font-semibold whitespace-nowrap">{score.composite.toFixed(2)} / 1.00</td>
              <td className="py-2 pr-4 text-xs text-neutral-500">{compositeExplanation}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="space-y-3">
        <div className="flex gap-2">
          <button
            onClick={handleExplain}
            disabled={loading}
            className="text-sm px-3 py-2 rounded bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 disabled:opacity-50"
          >
            {loading ? "Generating…" : "Generate trade-idea explanation"}
          </button>
          {explanation && (
            <button
              onClick={handleExportPdf}
              disabled={exporting}
              className="text-sm px-3 py-2 rounded bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 disabled:opacity-50"
            >
              {exporting ? "Exporting…" : "Download PDF"}
            </button>
          )}
        </div>
        {error && <p className="text-sm text-red-400">{error}</p>}
        {explanation && (
          <div className="text-sm bg-neutral-900 border border-neutral-800 rounded p-3 whitespace-pre-wrap">
            <div className="font-medium mb-1">
              {tickerName} ({tickerSymbol}) — {gainEvent.date}
            </div>
            {explanation}
          </div>
        )}
      </div>
    </div>
  );
}
