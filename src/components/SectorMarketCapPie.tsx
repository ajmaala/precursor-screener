"use client";

import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { formatMarketCap } from "@/lib/format";

export function SectorMarketCapPie({
  symbol,
  symbolMarketCap,
  sectorTotal,
  sector,
  totalPeers,
}: {
  symbol: string;
  symbolMarketCap: number;
  sectorTotal: number;
  sector: string;
  totalPeers: number;
}) {
  const rest = Math.max(0, sectorTotal - symbolMarketCap);
  const data =
    rest > 0
      ? [
          { name: symbol, value: symbolMarketCap },
          { name: "Rest of sector", value: rest },
        ]
      : [{ name: symbol, value: symbolMarketCap }];
  const colors = ["#38bdf8", "#404040"];

  return (
    <div className="w-full max-w-[220px]">
      <div className="text-xs text-neutral-500 mb-1">{sector} market cap</div>
      <div className="h-40">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              innerRadius={35}
              outerRadius={60}
              paddingAngle={data.length > 1 ? 2 : 0}
              startAngle={90}
              endAngle={-270}
              isAnimationActive={false}
            >
              {data.map((entry, i) => (
                <Cell key={entry.name} fill={colors[i % colors.length]} stroke="#0a0a0a" />
              ))}
            </Pie>
            <Tooltip
              contentStyle={{ background: "#171717", border: "1px solid #404040", fontSize: 11 }}
              formatter={(value, name) => [typeof value === "number" ? formatMarketCap(value) : value, name]}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <div className="text-[10px] text-neutral-600 mt-1">
        {symbol}: {formatMarketCap(symbolMarketCap)} of {formatMarketCap(sectorTotal)} total
        {totalPeers === 1 && (
          <span> — only one name tagged to this sector in the placeholder universe.</span>
        )}
      </div>
    </div>
  );
}
