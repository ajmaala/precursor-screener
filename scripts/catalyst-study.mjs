// Runs the health-stock catalyst study outside Next (uses the project's TS via jiti).
//   node scripts/catalyst-study.mjs              fetch missing news/bars, then build
//   node scripts/catalyst-study.mjs --offline    rebuild from data/cache only
//   node scripts/catalyst-study.mjs --max 150    cap the ticker sample
// Writes data/catalyst-study.json and data/proposed-signal-weights.json.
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
  console.warn("[catalyst] no .env.local found");
}

const args = process.argv.slice(2);
const offline = args.includes("--offline");
const maxIdx = args.indexOf("--max");
const maxTickers = maxIdx >= 0 ? Number(args[maxIdx + 1]) : undefined;

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const { runCatalystStudy } = await jiti.import(path.join(root, "src", "lib", "study", "catalyst-builder.ts"));

const t0 = Date.now();
const study = await runCatalystStudy({ offline, maxTickers });
const s = study.sample;
console.log(
  `[catalyst] ${s.tickers} tickers, ${s.newsDays} news days, ${s.booms} booms (${s.boomsNoNewsAtAll} no news), ${s.controls} controls, window ${study.params.studyStart}..${study.params.studyEnd}, ${((Date.now() - t0) / 1000).toFixed(0)}s`
);
