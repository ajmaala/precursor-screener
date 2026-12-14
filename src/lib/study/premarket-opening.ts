/**
 * Opening-action features (first 5/15/30/45 minutes of the regular session) and exit simulation
 * from an entry price. Pure: used by the historical builder (SIP 1-min bars) and by the live
 * candidates table (IEX 1-min bars).
 */
import { EXIT_RULES, type ExitRuleId } from "./premarket-types";

/** A 1-min bar with `m` = minutes after midnight New York time of the bar start. */
export interface MinuteBar {
  m: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const OPEN_MINUTES = 570; // 09:30
export const OPENING_MARKS = [5, 15, 30, 45] as const; // 09:35, 09:45, 10:00, 10:15
export type OpeningMark = (typeof OPENING_MARKS)[number];
export const markLabel = (mark: number) => {
  const t = OPEN_MINUTES + mark;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

export interface OpeningRead {
  mark: OpeningMark; // minutes after 09:30
  retPct: number; // last close before the mark vs the open
  orHighPct: number; // opening-range high vs open
  orLowPct: number; // opening-range low vs open
  volRatioPm: number | null; // window volume / total pre-market volume
  volRateVsPm: number | null; // per-minute window volume / per-minute pre-market volume
  volRatioAvg: number | null; // window volume / 20-day average daily volume
  brokePmHigh: boolean;
  brokePmHighMin: number | null; // minute (from 09:30) of the first bar above the PM high
  lastNewHighMin: number; // minute of the bar that set the window high
  maxPullbackPct: number; // largest drop from a running high within the window (negative)
  aboveVwap: boolean; // close at the mark vs session VWAP from 09:30
  orCloseLocation: number; // (close - OR low) / (OR high - OR low), 0.5 if flat
  entry: number; // price at the mark (last close before it) = the entry price
  // Rest of session after the mark, from `entry` (null for live, unfinished sessions):
  restHighPct: number | null;
  restLowPct: number | null;
  restClosePct: number | null;
  exits: Record<ExitRuleId, number | null> | null;
}

/**
 * Long entry at `entry` on the bar starting at index `from`. Time exits use the last close
 * before the mark (null if the mark isn't after the entry). Brackets scan 1-min bars: a bar
 * touching both stop and target counts as stopped, a bar opening through the stop fills at its
 * open, the target fills at the target price; unfilled brackets exit at the close.
 */
export function simulateExits(rth: MinuteBar[], from: number, entry: number, entryMinute: number) {
  const out = {} as Record<ExitRuleId, number | null>;
  const close = rth[rth.length - 1].c;
  for (const rule of EXIT_RULES) {
    if (rule.atMinutes !== undefined) {
      if (rule.atMinutes <= entryMinute) {
        out[rule.id] = null;
        continue;
      }
      let px = entry;
      for (let i = from; i < rth.length && rth[i].m < rule.atMinutes; i++) px = rth[i].c;
      out[rule.id] = px / entry - 1;
      continue;
    }
    if (rule.tp === undefined || rule.sl === undefined) {
      out[rule.id] = close / entry - 1;
      continue;
    }
    const stop = entry * (1 - rule.sl);
    const target = entry * (1 + rule.tp);
    let exit = close;
    for (let i = from; i < rth.length; i++) {
      const b = rth[i];
      if (b.l <= stop) {
        exit = Math.min(stop, b.o);
        break;
      }
      if (b.h >= target) {
        exit = target;
        break;
      }
    }
    out[rule.id] = exit / entry - 1;
  }
  return out;
}

/**
 * Opening read at `mark` minutes after the open. `complete` = the session is finished, so the
 * rest-of-day outcome and exit returns are filled in. Null if no bars before the mark.
 */
export function computeOpening(
  rth: MinuteBar[],
  mark: OpeningMark,
  pmHigh: number,
  pmVolume: number,
  pmMinutes: number,
  avgDailyVolume: number | null,
  complete: boolean
): OpeningRead | null {
  const cutoff = OPEN_MINUTES + mark;
  const win = rth.filter((b) => b.m < cutoff);
  if (win.length === 0 || rth.length === 0) return null;
  const open = rth[0].o;

  let hi = -Infinity;
  let lo = Infinity;
  let hiMin = 0;
  let pull = 0;
  let vol = 0;
  let pv = 0;
  let brokeMin: number | null = null;
  for (const b of win) {
    if (b.h > hi) {
      hi = b.h;
      hiMin = b.m - OPEN_MINUTES;
    }
    lo = Math.min(lo, b.l);
    pull = Math.min(pull, b.l / hi - 1);
    vol += b.v;
    pv += ((b.h + b.l + b.c) / 3) * b.v;
    if (brokeMin === null && b.h > pmHigh) brokeMin = b.m - OPEN_MINUTES;
  }
  const entry = win[win.length - 1].c;
  const vwap = vol > 0 ? pv / vol : entry;

  let restHighPct: number | null = null;
  let restLowPct: number | null = null;
  let restClosePct: number | null = null;
  let exits: Record<ExitRuleId, number | null> | null = null;
  if (complete) {
    const from = win.length; // first bar at or after the mark
    const rest = rth.slice(from);
    if (rest.length > 0) {
      restHighPct = Math.max(...rest.map((b) => b.h)) / entry - 1;
      restLowPct = Math.min(...rest.map((b) => b.l)) / entry - 1;
      restClosePct = rest[rest.length - 1].c / entry - 1;
      exits = simulateExits(rth, from, entry, cutoff);
    }
  }

  return {
    mark,
    retPct: entry / open - 1,
    orHighPct: hi / open - 1,
    orLowPct: lo / open - 1,
    volRatioPm: pmVolume > 0 ? vol / pmVolume : null,
    volRateVsPm: pmVolume > 0 && pmMinutes > 0 ? vol / mark / (pmVolume / pmMinutes) : null,
    volRatioAvg: avgDailyVolume ? vol / avgDailyVolume : null,
    brokePmHigh: brokeMin !== null,
    brokePmHighMin: brokeMin,
    lastNewHighMin: hiMin,
    maxPullbackPct: pull,
    aboveVwap: entry > vwap,
    orCloseLocation: hi > lo ? (entry - lo) / (hi - lo) : 0.5,
    entry,
    restHighPct,
    restLowPct,
    restClosePct,
    exits,
  };
}
