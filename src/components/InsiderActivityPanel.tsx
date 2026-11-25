import type { InsiderTransaction } from "@/types/insider";
import { insiderCodeLabels } from "@/lib/insiderCodes";
import { formatDollarAmount } from "@/lib/format";

export function InsiderActivityPanel({ transactions }: { transactions: InsiderTransaction[] }) {
  if (transactions.length === 0) {
    return <p className="text-sm text-neutral-600">No insider transactions on record for this window.</p>;
  }

  return (
    <div>
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-neutral-500 border-b border-neutral-800 uppercase text-xs tracking-wide">
            <th className="py-2 pr-4">Insider</th>
            <th className="py-2 pr-4">Role</th>
            <th className="py-2 pr-4">Date</th>
            <th className="py-2 pr-4">Type</th>
            <th className="py-2 pr-4">Shares</th>
            <th className="py-2 pr-4">Price</th>
            <th className="py-2 pr-4">Value</th>
          </tr>
        </thead>
        <tbody>
          {transactions.map((t, i) => (
            <tr key={`${t.name}-${t.transactionDate}-${i}`} className="border-b border-neutral-900">
              <td className="py-2 pr-4">{t.name}</td>
              <td className="py-2 pr-4 text-neutral-400">
                {t.role === undefined ? (
                  <span className="text-neutral-700">…</span>
                ) : t.role === null ? (
                  <span className="text-neutral-700">unknown</span>
                ) : (
                  t.role.title
                )}
              </td>
              <td className="py-2 pr-4 text-neutral-400 tabular-nums">{t.transactionDate}</td>
              <td
                className={
                  t.change > 0 ? "py-2 pr-4 text-emerald-400" : t.change < 0 ? "py-2 pr-4 text-red-400" : "py-2 pr-4 text-neutral-400"
                }
              >
                {insiderCodeLabels[t.transactionCode] ?? t.transactionCode}
              </td>
              <td className="py-2 pr-4 tabular-nums">
                {t.change > 0 ? "+" : ""}
                {t.change.toLocaleString()}
              </td>
              <td className="py-2 pr-4 tabular-nums">{t.price != null ? `$${t.price.toFixed(2)}` : "n/a"}</td>
              <td className="py-2 pr-4 tabular-nums">
                {t.price != null ? formatDollarAmount(Math.abs(t.change) * t.price) : "n/a"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-neutral-600 mt-2">
        Roles are real, from each filing&apos;s SEC Form 4 XML — not inferred. &quot;Award/grant&quot;
        is often routine compensation vesting, not a discretionary buy — &quot;Open-market
        buy&quot; is the strongest signal of an insider spending their own money.
      </p>
    </div>
  );
}
