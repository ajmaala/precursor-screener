/** Formatting shared by the "Today's candidates" components (server and client). */

/** 0.246 -> "25%". */
export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${(v * 100).toFixed(digits)}%`;
}

/** 0.087 -> "+8.7%", -0.106 -> "−10.6%". */
export function signedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const body = `${Math.abs(v * 100).toFixed(digits)}%`;
  return v > 0 ? `+${body}` : v < 0 ? `−${body}` : body;
}

/** 1234567 -> "1.23M", 85000 -> "85K". */
export function compact(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(abs >= 1e8 ? 0 : abs >= 1e7 ? 1 : 2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}K`;
  return String(Math.round(v));
}

export function price(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `$${v.toFixed(v < 1 ? 4 : 2)}`;
}

/** Minutes after the 9:30 open -> "09:51". */
export function clockAfterOpen(minutesAfterOpen: number): string {
  const m = 570 + Math.round(minutesAfterOpen);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Minutes after the 9:30 open -> "9:51am", the style the ticker page's panel uses. */
export function clock12AfterOpen(minutesAfterOpen: number): string {
  const m = 570 + Math.round(minutesAfterOpen);
  const h = Math.floor(m / 60);
  return `${h > 12 ? h - 12 : h}:${String(m % 60).padStart(2, "0")}${h >= 12 ? "pm" : "am"}`;
}

/** Minutes since midnight -> "08:05". */
export function clockLabel(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "2026-11-25" -> "Wed Nov 25". */
export function dayLabel(date: string | null | undefined): string {
  if (!date) return "–";
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** ISO instant -> "Nov 25, 07:09" in Eastern time. */
export function easternDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function count(v: number): string {
  return v.toLocaleString("en-US");
}
