// Builds the pre-market doubles study from the shared market dataset (uses the project's TS via jiti).
//   node scripts/premarket-doubles.mjs             look up any missing news, then build
//   node scripts/premarket-doubles.mjs --offline   rebuild from data/cache only (no requests)
// Writes data/premarket-doubles.json, which /premarket-study reads. News lookups are cached in
// data/cache/pmdouble-news-v1.json, so a rerun makes no requests.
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
  console.warn("[doubles] no .env.local found");
}

const offline = process.argv.includes("--offline");

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const { runDoublesStudy } = await jiti.import(path.join(root, "src", "lib", "study", "premarket-doubles.ts"));

const t0 = Date.now();
const study = await runDoublesStudy({ offline, log: (m) => console.log(`[doubles] ${m}`) });

const pct = (v) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(1)}%`);
const r = study.dateRange;
console.log(
  `[doubles] ${r.sessions} sessions (${r.first} to ${r.last}), ${r.sessionsMissing} not pulled yet; ` +
    `${study.market.counts.rows} stock-days, forward sample ${study.market.counts.forward}; ` +
    `${study.newsRequests} news requests; ${((Date.now() - t0) / 1000).toFixed(0)}s`
);
for (const scope of [study.market, study.health]) {
  console.log(`\n== ${scope.label} ==`);
  for (const g of scope.lookingBack) {
    console.log(
      `back  ${g.label}: n=${g.n}, PM high median ${pct(g.pmHigh.p50)}, >= +50% ${pct(g.sharePmHigh50)}, ` +
        `>= +100% ${pct(g.sharePmHigh100)}, under +10% ${pct(g.sharePmUnder10)}`
    );
  }
  for (const b of scope.forwardByPmHigh) {
    console.log(
      `fwd   PM high ${b.label}: n=${b.n}, high >= +20% ${pct(b.shareHod20)}, >= +50% ${pct(b.shareHod50)}, ` +
        `closed above open ${pct(b.shareClosedAboveOpen)}, median open-to-close ${pct(b.medianOpenToClose)}`
    );
  }
  console.log(`verdict back:    ${scope.verdict.back.answer}`);
  console.log(`verdict forward: ${scope.verdict.forward.answer}`);
}
console.log("\n[doubles] wrote data/premarket-doubles.json");
