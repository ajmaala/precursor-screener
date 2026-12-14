import { promises as fs } from "fs";
import path from "path";

/**
 * Small, cached read of the health catalyst study (data/catalyst-study.json, built by
 * scripts/catalyst-study.mjs) for the one finding the ticker page quotes: how booms with no
 * explaining headline did afterwards, against booms that had news.
 */

export interface FollowThroughGroup {
  n: number;
  medianNext1Close: number; // next-day close vs the boom day's close (fraction)
  pctNext1Green: number;
  medianClose3: number; // close three sessions later vs the boom day's close
  pctClose3DownBig: number; // share down 20%+ three sessions later
}

export interface NoNewsEvidence {
  window: string; // "2026-04-30 to 2026-11-24"
  tickers: number;
  booms: number;
  news: FollowThroughGroup;
  noNews: FollowThroughGroup;
}

const FILE = path.join(process.cwd(), "data", "catalyst-study.json");
const TTL_MS = 10 * 60_000;
let memo: { at: number; value: NoNewsEvidence | null } | null = null;

function isGroup(g: unknown): g is FollowThroughGroup & { key: string } {
  if (!g || typeof g !== "object") return false;
  const r = g as Record<string, unknown>;
  return ["n", "medianNext1Close", "pctNext1Green", "medianClose3", "pctClose3DownBig"].every(
    (k) => typeof r[k] === "number"
  );
}

export async function getNoNewsEvidence(): Promise<NoNewsEvidence | null> {
  if (memo && Date.now() - memo.at < TTL_MS) return memo.value;
  let value: NoNewsEvidence | null = null;
  try {
    const study = JSON.parse(await fs.readFile(FILE, "utf-8")) as {
      params?: { studyStart?: string; studyEnd?: string };
      sample?: { tickers?: number; booms?: number };
      followThrough?: { groups?: { key?: string }[] };
    };
    const groups = study.followThrough?.groups ?? [];
    const news = groups.find((g) => g.key === "news");
    const noNews = groups.find((g) => g.key === "nonews");
    if (isGroup(news) && isGroup(noNews)) {
      value = {
        window: `${study.params?.studyStart ?? "?"} to ${study.params?.studyEnd ?? "?"}`,
        tickers: study.sample?.tickers ?? 0,
        booms: study.sample?.booms ?? news.n + noNews.n,
        news,
        noNews,
      };
    }
  } catch {
    value = null; // study not built yet
  }
  memo = { at: Date.now(), value };
  return value;
}
