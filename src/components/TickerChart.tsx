"use client";

import { memo, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ZIndexLayer,
  DefaultZIndexes,
  usePlotArea,
  useYAxisScale,
  useIsTooltipActive,
  useActiveTooltipCoordinate,
} from "recharts";
import type { Bar as PriceBar } from "@/types/market";
import { formatShareVolume } from "@/lib/format";

/**
 * Ticker page chart. Intervals 1m-1h come from /api/intraday (Alpaca free IEX feed, real-time,
 * pre/after-market included, refreshed while open); D and W use the daily history passed in
 * from the server (W is aggregated from D here). Candles or line, with SMA20/50 overlays.
 *
 * The chart draws a window of the loaded bars. The slider under it, the mouse wheel and a drag
 * on the chart all move that window, and the axes, session shading and % readout follow it.
 */

type Interval = "1m" | "5m" | "15m" | "30m" | "1h" | "D" | "W";
type Range = "1D" | "5D" | "1M" | "3M" | "6M" | "YTD" | "1Y" | "5Y" | "MAX";

const INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "D", "W"];

const INTRADAY_TF: Partial<Record<Interval, string>> = {
  "1m": "1Min",
  "5m": "5Min",
  "15m": "15Min",
  "30m": "30Min",
  "1h": "1Hour",
};

/** Ranges offered per interval (kept small enough that the chart stays readable/fast). */
const RANGES_FOR: Record<Interval, Range[]> = {
  "1m": ["1D", "5D"],
  "5m": ["1D", "5D", "1M"],
  "15m": ["5D", "1M", "3M"],
  "30m": ["5D", "1M", "3M"],
  "1h": ["5D", "1M", "3M"],
  D: ["1M", "3M", "6M", "YTD", "1Y", "5Y", "MAX"],
  W: ["1Y", "5Y", "MAX"],
};
const DEFAULT_RANGE: Record<Interval, Range> = {
  "1m": "1D",
  "5m": "1D",
  "15m": "5D",
  "30m": "1M",
  "1h": "1M",
  D: "6M",
  W: "5Y",
};
/** Trading sessions per range, for intraday requests. */
const SESSIONS: Partial<Record<Range, number>> = { "1D": 1, "5D": 5, "1M": 22, "3M": 66 };
/** Daily bars per range. */
const DAILY_BARS: Partial<Record<Range, number>> = { "1M": 21, "3M": 63, "6M": 126, "1Y": 252, "5Y": 1260 };

/** The plot stops this far short of the chart's right edge (price axis + margin); its left edge is flush. */
const CHART_MARGIN = { top: 8, right: 8, bottom: 0, left: 0 };
const PRICE_AXIS_WIDTH = 64;
const PLOT_INSET_RIGHT = PRICE_AXIS_WIDTH + CHART_MARGIN.right;

/** Fewest bars a zoom can show. */
const MIN_BARS = 10;
/** Most bars on screen before the user zooms: one regular session of 1-minute bars, about 3px a candle. */
const HOME_BARS = 390;
/** Narrowest the slider draws its window, so it stays easy to grab when zoomed far in. */
const MIN_THUMB_PX = 24;

type Session = "pre" | "regular" | "post";

interface Candle {
  label: string;
  t: number; // bar time (ms); zoom windows are remembered by it
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  session?: Session; // intraday only
  day?: string; // intraday only: Eastern calendar day, to tell one session from the next
}

interface Point extends Candle {
  sma20: number | null;
  sma50: number | null;
}

interface IntradayBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** A stretch of the loaded bars, by index, both ends included. */
interface BarWindow {
  start: number;
  end: number;
}

/**
 * A window the user zoomed or panned to. Remembered by bar time rather than index, so a live
 * refresh (bars added at the end, old ones dropped at the start) keeps the same bars in view.
 */
interface Zoom {
  from: number; // time of the first bar in view
  to: number; // time of the last bar in view
  bars: number; // how many bars that was
  live: boolean; // the right edge sat on the latest bar: follow new bars as they arrive
  fromFirst: boolean; // the left edge sat on the first bar: keep it there
}

/** What a drag moves: one edge of the window, or the whole window. */
type Grip = "start" | "end" | "pan";

interface Drag {
  grip: Grip;
  surface: "slider" | "chart";
  pointerId: number;
  x: number; // pointer position at the press
  from: BarWindow; // window at the press
  total: number; // bars loaded at the press
  barsPerPx: number; // negative on the chart, where the bars follow the pointer
}

function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  values.forEach((v, i) => {
    sum += v;
    if (i >= period) sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  });
  return out;
}

/** Weekly candles keyed by the Monday of each week. */
function toWeekly(bars: PriceBar[]): Candle[] {
  const weeks = new Map<string, Candle>();
  for (const b of bars) {
    const d = new Date(`${b.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const key = d.toISOString().slice(0, 10);
    const w = weeks.get(key);
    if (!w) {
      weeks.set(key, { label: key, t: d.getTime(), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
    } else {
      w.high = Math.max(w.high, b.high);
      w.low = Math.min(w.low, b.low);
      w.close = b.close;
      w.volume += b.volume;
    }
  }
  return [...weeks.values()];
}

// Toronto and New York share the Eastern zone. The formatters are built once: creating them per
// bar took ~0.2ms each, which froze the page for a moment on every refresh of a long 1-minute chart.
const ET = "America/Toronto";
const ET_TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: ET });
const ET_DAY = new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: ET });
const ET_CLOCK = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: ET });

/** US equity session for a bar timestamp, in Toronto/New York time (same Eastern zone). */
function sessionOf(at: Date): Session {
  const parts = ET_CLOCK.formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const mins = h * 60 + m;
  if (mins < 9 * 60 + 30) return "pre";
  if (mins >= 16 * 60) return "post";
  return "regular";
}

/** An intraday bar labelled in Toronto time, tagged with its trading day and session. */
function toIntradayCandle(b: IntradayBar, multiDay: boolean): Candle {
  const at = new Date(b.time);
  const day = ET_DAY.format(at);
  const time = ET_TIME.format(at);
  return { ...b, label: multiDay ? `${day} ${time}` : time, t: at.getTime(), session: sessionOf(at), day };
}

/** Contiguous runs of pre-market / after-hours bars, as [first index, last index] spans. */
function extendedHoursSpans(points: Candle[]): { session: "pre" | "post"; from: number; to: number }[] {
  const spans: { session: "pre" | "post"; from: number; to: number }[] = [];
  points.forEach((p, i) => {
    if (!p.session || p.session === "regular") return;
    const last = spans[spans.length - 1];
    if (last && last.session === p.session && last.to === i - 1) {
      last.to = i;
    } else {
      spans.push({ session: p.session, from: i, to: i });
    }
  });
  return spans;
}

/** First index whose bar is at or after time `t` (bars are in time order). */
function indexAtOrAfter(series: Candle[], t: number): number {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The window shown before the user zooms. Daily/weekly and short intraday series show everything.
 * A long intraday series opens on its most recent whole sessions that fit in HOME_BARS (or the
 * last HOME_BARS bars when one session alone is longer), with the rest a slider-drag away.
 */
function homeWindow(series: Candle[], intraday: boolean): BarWindow {
  const n = series.length;
  if (!intraday || n <= HOME_BARS * 1.25) return { start: 0, end: n - 1 };
  let start = n;
  while (start > 0) {
    const day = series[start - 1].day;
    let open = start - 1;
    while (open > 0 && series[open - 1].day === day) open--;
    if (n - open > HOME_BARS) break;
    start = open;
  }
  return { start: start < n ? start : n - HOME_BARS, end: n - 1 };
}

/** Where a remembered zoom sits in the bars loaded now; `home` when there is none or its bars are gone. */
function windowFor(series: Candle[], zoom: Zoom | null, home: BarWindow): BarWindow {
  const n = series.length;
  if (!zoom || n === 0) return home;
  if (zoom.live) return { start: zoom.fromFirst ? 0 : Math.max(0, n - zoom.bars), end: n - 1 };
  const start = indexAtOrAfter(series, zoom.from);
  const end = indexAtOrAfter(series, zoom.to + 1) - 1;
  return start <= end ? { start, end } : home;
}

/** Moves one edge (keeping MIN_BARS in view) or slides the whole window, staying inside the `n` loaded bars. */
function moveWindow(grip: Grip, from: BarWindow, delta: number, n: number): BarWindow {
  const min = Math.min(MIN_BARS, n);
  if (grip === "start") {
    return { start: Math.max(0, Math.min(from.start + delta, from.end - min + 1)), end: from.end };
  }
  if (grip === "end") {
    return { start: from.start, end: Math.min(n - 1, Math.max(from.end + delta, from.start + min - 1)) };
  }
  const count = from.end - from.start + 1;
  const start = Math.max(0, Math.min(from.start + delta, n - count));
  return { start, end: start + count - 1 };
}

/** Close-price outline for the slider, in a 1000x100 box. Long series are thinned to their per-bucket extremes. */
function previewPaths(series: Candle[]): { line: string; area: string } | null {
  const n = series.length;
  if (n < 2) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const c of series) {
    if (c.close < min) min = c.close;
    if (c.close > max) max = c.close;
  }
  const at = (i: number) => {
    const x = ((i + 0.5) / n) * 1000;
    const y = max > min ? 6 + (1 - (series[i].close - min) / (max - min)) * 88 : 50;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };
  const bucket = Math.max(1, Math.ceil(n / 400));
  const pts: string[] = [];
  for (let i = 0; i < n; i += bucket) {
    let lo = i;
    let hi = i;
    for (let j = i + 1; j < Math.min(n, i + bucket); j++) {
      if (series[j].close < series[lo].close) lo = j;
      if (series[j].close > series[hi].close) hi = j;
    }
    pts.push(at(Math.min(lo, hi)));
    if (lo !== hi) pts.push(at(Math.max(lo, hi)));
  }
  const line = `M${pts.join("L")}`;
  const firstX = pts[0].split(",")[0];
  const lastX = pts[pts.length - 1].split(",")[0];
  return { line, area: `${line}L${lastX},100L${firstX},100Z` };
}

const SESSION_FILL: Record<Exclude<Session, "regular">, string> = { pre: "#f59e0b", post: "#3b82f6" };

const UP = "#34d399";
const DOWN = "#f87171";

/** Share of its time slot a bar spans; a candle's body is the same share of that again. */
const BAR_SHARE = 0.7;
/** The tallest volume bar in view reaches 1/4 of the plot's height. */
const VOLUME_HEADROOM = 4;

const SMA20_COLOR = "#fbbf24";
const SMA50_COLOR = "#a78bfa";

/** A pre-market / after-hours run of bars, by position among the bars on screen. */
interface SessionShade {
  session: "pre" | "post";
  id: number; // index of the run's first bar in the loaded series: stays the same while panning
  first: number;
  last: number;
}

const px = (v: number) => Math.round(v * 100) / 100;
const box = (x: number, y: number, w: number, h: number) => `M${px(x)},${px(y)}h${px(w)}v${px(h)}h${px(-w)}Z`;
const polyline = (pts: string[]) => (pts.length ? `M${pts.join("L")}` : "");

/**
 * SVG path data for the bars in view: volume bars, then either candles (wicks and bodies, by
 * colour) or the close line with the area under it, and the two SMAs. `plot` is the plot area in
 * pixels and `priceY` the price axis scale.
 */
function seriesPaths(
  points: Point[],
  plot: { x: number; y: number; width: number; height: number },
  priceY: (value: number) => number | undefined,
  maxVolume: number,
  candles: boolean,
  showSma: boolean
) {
  const slot = plot.width / points.length; // the x axis is a band scale: equal slots, bars centred
  const span = slot * BAR_SHARE;
  const width = span > 1 ? Math.round(span) : span; // whole pixels once there is room for them
  const body = Math.max(1, width * BAR_SHARE);
  const floor = plot.y + plot.height;
  const perShare = plot.height / (maxVolume * VOLUME_HEADROOM);
  const volume: string[] = [];
  const wicks: Record<"up" | "down", string[]> = { up: [], down: [] };
  const bodies: Record<"up" | "down", string[]> = { up: [], down: [] };
  const closes: string[] = [];
  const sma20: string[] = [];
  const sma50: string[] = [];
  points.forEach((p, i) => {
    const cx = plot.x + (i + 0.5) * slot;
    const rise = p.volume * perShare;
    if (rise > 0) volume.push(box(cx - width / 2, floor - rise, width, rise));
    const close = priceY(p.close);
    if (candles) {
      const high = priceY(p.high);
      const low = priceY(p.low);
      const open = priceY(p.open);
      if (high != null && low != null && open != null && close != null) {
        const side = p.close >= p.open ? "up" : "down";
        wicks[side].push(`M${px(cx)},${px(high)}V${px(low)}`);
        bodies[side].push(box(cx - body / 2, Math.min(open, close), body, Math.max(1, Math.abs(close - open))));
      }
    } else if (close != null) {
      closes.push(`${px(cx)},${px(close)}`);
    }
    if (showSma) {
      // Bars too early in the series to have an average are skipped; the line joins the rest.
      const y20 = p.sma20 == null ? undefined : priceY(p.sma20);
      const y50 = p.sma50 == null ? undefined : priceY(p.sma50);
      if (y20 != null) sma20.push(`${px(cx)},${px(y20)}`);
      if (y50 != null) sma50.push(`${px(cx)},${px(y50)}`);
    }
  });
  const line = polyline(closes);
  return {
    slot,
    volume: volume.join(""),
    upWicks: wicks.up.join(""),
    upBodies: bodies.up.join(""),
    downWicks: wicks.down.join(""),
    downBodies: bodies.down.join(""),
    line,
    area: closes.length ? `${line}V${px(floor)}H${closes[0].split(",")[0]}Z` : "",
    sma20: polyline(sma20),
    sma50: polyline(sma50),
  };
}

/**
 * Everything drawn from the bars in view (session shading, volume, candles or the close line, and
 * the SMAs) as a handful of SVG paths placed with the chart's own scales. Recharts' <Bar>, <Line>
 * and <ReferenceArea> can draw the same picture, but they rebuild a component tree per bar and
 * re-register with the chart whenever the bars change, which made every step of a pan or zoom
 * take about half a second. Recharts still lays out the axes, the grid and the tooltip.
 */
function Series({
  points,
  maxVolume,
  shades,
  candles,
  showSma,
  up,
}: {
  points: Point[];
  maxVolume: number;
  shades: SessionShade[];
  candles: boolean;
  showSma: boolean;
  up: boolean;
}) {
  const plot = usePlotArea();
  const priceY = useYAxisScale("price");
  const paths = useMemo(
    () => (plot && priceY && points.length > 0 ? seriesPaths(points, plot, priceY, maxVolume, candles, showSma) : null),
    [plot, priceY, points, maxVolume, candles, showSma]
  );
  if (!plot || !paths) return null;
  // The layers match where Recharts stacks its own shapes: shading and areas under bars, lines on top.
  return (
    <>
      <ZIndexLayer zIndex={DefaultZIndexes.area}>
        {shades.map((sh, i) => {
          const x = plot.x + sh.first * paths.slot;
          const fill = SESSION_FILL[sh.session];
          return (
            <g key={`${sh.session}-${sh.id}`}>
              <rect
                x={x}
                y={plot.y}
                width={(sh.last - sh.first + 1) * paths.slot}
                height={plot.height}
                fill={fill}
                fillOpacity={0.1}
              />
              {i < 6 && (
                <text x={x + 5} y={plot.y + 5} dy="0.71em" fontSize={10} fill={fill}>
                  {sh.session === "pre" ? "PRE" : "AH"}
                </text>
              )}
            </g>
          );
        })}
        {!candles && <path d={paths.area} fill="url(#tickerFill)" />}
        {!candles && <path d={paths.line} fill="none" stroke={up ? UP : DOWN} strokeWidth={1.5} />}
      </ZIndexLayer>
      <ZIndexLayer zIndex={DefaultZIndexes.bar}>
        <path d={paths.volume} fill="#3f3f46" />
        {candles && <path d={paths.upWicks} fill="none" stroke={UP} strokeWidth={1} />}
        {candles && <path d={paths.upBodies} fill={UP} />}
        {candles && <path d={paths.downWicks} fill="none" stroke={DOWN} strokeWidth={1} />}
        {candles && <path d={paths.downBodies} fill={DOWN} />}
      </ZIndexLayer>
      {showSma && (
        <ZIndexLayer zIndex={DefaultZIndexes.line}>
          <path d={paths.sma20} fill="none" stroke={SMA20_COLOR} strokeWidth={1} />
          <path d={paths.sma50} fill="none" stroke={SMA50_COLOR} strokeWidth={1} />
        </ZIndexLayer>
      )}
    </>
  );
}

/** Markers on the lines at the hovered bar, as Recharts puts on its own series. */
function HoverDots({ points, showSma, closeColor }: { points: Point[]; showSma: boolean; closeColor: string | null }) {
  const plot = usePlotArea();
  const priceY = useYAxisScale("price");
  const active = useIsTooltipActive();
  const at = useActiveTooltipCoordinate();
  if (!active || !at || !plot || !priceY || points.length === 0) return null;
  const slot = plot.width / points.length;
  const i = Math.max(0, Math.min(points.length - 1, Math.floor((at.x - plot.x) / slot)));
  const p = points[i];
  if (!p) return null;
  const dots: [value: number | null, color: string | null][] = [
    [p.close, closeColor],
    [showSma ? p.sma20 : null, SMA20_COLOR],
    [showSma ? p.sma50 : null, SMA50_COLOR],
  ];
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.activeDot}>
      {dots.map(([value, color]) => {
        const cy = value == null || color == null ? undefined : priceY(value);
        if (cy == null || color == null) return null;
        return <circle key={color} cx={plot.x + (i + 0.5) * slot} cy={cy} r={4} fill={color} stroke="#fff" strokeWidth={2} />;
      })}
    </ZIndexLayer>
  );
}

/** Room one time label needs: about 6px a character at the axis font size, plus a gap. */
const TICK_CHAR_PX = 6;
const TICK_GAP_PX = 50;

/** The smallest of 1, 2, 3, 5, 10, 20, 30, 50, 100... that is at least `min`. */
function roundStep(min: number): number {
  if (!(min > 1) || !Number.isFinite(min)) return 1;
  const unit = 10 ** Math.floor(Math.log10(min));
  return ([1, 2, 3, 5].find((m) => m * unit >= min) ?? 10) * unit;
}

/**
 * Time-axis labels: every `step`-th bar counted from the start of the loaded series, not from the
 * edge of the view, so a label stays on its bar while the chart is panned. `step` is the smallest
 * round number that leaves the labels room. Recharts' own choice measures every label on every
 * redraw and relabels different bars each time the view moves.
 */
function timeTicks(points: Candle[], offset: number, plotWidth: number): string[] | undefined {
  const n = points.length;
  if (n === 0 || !(plotWidth > 0)) return undefined; // not measured yet: leave the choice to Recharts
  const chars = Math.max(points[0].label.length, points[n - 1].label.length) + 1;
  const fit = Math.max(1, Math.floor(plotWidth / (chars * TICK_CHAR_PX + TICK_GAP_PX)));
  const step = roundStep(n / fit);
  const ticks: string[] = [];
  for (let i = (step - (offset % step)) % step; i < n; i += step) ticks.push(points[i].label);
  return ticks.length ? ticks : undefined; // a very narrow chart can leave none: let Recharts pick
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { payload?: Point }[];
  label?: string;
}) {
  const p = active ? payload?.[0]?.payload : undefined;
  if (!p) return null;
  const dp = p.close < 1 ? 4 : 2;
  return (
    <div className="bg-neutral-900 border border-neutral-700 rounded p-2 text-xs space-y-0.5 tabular-nums">
      <div className="text-neutral-400">{label}</div>
      <div className="text-neutral-200">
        O {p.open.toFixed(dp)} H {p.high.toFixed(dp)} L {p.low.toFixed(dp)} C{" "}
        <span className={p.close >= p.open ? "text-emerald-400" : "text-red-400"}>{p.close.toFixed(dp)}</span>
      </div>
      {p.sma20 != null && <div className="text-amber-400">SMA20 {p.sma20.toFixed(dp)}</div>}
      {p.sma50 != null && <div className="text-violet-400">SMA50 {p.sma50.toFixed(dp)}</div>}
      <div className="text-neutral-500">Vol {formatShareVolume(p.volume)}</div>
    </div>
  );
}

function ToggleButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`text-xs px-2 py-1 rounded border ${
        active
          ? "border-neutral-400 text-neutral-100 bg-neutral-800"
          : "border-neutral-800 text-neutral-400 hover:text-neutral-100"
      }`}
    >
      {children}
    </button>
  );
}

// Props that never change are kept out of render: Recharts re-registers an axis or series whose
// props are new objects, and every such round redraws the whole chart.
const AXIS_TICK = { fontSize: 10, fill: "#a3a3a3" };
const TOOLTIP_CURSOR = { stroke: "#525252" };
const TOOLTIP_CONTENT = <ChartTooltip />;
const priceTick2 = (v: number) => `$${v.toFixed(2)}`;
const priceTick4 = (v: number) => `$${v.toFixed(4)}`;

/**
 * The Recharts chart for the bars in view. Memoised so that it redraws only when what it shows
 * changes, not on every pointer move of a drag: one redraw is far slower than a frame.
 */
const Plot = memo(function Plot({
  points,
  offset,
  domain,
  maxVolume,
  decimals,
  shades,
  candles,
  showSma,
  up,
}: {
  points: Point[];
  offset: number; // index of the first point in the loaded series
  domain: [number, number];
  maxVolume: number;
  decimals: number;
  shades: SessionShade[];
  candles: boolean;
  showSma: boolean;
  up: boolean;
}) {
  const [width, setWidth] = useState(0); // of the chart, reported by the container once it is laid out
  // The same labels as last time keep the same array, so Recharts doesn't re-register the axis.
  const tickList = timeTicks(points, offset, width - PLOT_INSET_RIGHT)?.join("\n");
  const ticks = useMemo(() => tickList?.split("\n"), [tickList]);
  return (
    <ResponsiveContainer width="100%" height={360} onResize={(w) => setWidth(w)}>
      <ComposedChart data={points} margin={CHART_MARGIN}>
        <defs>
          <linearGradient id="tickerFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={up ? UP : DOWN} stopOpacity={0.25} />
            <stop offset="100%" stopColor={up ? UP : DOWN} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="#262626" strokeDasharray="3 3" vertical={false} />
        {/* A band scale gives every bar an equal slot, with labels and the tooltip cursor at its centre. */}
        <XAxis
          dataKey="label"
          scale="band"
          tick={AXIS_TICK}
          minTickGap={TICK_GAP_PX}
          ticks={ticks}
          interval={ticks ? 0 : "preserveEnd"}
        />
        <YAxis
          yAxisId="price"
          orientation="right"
          domain={domain}
          tick={AXIS_TICK}
          width={PRICE_AXIS_WIDTH}
          tickFormatter={decimals === 4 ? priceTick4 : priceTick2}
        />
        <Tooltip content={TOOLTIP_CONTENT} cursor={TOOLTIP_CURSOR} />
        {/* Invisible: Recharts needs one series of its own to give the price axis its data and the
            tooltip the hovered bar's values. */}
        <Line yAxisId="price" dataKey="close" stroke="none" dot={false} activeDot={false} isAnimationActive={false} />
        <Series points={points} maxVolume={maxVolume} shades={shades} candles={candles} showSma={showSma} up={up} />
        <HoverDots points={points} showSma={showSma} closeColor={candles ? null : up ? UP : DOWN} />
      </ComposedChart>
    </ResponsiveContainer>
  );
});

/**
 * The slider under the chart: every loaded bar's close as a faint outline, with the visible window
 * on top. Drag the window to pan, its handles to zoom, or press the track to bring the window there.
 * It lines up with the plot above, so the outline and the chart share a time axis when zoomed out.
 */
function RangeSlider({
  series,
  start,
  end,
  dragging,
  onGrab,
  onJump,
  onKey,
}: {
  series: Candle[]; // empty when there is nothing to show
  start: number;
  end: number;
  dragging: Grip | null;
  onGrab: (grip: Grip, e: React.PointerEvent<HTMLElement>, barsPerPx: number) => void;
  onJump: (e: React.PointerEvent<HTMLElement>, start: number, barsPerPx: number) => void;
  onKey: (grip: Grip, e: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const preview = useMemo(() => previewPaths(series), [series]);
  const total = series.length;
  const frame = "relative h-10 rounded-sm border border-neutral-800 bg-neutral-900/40";
  if (total === 0 || !series[start] || !series[end]) {
    return <div className={frame} style={{ marginRight: PLOT_INSET_RIGHT }} />;
  }

  const count = end - start + 1;
  const outside = total - count; // bars not in view
  const min = Math.min(MIN_BARS, total);
  // Drawn at its true share of the track unless that is too thin to grab; its travel then covers
  // the bars outside the window, like a scrollbar thumb.
  const width = `max(${MIN_THUMB_PX}px, ${(count / total) * 100}%)`;
  const left = `calc((100% - ${width}) * ${outside > 0 ? start / outside : 0})`;

  /** Track size now, and how many bars a pixel of travel is worth when resizing or sliding the window. */
  const measure = () => {
    const rect = trackRef.current?.getBoundingClientRect();
    const track = rect?.width ?? 0;
    const thumb = Math.min(track, Math.max(MIN_THUMB_PX, (track * count) / total));
    return {
      left: rect?.left ?? 0,
      travel: track - thumb,
      thumb,
      resize: track > 0 ? total / track : 0,
      slide: track > thumb ? outside / (track - thumb) : 0,
    };
  };
  const grab = (grip: Grip, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // the track underneath would take it as a press on empty track
    const m = measure();
    onGrab(grip, e, grip === "pan" ? m.slide : m.resize);
  };
  const jump = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const m = measure();
    if (m.slide === 0) return; // everything is in view already
    // Centre the window under the pointer, then keep hold of it.
    onJump(e, Math.round(((e.clientX - m.left - m.thumb / 2) / m.travel) * outside), m.slide);
  };

  const handle =
    "group absolute inset-y-0 z-10 w-4 cursor-ew-resize focus-visible:outline-2 focus-visible:outline-neutral-300";
  const bar = (active: boolean) =>
    `absolute top-1/2 h-4 w-1 -translate-y-1/2 rounded-full group-hover:bg-neutral-100 ${
      active ? "bg-neutral-100" : "bg-neutral-400"
    }`;
  return (
    <div
      ref={trackRef}
      className={`${frame} select-none touch-none ${dragging === "pan" ? "cursor-grabbing" : "cursor-pointer"}`}
      style={{ marginRight: PLOT_INSET_RIGHT }}
      onPointerDown={jump}
    >
      {preview && (
        <svg
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full pointer-events-none"
          aria-hidden="true"
        >
          <path d={preview.area} fill="#262626" />
          <path d={preview.line} fill="none" stroke="#737373" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {/* Dim the bars outside the window. */}
      <div className="absolute inset-y-0 left-0 bg-neutral-950/70 pointer-events-none" style={{ width: left }} />
      <div
        className="absolute inset-y-0 right-0 bg-neutral-950/70 pointer-events-none"
        style={{ left: `calc(${left} + ${width})` }}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="First bar in view"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, end - min + 1)}
        aria-valuenow={start}
        aria-valuetext={series[start].label}
        className={handle}
        style={{ left: `calc(${left} - 10px)` }}
        onPointerDown={(e) => grab("start", e)}
        onKeyDown={(e) => onKey("start", e)}
      >
        <span className={`${bar(dragging === "start")} left-2`} />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Bars in view"
        aria-valuemin={0}
        aria-valuemax={outside}
        aria-valuenow={start}
        aria-valuetext={`${series[start].label} to ${series[end].label}`}
        className={`absolute inset-y-0 border border-neutral-500 bg-neutral-100/5 focus-visible:outline-2 focus-visible:outline-neutral-300 ${
          dragging === "pan" ? "cursor-grabbing" : "cursor-grab"
        }`}
        style={{ left, width }}
        onPointerDown={(e) => grab("pan", e)}
        onKeyDown={(e) => onKey("pan", e)}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Last bar in view"
        aria-valuemin={Math.min(total - 1, start + min - 1)}
        aria-valuemax={total - 1}
        aria-valuenow={end}
        aria-valuetext={series[end].label}
        className={handle}
        style={{ left: `calc(${left} + ${width} - 6px)` }}
        onPointerDown={(e) => grab("end", e)}
        onKeyDown={(e) => onKey("end", e)}
      >
        <span className={`${bar(dragging === "end")} left-1`} />
      </div>
    </div>
  );
}

export function TickerChart({ symbol, bars }: { symbol: string; bars: PriceBar[] }) {
  const [interval, setInterval_] = useState<Interval>("D");
  const [range, setRange] = useState<Range>("6M");
  const [style, setStyle] = useState<"candles" | "line">("candles");
  const [intraday, setIntraday] = useState<Candle[] | null>(null);
  const [intradayError, setIntradayError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null); // null: the default window for the loaded bars
  const [drag, setDrag] = useState<Drag | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const wheelCarry = useRef({ zoom: 0, pan: 0 }); // wheel travel not yet worth a whole bar

  const isIntraday = interval in INTRADAY_TF;

  const chooseInterval = (next: Interval) => {
    setInterval_(next);
    setRange(DEFAULT_RANGE[next]);
    setZoom(null);
    // Blank the chart only when other bars are on their way. Re-clicking the interval already
    // shown starts no new request, so clearing its bars left the chart empty until the next poll.
    if (next in INTRADAY_TF && (next !== interval || DEFAULT_RANGE[next] !== range)) setIntraday(null);
  };

  const chooseRange = (next: Range) => {
    setRange(next);
    // Daily/weekly bars change with this click. Intraday bars for a new range arrive a moment
    // later and reset the window then, so the chart doesn't jump twice.
    if (!isIntraday || next === range) setZoom(null);
  };

  useEffect(() => {
    if (!isIntraday) return;
    let cancelled = false;
    let fresh = true; // the first bars to arrive are a different series from whatever is on screen
    const sessions = SESSIONS[range] ?? 1;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const qs = new URLSearchParams({ symbol, tf: INTRADAY_TF[interval]!, sessions: String(sessions) });
        const res = await fetch(`/api/intraday?${qs.toString()}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Intraday data unavailable.");
        if (cancelled) return;
        setIntradayError(null);
        setIntraday((json.bars as IntradayBar[]).map((b) => toIntradayCandle(b, sessions > 1)));
        if (fresh) {
          // New symbol, interval or range: start from its default window. Later refreshes of the
          // same series leave the user's zoom alone.
          fresh = false;
          setZoom(null);
          setDrag(null);
        }
      } catch (err) {
        if (!cancelled) setIntradayError(err instanceof Error ? err.message : "Intraday data unavailable.");
      }
    };
    load();
    const id = setInterval(load, interval === "1m" ? 30_000 : 60_000); // keep intraday live
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isIntraday, interval, range, symbol]);

  const data: Point[] = useMemo(() => {
    let candles: Candle[];
    if (isIntraday) {
      candles = intraday ?? [];
    } else {
      const daily: Candle[] = bars.map((b) => ({ ...b, label: b.date, t: Date.parse(b.date) }));
      const series = interval === "W" ? toWeekly(bars) : daily;
      let start = 0;
      if (range === "YTD") {
        const year = series[series.length - 1]?.label.slice(0, 4) ?? "";
        start = Math.max(0, series.findIndex((c) => c.label.startsWith(year)));
      } else if (DAILY_BARS[range]) {
        const n = interval === "W" ? Math.ceil(DAILY_BARS[range]! / 5) : DAILY_BARS[range]!;
        start = Math.max(0, series.length - n);
      }
      // SMAs computed over the full series so the first visible points already have values.
      const s20 = sma(series.map((c) => c.close), 20);
      const s50 = sma(series.map((c) => c.close), 50);
      return series.slice(start).map((c, i) => ({ ...c, sma20: s20[start + i], sma50: s50[start + i] }));
    }
    const s20 = sma(candles.map((c) => c.close), 20);
    const s50 = sma(candles.map((c) => c.close), 50);
    return candles.map((c, i) => ({ ...c, sma20: s20[i], sma50: s50[i] }));
  }, [isIntraday, intraday, bars, interval, range]);

  // The window in view: the user's zoom if there is one, otherwise the default for these bars.
  const total = data.length;
  const home = useMemo(() => homeWindow(data, isIntraday), [data, isIntraday]);
  const win = useMemo(() => windowFor(data, zoom, home), [data, zoom, home]);
  const count = win.end - win.start + 1;
  const showsAll = count === total;
  const zoomed = win.start !== home.start || win.end !== home.end;
  const visible = useMemo(
    () => (win.start === 0 && win.end === data.length - 1 ? data : data.slice(win.start, win.end + 1)),
    [data, win]
  );

  const first = visible[0];
  const last = visible[visible.length - 1];
  const changePct = first && last && first.open > 0 ? last.close / first.open - 1 : null;
  const up = (changePct ?? 0) >= 0;

  const showSma = total >= 20 && visible.length <= 1200;
  const candles = style === "candles" && visible.length <= 1500; // too many candles turn into noise

  // Both axes are scaled to the bars in view, so zooming in also zooms the price and volume scales.
  const { low, high, decimals, maxVol } = useMemo(() => {
    let min = visible.length ? Infinity : 0;
    let max = visible.length ? -Infinity : 1;
    let maxVol = 1;
    for (const d of visible) {
      if (d.low < min) min = d.low;
      if (d.high > max) max = d.high;
      if (d.volume > maxVol) maxVol = d.volume;
    }
    const pad = (max - min) * 0.06 || max * 0.05 || 1;
    const decimals = max < 1 ? 4 : 2;
    let low = Number(Math.max(0, min - pad).toFixed(decimals));
    let high = Number((max + pad).toFixed(decimals));
    if (showSma) {
      // An average that has drifted outside the bars' own range still has to fit on the axis.
      for (const d of visible) {
        for (const avg of [d.sma20, d.sma50]) {
          if (avg == null) continue;
          if (avg < low) low = avg;
          if (avg > high) high = avg;
        }
      }
    }
    return { low, high, decimals, maxVol };
  }, [visible, showSma]);
  const domain = useMemo((): [number, number] => [low, high], [low, high]);

  // Pre-market / after-hours runs, clipped to the window and placed by position within it.
  const sessionSpans = useMemo(() => (isIntraday ? extendedHoursSpans(data) : []), [isIntraday, data]);
  const shades = useMemo(
    (): SessionShade[] =>
      sessionSpans
        .filter((sp) => sp.to >= win.start && sp.from <= win.end)
        .map((sp) => ({
          session: sp.session,
          id: sp.from,
          first: Math.max(sp.from, win.start) - win.start,
          last: Math.min(sp.to, win.end) - win.start,
        })),
    [sessionSpans, win]
  );

  const message =
    isIntraday && intradayError
      ? intradayError
      : isIntraday && intraday === null
        ? "Loading intraday…"
        : total === 0
          ? "No price data for this range."
          : null;

  const showWindow = (next: BarWindow) => {
    if (total === 0) return;
    const start = Math.max(0, Math.min(next.start, total - 1));
    const end = Math.max(start, Math.min(next.end, total - 1));
    const target: Zoom = {
      from: data[start].t,
      to: data[end].t,
      bars: end - start + 1,
      live: end === total - 1,
      fromFirst: start === 0,
    };
    // Checked against the latest state rather than this render's window: a fast drag can deliver
    // several pointer events before React renders again.
    setZoom((prev) => {
      const now = windowFor(data, prev, home);
      return now.start === start && now.end === end ? prev : target;
    });
  };

  const grabSlider = (grip: Grip, e: React.PointerEvent<HTMLElement>, barsPerPx: number, from: BarWindow = win) => {
    e.currentTarget.setPointerCapture(e.pointerId); // keeps the drag cursor when the pointer leaves the slider
    setDrag({ grip, surface: "slider", pointerId: e.pointerId, x: e.clientX, from, total, barsPerPx });
  };

  const jumpSlider = (e: React.PointerEvent<HTMLElement>, start: number, barsPerPx: number) => {
    const next = moveWindow("pan", { start, end: start + count - 1 }, 0, total);
    showWindow(next);
    grabSlider("pan", e, barsPerPx, next);
  };

  const nudgeSlider = (grip: Grip, e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? 10 : 1;
    const page = Math.max(1, Math.round(count / 2));
    const delta =
      e.key === "ArrowLeft" || e.key === "ArrowDown"
        ? -step
        : e.key === "ArrowRight" || e.key === "ArrowUp"
          ? step
          : e.key === "PageDown"
            ? -page
            : e.key === "PageUp"
              ? page
              : e.key === "Home"
                ? -total
                : e.key === "End"
                  ? total
                  : 0;
    if (delta === 0) return;
    e.preventDefault();
    showWindow(moveWindow(grip, win, delta, total));
  };

  /** Mouse drag on the chart pans it; the bars follow the pointer. */
  const grabChart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || message !== null || showsAll) return;
    const plotWidth = e.currentTarget.getBoundingClientRect().width - PLOT_INSET_RIGHT;
    if (plotWidth <= 0) return;
    setDrag({
      grip: "pan",
      surface: "chart",
      pointerId: e.pointerId,
      x: e.clientX,
      from: win,
      total,
      barsPerPx: -count / plotWidth,
    });
  };

  const onDragMove = useEffectEvent((e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (e.buttons === 0) {
      setDrag(null); // the release happened somewhere we couldn't see it
      return;
    }
    // A window on the latest bar keeps its place relative to it if bars arrived mid-drag.
    const shift = drag.from.end === drag.total - 1 ? total - drag.total : 0;
    const from = { start: drag.from.start + shift, end: drag.from.end + shift };
    showWindow(moveWindow(drag.grip, from, Math.round((e.clientX - drag.x) * drag.barsPerPx), total));
  });
  const onDragEnd = useEffectEvent((e: PointerEvent) => {
    if (drag && e.pointerId === drag.pointerId) setDrag(null);
  });
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => onDragMove(e);
    const end = (e: PointerEvent) => onDragEnd(e);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  const onChartWheel = useEffectEvent((e: WheelEvent, el: HTMLElement) => {
    if (message !== null) return; // nothing to zoom: let the page scroll
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const plotWidth = Math.max(1, rect.width - PLOT_INSET_RIGHT);
    const px = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? rect.height : 1; // wheel lines or pages, in pixels
    const carry = wheelCarry.current;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      // Sideways scroll (trackpad swipe, shift+wheel) pans.
      carry.pan += ((e.deltaX * px) / plotWidth) * count;
      const moved = Math.trunc(carry.pan);
      if (moved === 0) return;
      const next = moveWindow("pan", win, moved, total);
      carry.pan = next.start === win.start ? 0 : carry.pan - moved;
      showWindow(next);
      return;
    }
    // Zoom about the bar under the pointer. Trackpads send many small deltas, so they add up
    // until they are worth a bar; a pinch arrives as ctrl+wheel with smaller ones still.
    carry.zoom += e.deltaY * px * (e.ctrlKey ? 4 : 1);
    const wanted = Math.round(count * Math.exp(carry.zoom * 0.0015));
    const next = Math.max(Math.min(MIN_BARS, total), Math.min(total, wanted));
    if (next === count) {
      if (wanted !== count) carry.zoom = 0; // at a zoom limit: don't bank travel against it
      return;
    }
    carry.zoom = 0;
    const at = Math.max(0, Math.min(1, (e.clientX - rect.left) / plotWidth));
    const start = Math.max(0, Math.min(total - next, Math.round(win.start + at * (count - next))));
    showWindow({ start, end: start + next - 1 });
  });
  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;
    let pageScrollAt = -Infinity;
    const onPageWheel = (e: WheelEvent) => {
      if (!(e.target instanceof Node && el.contains(e.target))) pageScrollAt = e.timeStamp;
    };
    const onWheel = (e: WheelEvent) => {
      // A page scroll already under way keeps scrolling as the chart passes under the pointer;
      // the wheel starts zooming once that scroll has paused.
      if (e.timeStamp - pageScrollAt < 400) {
        pageScrollAt = e.timeStamp;
        return;
      }
      onChartWheel(e, el);
    };
    window.addEventListener("wheel", onPageWheel, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false }); // not passive: zooming must stop the page scroll
    return () => {
      window.removeEventListener("wheel", onPageWheel);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1">
        {INTERVALS.map((i) => (
          <ToggleButton key={i} active={i === interval} onClick={() => chooseInterval(i)}>
            {i}
          </ToggleButton>
        ))}
        <span className="mx-2 h-4 w-px bg-neutral-800" />
        {RANGES_FOR[interval].map((r) => (
          <ToggleButton key={r} active={r === range} onClick={() => chooseRange(r)}>
            {r}
          </ToggleButton>
        ))}
        <span className="mx-2 h-4 w-px bg-neutral-800" />
        <ToggleButton active={style === "candles"} onClick={() => setStyle("candles")}>
          Candles
        </ToggleButton>
        <ToggleButton active={style === "line"} onClick={() => setStyle("line")}>
          Line
        </ToggleButton>
        {changePct != null && (
          <span className={`ml-3 text-xs tabular-nums ${up ? "text-emerald-400" : "text-red-400"}`}>
            {up ? "+" : ""}
            {(changePct * 100).toFixed(2)}% ({showsAll ? range : "in view"})
          </span>
        )}
        <span className="ml-auto text-xs text-neutral-500">
          {isIntraday && (
            <>
              <span className="inline-block w-2.5 h-2.5 rounded-sm align-middle mr-1 bg-amber-500/40" />
              pre-market 4:00–9:30 ·{" "}
              <span className="inline-block w-2.5 h-2.5 rounded-sm align-middle mr-1 bg-blue-500/40" />
              after-hours 16:00–20:00 · live IEX feed · times ET ·{" "}
            </>
          )}
          {showSma && (
            <>
              <span className="text-amber-400">SMA20</span> · <span className="text-violet-400">SMA50</span>
            </>
          )}
        </span>
      </div>

      {/* Recharts makes the plot focusable for keyboard users, and Chrome rings a focused <svg> even
          after a mouse press. Dragging would flash that ring, so it is kept for keyboard focus only. */}
      <div
        ref={chartRef}
        className={`h-[360px] [&_.recharts-surface:not(:focus-visible)]:outline-none ${
          message === null ? "select-none" : ""
        } ${drag?.surface === "chart" ? "cursor-grabbing" : ""}`}
        onPointerDown={grabChart}
      >
        {message !== null ? (
          <p className="text-sm text-neutral-500 h-[360px] flex items-center justify-center">{message}</p>
        ) : (
          <Plot
            points={visible}
            offset={win.start}
            domain={domain}
            maxVolume={maxVol}
            decimals={decimals}
            shades={shades}
            candles={candles}
            showSma={showSma}
            up={up}
          />
        )}
      </div>

      <RangeSlider
        series={message === null ? data : []}
        start={win.start}
        end={win.end}
        dragging={drag?.surface === "slider" ? drag.grip : null}
        onGrab={grabSlider}
        onJump={jumpSlider}
        onKey={nudgeSlider}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-h-7 text-xs text-neutral-500">
        <span className="tabular-nums">
          {message === null && first && last && (
            <>
              {first.label} – {last.label} ·{" "}
              {showsAll
                ? `${total.toLocaleString("en-US")} bar${total === 1 ? "" : "s"}`
                : `${count.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} bars`}
            </>
          )}
        </span>
        <span className="flex items-center gap-3">
          <span className="text-neutral-600">scroll to zoom · drag to pan</span>
          {message === null && zoomed && (
            <ToggleButton active={false} onClick={() => setZoom(null)}>
              Reset zoom
            </ToggleButton>
          )}
        </span>
      </div>
    </div>
  );
}
