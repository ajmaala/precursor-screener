/**
 * Which part of the US trading day it is, in Eastern time. Weekends count as closed; market
 * holidays are not known here, so callers should fall back gracefully when a "pre-market" scan
 * comes back empty.
 */
export type MarketPhase = "premarket" | "open" | "afterhours" | "closed";

export interface MarketClock {
  phase: MarketPhase;
  /** Minutes since midnight Eastern (570 = 09:30, 960 = 16:00). */
  minutes: number;
  /** Eastern calendar date, YYYY-MM-DD. */
  date: string;
}

export function marketClock(now: Date = new Date()): MarketClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const minutes = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  const weekday = !["Sat", "Sun"].includes(get("weekday"));
  let phase: MarketPhase = "closed";
  if (weekday) {
    if (minutes >= 240 && minutes < 570) phase = "premarket";
    else if (minutes >= 570 && minutes < 960) phase = "open";
    else if (minutes >= 960 && minutes < 1200) phase = "afterhours";
  }
  return { phase, minutes, date: now.toLocaleDateString("en-CA", { timeZone: "America/New_York" }) };
}
