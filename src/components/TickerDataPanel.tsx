import { promises as fs } from "fs";
import path from "path";
import { lookupSymbols } from "@/lib/data/tradingview";
import { marketClock } from "@/lib/data/session";
import { formatShareVolume } from "@/lib/format";
import { TickerOddsBlock } from "@/components/premarket/candidates/TickerOddsBlock";

/**
 * "What the data says" panel in the ticker page's right sidebar: what the one-year gapper
 * history says about THIS stock.
 *   1. Today's pre-market state.
 *   2. How past gappers with the same size of pre-market move went on to trade
 *      (data/premarket-doubles.json, built by scripts/premarket-doubles.mjs).
 *   3. This stock's own record on the days it gapped up 10%+
 *      (data/gapper-history.json, built by scripts/gapper-odds.mjs).
 * Reads only the two small result files (cached in memory until they change) and makes one
 * cached TradingView lookup, so it adds nothing noticeable to the page load. Deliberately has
 * no imports from the study modules, so a change there can never break the ticker page.
 *
 * Everything here is a historical frequency from past gappers, not a prediction.
 */

const DATA_DIR = path.join(process.cwd(), "data");
const MIN_PM_VOLUME = 50_000;
const GAP_MIN = 0.1;

// ---------------------------------------------------------------------------------------------
// Cached file reads

const fileMemo = new Map<string, { mtimeMs: number; value: unknown }>();

async function readJsonCached<T>(name: string): Promise<T | null> {
  const file = path.join(DATA_DIR, name);
  try {
    const stat = await fs.stat(file);
    const hit = fileMemo.get(name);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.value as T;
    const value = JSON.parse(await fs.readFile(file, "utf-8")) as T;
    fileMemo.set(name, { mtimeMs: stat.mtimeMs, value });
    return value;
  } catch {
    return null; // not built yet
  }
}

interface GapDay {
  date: string;
  gapPct: number; // the actual 9:30 open vs the prior close
  pmHighPct: number;
  pmVolume: number;
  highPct: number; // regular-session high vs the open
  lowPct: number;
  closePct: number; // close vs the open
  minutesToHigh: number;
}

interface HistoryFile {
  sample?: { sessions?: number; firstDate?: string; lastDate?: string; n?: number };
  fields?: string[];
  rows?: (string | number | null)[][];
}

/** This symbol's gap days, newest first, plus the sample the file covers. */
async function gapDaysFor(symbol: string): Promise<{ days: GapDay[]; sample: HistoryFile["sample"] } | null> {
  const file = await readJsonCached<HistoryFile>("gapper-history.json");
  if (!file?.fields || !file.rows) return null;
  const at = (name: string) => file.fields!.indexOf(name);
  const idx = {
    symbol: at("symbol"),
    date: at("date"),
    gapPct: at("openGapPct"),
    pmHighPct: at("pmHighPct"),
    pmVolume: at("pmVolume"),
    highPct: at("highPct"),
    lowPct: at("lowPct"),
    closePct: at("closePct"),
    minutesToHigh: at("minutesToHigh"),
  };
  if (Object.values(idx).some((i) => i < 0)) return null; // file layout changed
  const days: GapDay[] = [];
  for (const row of file.rows) {
    if (row[idx.symbol] !== symbol) continue;
    days.push({
      date: String(row[idx.date]),
      gapPct: Number(row[idx.gapPct]),
      pmHighPct: Number(row[idx.pmHighPct]),
      pmVolume: Number(row[idx.pmVolume]),
      highPct: Number(row[idx.highPct]),
      lowPct: Number(row[idx.lowPct]),
      closePct: Number(row[idx.closePct]),
      minutesToHigh: Number(row[idx.minutesToHigh]),
    });
  }
  days.sort((a, b) => b.date.localeCompare(a.date));
  return { days, sample: file.sample };
}

interface Bucket {
  label: string;
  n: number;
  shareHod20: number;
  shareHod50: number;
  shareClosedAboveOpen: number;
  medianOpenToClose: number;
  medianDrawdown: number;
  sharePmHighNeverBeaten: number;
  medianMinutesToHod: number;
}

interface DoublesFile {
  params?: { bucketEdges?: number[] };
  dateRange?: { sessions?: number };
  market?: { forwardAll?: Bucket; forwardByPmLast?: Bucket[] };
}

function isBucket(b: unknown): b is Bucket {
  if (!b || typeof b !== "object") return false;
  const r = b as Record<string, unknown>;
  return (
    typeof r.label === "string" &&
    ["n", "shareHod20", "shareHod50", "shareClosedAboveOpen", "medianOpenToClose", "medianDrawdown", "sharePmHighNeverBeaten", "medianMinutesToHod"].every(
      (k) => typeof r[k] === "number"
    )
  );
}

/** Past gappers whose last pre-market price was up about as much as `pmLastPct`, and all gappers. */
async function bucketFor(pmLastPct: number): Promise<{ bucket: Bucket; all: Bucket; sessions: number | null } | null> {
  const file = await readJsonCached<DoublesFile>("premarket-doubles.json");
  const edges = file?.params?.bucketEdges;
  const buckets = file?.market?.forwardByPmLast;
  const all = file?.market?.forwardAll;
  if (!edges || !buckets || buckets.length !== edges.length + 1 || !isBucket(all)) return null;
  const bucket = buckets[edges.filter((e) => pmLastPct >= e).length];
  if (!isBucket(bucket)) return null;
  return { bucket, all, sessions: file?.dateRange?.sessions ?? null };
}

// ---------------------------------------------------------------------------------------------
// Formatting

const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
const signed = (v: number, digits = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(digits)}%`;
const tone = (v: number) => (v > 0 ? "text-emerald-400" : v < 0 ? "text-red-400" : "text-neutral-300");

/** Clock time (ET) `minutes` after the 9:30 open. */
function clockAfterOpen(minutes: number): string {
  const m = 570 + Math.round(minutes);
  const h = Math.floor(m / 60);
  return `${h > 12 ? h - 12 : h}:${String(m % 60).padStart(2, "0")}${h >= 12 ? "pm" : "am"}`;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-xs uppercase tracking-wide text-neutral-500 mb-1">{children}</div>;
}

function StatRow({ label, value, all, valueClass }: { label: string; value: string; all: string; valueClass?: string }) {
  return (
    <tr className="border-t border-neutral-900">
      <td className="py-1 pr-2 text-neutral-400">{label}</td>
      <td className={`py-1 text-right font-medium ${valueClass ?? "text-neutral-100"}`}>{value}</td>
      <td className="py-1 pl-2 text-right text-neutral-500">{all}</td>
    </tr>
  );
}

// ---------------------------------------------------------------------------------------------

export async function TickerDataPanel({ symbol }: { symbol: string }) {
  const [rows, history] = await Promise.all([lookupSymbols([symbol]).catch(() => []), gapDaysFor(symbol)]);
  const row = rows.find((r) => r.symbol === symbol) ?? null;
  const { phase } = marketClock();

  const pm = row?.premarketChangePct ?? null;
  const pmVolume = row?.premarketVolume ?? null;
  const gapping = pm !== null && pm >= GAP_MIN && (pmVolume ?? 0) >= MIN_PM_VOLUME;
  const stats = gapping ? await bucketFor(pm) : null;

  // One line on where the stock stands today.
  const when = phase === "premarket" ? "pre-market" : phase === "closed" ? "in the last pre-market session" : "pre-market today";
  let state: string;
  if (pm === null) {
    state = "No pre-market trades to go on.";
  } else if (gapping) {
    state = `Up ${signed(pm)} ${when} on ${formatShareVolume(pmVolume ?? 0)} shares: a gapper.`;
  } else if (pm >= GAP_MIN) {
    state = `Up ${signed(pm)} ${when}, but on only ${formatShareVolume(pmVolume ?? 0)} shares, too thin for the gapper statistics.`;
  } else {
    state = `${pm >= 0 ? "Up" : "Down"} ${signed(pm)} ${when}: not gapping up, so the gapper odds do not apply today.`;
  }

  const days = history?.days ?? [];
  const closedUp = days.filter((d) => d.closePct > 0).length;
  const shown = days.slice(0, 8);

  return (
    <div className="border border-neutral-700 rounded bg-neutral-950 p-4 space-y-4">
      <div>
        <div className="text-xs uppercase tracking-wide text-neutral-500">What the data says</div>
        <p className="text-sm text-neutral-200 mt-1">{state}</p>
      </div>

      <TickerOddsBlock symbol={symbol} />

      {stats && (
        <div>
          <Label>
            Past gappers up {stats.bucket.label.toLowerCase()} pre-market (n={stats.bucket.n.toLocaleString()})
          </Label>
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="text-neutral-500">
                <th className="text-left font-normal pb-1">After the 9:30 open</th>
                <th className="text-right font-normal pb-1">Like this</th>
                <th className="text-right font-normal pb-1 pl-2">All gappers</th>
              </tr>
            </thead>
            <tbody>
              <StatRow label="Traded 20%+ above the open" value={pct(stats.bucket.shareHod20)} all={pct(stats.all.shareHod20)} />
              <StatRow label="Traded 50%+ above the open" value={pct(stats.bucket.shareHod50)} all={pct(stats.all.shareHod50)} />
              <StatRow label="Closed above the open" value={pct(stats.bucket.shareClosedAboveOpen)} all={pct(stats.all.shareClosedAboveOpen)} />
              <StatRow
                label="Median open to close"
                value={signed(stats.bucket.medianOpenToClose)}
                all={signed(stats.all.medianOpenToClose)}
                valueClass={tone(stats.bucket.medianOpenToClose)}
              />
              <StatRow
                label="Median worst dip"
                value={signed(stats.bucket.medianDrawdown)}
                all={signed(stats.all.medianDrawdown)}
                valueClass="text-red-400"
              />
              <StatRow
                label="Never beat the pre-market high"
                value={pct(stats.bucket.sharePmHighNeverBeaten)}
                all={pct(stats.all.sharePmHighNeverBeaten)}
              />
              <StatRow
                label="Median time of the high"
                value={`${clockAfterOpen(stats.bucket.medianMinutesToHod)} ET`}
                all={clockAfterOpen(stats.all.medianMinutesToHod)}
              />
            </tbody>
          </table>
          {stats.bucket.n < 30 && <p className="text-[11px] text-amber-300 mt-1">Small sample: treat these as a rough guide.</p>}
        </div>
      )}

      <div>
        <Label>
          {symbol}&apos;s own gap days{history?.sample?.sessions ? `, last ${history.sample.sessions} sessions` : ""}
        </Label>
        {history === null ? (
          <p className="text-xs text-neutral-500">The gapper history has not been built yet.</p>
        ) : days.length === 0 ? (
          <p className="text-xs text-neutral-400">
            {symbol} did not gap up 10%+ on real pre-market volume in that time, so there is no record of its own to go
            on.
          </p>
        ) : (
          <>
            <p className="text-xs text-neutral-300">
              Gapped up 10%+ on {days.length} day{days.length === 1 ? "" : "s"}. Closed above the open on {closedUp} of
              them. Median best exit {signed(median(days.map((d) => d.highPct)))} above the open; median close{" "}
              <span className={tone(median(days.map((d) => d.closePct)))}>{signed(median(days.map((d) => d.closePct)))}</span>.
            </p>
            <table className="w-full text-xs tabular-nums mt-2">
              <thead>
                <tr className="text-neutral-500">
                  <th className="text-left font-normal pb-1">Date</th>
                  <th className="text-right font-normal pb-1">Gap</th>
                  <th className="text-right font-normal pb-1">High</th>
                  <th className="text-right font-normal pb-1">at</th>
                  <th className="text-right font-normal pb-1">Close</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.date} className="border-t border-neutral-900">
                    <td className="py-1 text-neutral-400">{d.date.slice(2)}</td>
                    <td className="py-1 text-right text-neutral-300">{signed(d.gapPct, 0)}</td>
                    <td className="py-1 text-right text-emerald-400">{signed(d.highPct, 0)}</td>
                    <td className="py-1 text-right text-neutral-500">{clockAfterOpen(d.minutesToHigh)}</td>
                    <td className={`py-1 text-right ${tone(d.closePct)}`}>{signed(d.closePct, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-neutral-600 mt-1">
              High and close are measured from the 9:30 open.{days.length > shown.length ? ` Latest ${shown.length} of ${days.length}.` : ""}
            </p>
          </>
        )}
      </div>

      <p className="text-[11px] leading-snug text-neutral-600 border-t border-neutral-800 pt-2">
        From US stocks that gapped up 10%+ with 50K+ pre-market shares
        {history?.sample?.firstDate ? `, ${history.sample.firstDate} to ${history.sample.lastDate}` : ""}
        {history?.sample?.n ? ` (${history.sample.n.toLocaleString()} gap days)` : ""}. Only stocks still listed today
        are included, which flatters the numbers a little. Historical frequencies, not a prediction.
      </p>
    </div>
  );
}
