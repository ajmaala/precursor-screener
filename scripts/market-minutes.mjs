// Builds the shared market dataset used by the intraday studies (see
// src/lib/study/market-minutes.ts): gap/run candidates for the whole US market from daily
// bars, then 1-minute bars for each day's candidates. Resumable; newest days first.
//   node scripts/market-minutes.mjs                    250 trading days
//   node scripts/market-minutes.mjs --days 120         shorter lookback
//   node scripts/market-minutes.mjs --candidates-only  daily scan only, no minute bars
//   node scripts/market-minutes.mjs --refresh          rebuild the candidate list
//   node scripts/market-minutes.mjs --rpm 150          Alpaca requests per minute (default 100)
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

// Minimal .env.local loader (no dotenv dependency).
try {
  for (const line of readFileSync(path.join(root, ".env.local"), "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  console.warn("[market-minutes] no .env.local found");
}

const args = process.argv.slice(2);
const numArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const mm = await jiti.import(path.join(root, "src", "lib", "study", "market-minutes.ts"));

mm.setRequestsPerMinute(numArg("--rpm", 100));
const t0 = Date.now();
const log = (message) => console.log(`[market-minutes +${((Date.now() - t0) / 1000).toFixed(0)}s] ${message}`);

await mm.buildAll({
  lookbackDays: numArg("--days", 250),
  refreshCandidates: args.includes("--refresh"),
  candidatesOnly: args.includes("--candidates-only"),
  log,
});

const file = await mm.loadCandidates();
const dates = await mm.minuteDatesAvailable();
const gap = file.candidates.filter((c) => c.reasons.includes("gap10")).length;
const run = file.candidates.filter((c) => c.reasons.includes("run30")).length;
log(
  `done: ${file.candidates.length} candidate-days over ${file.tradingDates.length} sessions ` +
    `(${file.tradingDates[0]}..${file.tradingDates.at(-1)}); gap10 ${gap}, run30 ${run}; ` +
    `minute files ${dates.length}; ${mm.requestCount()} requests`
);
