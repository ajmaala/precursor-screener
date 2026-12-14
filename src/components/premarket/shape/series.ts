import type { GroupId } from "@/lib/study/shape-of-day";

/**
 * Shared by the shape-of-day charts and tables (server and client): group colours, names and
 * small formatters. No I/O here.
 *
 * The three winner definitions take the first three categorical slots, checked against the
 * app's #0a0a0a surface for colour-blind separation and contrast. "All gappers" is the
 * comparison group, so it is drawn in neutral grey rather than a fourth hue.
 */
export const SERIES: Record<GroupId, { color: string; name: string; short: string }> = {
  hod50: { color: "#338ced", name: "Ran +50% from the open", short: "Ran +50%" },
  hod30: { color: "#e76624", name: "Ran +30% from the open", short: "Ran +30%" },
  gapTop10: { color: "#00a888", name: "Best 10% of gappers", short: "Best 10%" },
  gapAll: { color: "#9c9c9c", name: "All 10%+ gappers", short: "All gappers" },
};

export const GROUP_ORDER: GroupId[] = ["hod50", "hod30", "gapTop10", "gapAll"];
export const WINNER_ORDER: GroupId[] = ["hod50", "hod30", "gapTop10"];

export const INK = "#e5e5e5";
export const INK_SECONDARY = "#a3a3a3";
export const INK_MUTED = "#737373";
export const GRID = "#262626";
export const AXIS = "#404040";
export const REFERENCE = "#525252";

/** Minutes since midnight ET -> "09:50". */
export function minuteLabel(m: number): string {
  const r = Math.round(m);
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
}

/** 0.087 -> "+8.7%", -0.106 -> "−10.6%". */
export function signedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const body = `${Math.abs(v * 100).toFixed(digits)}%`;
  return v > 0 ? `+${body}` : v < 0 ? `−${body}` : body;
}

/** 0.246 -> "25%". */
export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${(v * 100).toFixed(digits)}%`;
}

export function count(v: number): string {
  return v.toLocaleString("en-US");
}
