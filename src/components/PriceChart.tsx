"use client";

import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Bar,
  Scatter,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceArea,
  CartesianGrid,
} from "recharts";
import type { Bar as PriceBar } from "@/types/market";
import { formatShareVolume, formatDollarAmount } from "@/lib/format";
import { insiderCodeColor, insiderCodeLabels } from "@/lib/insiderCodes";

export interface InsiderMarkerDetail {
  name: string;
  change: number;
  price: number | null;
  role?: string | null;
}

export interface InsiderMarker {
  date: string;
  code: string;
  details: InsiderMarkerDetail[];
}

interface TooltipPayloadItem {
  dataKey?: string;
  value?: number;
  payload?: { code: string; details: InsiderMarkerDetail[] };
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;

  const price = payload.find((p) => p.dataKey === "close");
  const volume = payload.find((p) => p.dataKey === "volume");
  const insider = payload.find((p) => p.dataKey === "y" && p.payload?.details);

  return (
    <div className="bg-neutral-900 border border-neutral-700 rounded p-2 text-xs space-y-1 max-w-xs">
      <div className="text-neutral-400">{label}</div>
      {price?.value != null && <div className="text-sky-400">Close: ${price.value.toFixed(2)}</div>}
      {volume?.value != null && (
        <div className="text-neutral-500">Volume: {formatShareVolume(volume.value)} shares</div>
      )}
      {insider?.payload && (
        <div className="border-t border-neutral-800 pt-1 mt-1">
          <div style={{ color: insiderCodeColor[insider.payload.code] ?? "#a3a3a3" }}>
            {insiderCodeLabels[insider.payload.code] ?? insider.payload.code}
          </div>
          {insider.payload.details.map((d, i) => (
            <div key={i} className="text-neutral-300">
              {d.name}
              {d.role ? ` (${d.role})` : ""}: {d.change > 0 ? "+" : ""}
              {d.change.toLocaleString()} sh
              {d.price != null ? ` @ $${d.price.toFixed(2)} = ${formatDollarAmount(Math.abs(d.change) * d.price)}` : ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PriceChart({
  bars,
  precursorWindow,
  spikeDate,
  insiderMarkers,
}: {
  bars: PriceBar[];
  precursorWindow?: { start: string; end: string };
  spikeDate?: string;
  insiderMarkers?: InsiderMarker[];
}) {
  const data = bars.map((b) => ({ ...b }));
  const markersByDate = new Map((insiderMarkers ?? []).map((m) => [m.date, m]));
  // Scatter must get one entry per bar, in the same order/length as `data` — Recharts aligns a
  // series' own `data` array to the shared category axis by INDEX, not by matching the date
  // value. A shorter array (just the marker days) renders at the wrong x position entirely.
  const scatterData = data.map((bar) => {
    const marker = markersByDate.get(bar.date);
    return marker
      ? { date: bar.date, y: bar.close, code: marker.code, details: marker.details }
      : { date: bar.date, y: null, code: null, details: null };
  });
  const codesShown = Array.from(new Set((insiderMarkers ?? []).map((m) => m.code)));

  // Explicit price domain computed only from real bar prices — the Scatter series carries
  // `y: null` for every non-marker day (needed to keep it index-aligned with the shared category
  // axis), and Recharts' "auto" domain calc was folding those nulls in as 0, flattening every
  // chart's real price range toward zero. Ignoring Scatter entirely for domain purposes fixes it.
  const prices = bars.flatMap((b) => [b.high, b.low]);
  const priceMin = prices.length > 0 ? Math.min(...prices) : 0;
  const priceMax = prices.length > 0 ? Math.max(...prices) : 1;
  const pricePad = (priceMax - priceMin) * 0.05 || priceMax * 0.05 || 1;
  // Rounded to 2dp — an unrounded domain (e.g. 1.28999999999998) produces long floating-point
  // tick labels that overflow the axis width and get clipped, showing only garbled tail digits.
  const priceDomain: [number, number] = [
    Number((priceMin - pricePad).toFixed(2)),
    Number((priceMax + pricePad).toFixed(2)),
  ];

  // Volume bars share the same plot area as the price line by default, which makes them tower
  // over it since the volume axis auto-scales to fill the full chart height. Padding the volume
  // domain to 4x its real max confines bars to roughly the bottom quarter, leaving the price
  // line the visual room it needs — the standard trading-chart layout.
  const maxVolume = Math.max(1, ...bars.map((b) => b.volume));
  const volumeDomain: [number, number] = [0, maxVolume * 4];

  return (
    <div>
      <ResponsiveContainer width="100%" height={320}>
        <ComposedChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="#262626" strokeDasharray="3 3" />
          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#a3a3a3" }} minTickGap={40} />
          <YAxis
            yAxisId="price"
            tick={{ fontSize: 10, fill: "#a3a3a3" }}
            domain={priceDomain}
            width={56}
            tickFormatter={(v: number) => `$${v.toFixed(2)}`}
          />
          <YAxis
            yAxisId="volume"
            orientation="right"
            domain={volumeDomain}
            tick={{ fontSize: 10, fill: "#525252" }}
            tickFormatter={formatShareVolume}
          />
          <Tooltip content={<ChartTooltip />} />
          {precursorWindow && (
            <ReferenceArea
              yAxisId="price"
              x1={precursorWindow.start}
              x2={precursorWindow.end}
              fill="#f59e0b"
              fillOpacity={0.1}
            />
          )}
          {spikeDate && (
            <ReferenceArea yAxisId="price" x1={spikeDate} x2={spikeDate} fill="#22c55e" fillOpacity={0.25} />
          )}
          <Bar yAxisId="volume" dataKey="volume" fill="#404040" barSize={2} />
          <Line
            yAxisId="price"
            type="monotone"
            dataKey="close"
            stroke="#38bdf8"
            dot={false}
            strokeWidth={1.5}
          />
          {scatterData.length > 0 && (
            <Scatter
              yAxisId="price"
              data={scatterData}
              dataKey="y"
              shape={(props: unknown) => {
                const p = props as {
                  cx: number;
                  cy: number;
                  payload: { code: string | null; details: InsiderMarkerDetail[] | null };
                };
                if (!p.payload.code || !p.payload.details) return <g />;
                const color = insiderCodeColor[p.payload.code] ?? "#a3a3a3";
                return (
                  <g>
                    <circle cx={p.cx} cy={p.cy} r={5} fill={color} stroke="#0a0a0a" strokeWidth={1} />
                    {p.payload.details.length > 1 && (
                      <text x={p.cx} y={p.cy - 9} fontSize={9} fill={color} textAnchor="middle">
                        {p.payload.details.length}
                      </text>
                    )}
                  </g>
                );
              }}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      {codesShown.length > 0 && (
        <div className="flex gap-3 flex-wrap text-[10px] text-neutral-500 mt-1">
          <span className="text-neutral-600">Insider activity (hover a dot for details):</span>
          {codesShown.map((code) => (
            <span key={code} className="flex items-center gap-1">
              <span
                className="inline-block w-2 h-2 rounded-full"
                style={{ background: insiderCodeColor[code] ?? "#a3a3a3" }}
              />
              {insiderCodeLabels[code] ?? code}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
