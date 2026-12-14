// Quick health check of the shared market dataset: coverage, drop counts and a few headline
// numbers. Safe to run while the pull is still going.
//   node scripts/market-minutes-check.mjs
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const mm = await jiti.import(path.join(root, "src", "lib", "study", "market-minutes.ts"));

const t0 = Date.now();
const { rows, datesCovered, datesMissing, dropped } = await mm.loadCandidateDays();
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
console.log(
  `days covered ${datesCovered.length} (${datesCovered[0]}..${datesCovered.at(-1)}), not pulled yet ${datesMissing}; ` +
    `rows ${rows.length}; dropped ${JSON.stringify(dropped)}; loaded in ${((Date.now() - t0) / 1000).toFixed(1)}s`
);
const gap = rows.filter((r) => r.candidate.reasons.includes("gap10"));
const share = (xs, f) => (xs.length ? pct(xs.filter(f).length / xs.length) : "n/a");
console.log(`gap10 rows ${gap.length}: median open-to-high ${pct(median(gap.map((r) => r.session.hodFromOpenPct)))}, ` +
  `median open-to-close ${pct(median(gap.map((r) => r.session.closeFromOpenPct)))}, ` +
  `high >= +20% ${share(gap, (r) => r.session.hodFromOpenPct >= 0.2)}, >= +50% ${share(gap, (r) => r.session.hodFromOpenPct >= 0.5)}, ` +
  `closed above open ${share(gap, (r) => r.session.closeFromOpenPct > 0)}, median minutes to high ${median(gap.map((r) => r.session.minutesToHod))}`);
const ex = rows.at(-1);
if (ex) {
  console.log("example", ex.candidate.date, ex.candidate.symbol, JSON.stringify(ex.session));
  console.log("path", mm.pathFromOpen(ex.bars, 30).map((p) => `${mm.minuteLabel(p.minute)} ${pct(p.pct)}`).join(" | "));
}
