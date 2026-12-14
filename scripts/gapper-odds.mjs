// Builds the two files behind the "Today's candidates" table (see src/lib/study/gapper-odds.ts):
//   data/gapper-history.json        one small record per gapper-day: what was knowable before
//                                   the open, and what the regular session then did
//   data/gapper-odds-backtest.json  the model chosen on the training period and its score on
//                                   the later sessions it never saw
// It reads the shared minute-bar dataset once (about 100 MB); pages only ever read the two
// small files.
//   node scripts/gapper-odds.mjs                     build both files
//   node scripts/gapper-odds.mjs --reuse             keep the history file, redo the backtest
//   node scripts/gapper-odds.mjs --select-only       history + model selection on the training
//                                                    period; the test period is not touched
//   node scripts/gapper-odds.mjs --test-sessions 75  how many of the latest sessions to hold out
//   node scripts/gapper-odds.mjs --partial           allow a dataset that is still being pulled
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const args = process.argv.slice(2);
const numArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const testSessions = numArg("--test-sessions", 75);

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const mm = await jiti.import(path.join(root, "src", "lib", "study", "market-minutes.ts"));
const odds = await jiti.import(path.join(root, "src", "lib", "study", "gapper-odds.ts"));

const HISTORY_PATH = path.join(root, "data", "gapper-history.json");
const BACKTEST_PATH = path.join(root, "data", "gapper-odds-backtest.json");
const t0 = Date.now();
const log = (message) => console.log(`[gapper-odds +${((Date.now() - t0) / 1000).toFixed(1)}s] ${message}`);
const pct = (x, digits = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(digits)}%` : "n/a");
const signed = (x, digits = 1) => (Number.isFinite(x) ? `${x > 0 ? "+" : ""}${(x * 100).toFixed(digits)}%` : "n/a");

// ---------------------------------------------------------------------------------------------
// 1. History file

let history;
if (args.includes("--reuse")) {
  history = JSON.parse(readFileSync(HISTORY_PATH, "utf-8"));
  log(`reusing ${HISTORY_PATH} (${history.rows.length} rows, built ${history.builtAt})`);
} else {
  const { rows, datesCovered, datesMissing, dropped } = await mm.loadCandidateDays((c) => c.reasons.includes("gap10"));
  log(
    `dataset: ${datesCovered.length} sessions (${datesCovered[0]}..${datesCovered.at(-1)}), not pulled yet ${datesMissing}; ` +
      `${rows.length} gap10 rows; dropped ${JSON.stringify(dropped)}`
  );
  if (datesMissing > 0 && !args.includes("--partial")) {
    console.error(`The minute data is incomplete (${datesMissing} sessions missing). Wait for the pull, or pass --partial.`);
    process.exit(1);
  }
  let noPremarket = 0;
  let thinPremarket = 0;
  const days = [];
  for (const row of rows) {
    const day = odds.toGapperDay(row);
    if (!day) noPremarket++;
    else if (day.pmVolume < odds.MIN_PM_VOLUME) thinPremarket++;
    else days.push(day);
  }
  days.sort((a, b) => (a.date === b.date ? a.symbol.localeCompare(b.symbol) : a.date.localeCompare(b.date)));
  history = {
    version: 1,
    builtAt: new Date().toISOString(),
    sample: {
      sessions: datesCovered.length,
      sessionsMissing: datesMissing,
      firstDate: datesCovered[0],
      lastDate: datesCovered.at(-1),
      gapRows: rows.length,
      noPremarket,
      thinPremarket,
      minPmVolume: odds.MIN_PM_VOLUME,
      n: days.length,
    },
    ...odds.encodeHistory(days),
  };
  mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  writeFileSync(HISTORY_PATH, JSON.stringify(history), "utf-8");
  log(
    `wrote ${path.relative(root, HISTORY_PATH)}: ${days.length} gapper-days ` +
      `(${noPremarket} without pre-market trades and ${thinPremarket} under ${odds.MIN_PM_VOLUME.toLocaleString("en-US")} pre-market shares left out), ` +
      `${(JSON.stringify(history).length / 1024).toFixed(0)} KB`
  );
}

const days = odds.decodeHistory(history);

// ---------------------------------------------------------------------------------------------
// 2. Base rates for the whole file

const base = odds.baseRates(days);
log(`base rates, all ${base.n} gapper-days over ${base.sessions} sessions (${base.firstDate}..${base.lastDate}):`);
console.log(`  high reached   ${base.highAtLeast.map((r) => `${signed(r.threshold, 0)}: ${pct(r.share)}`).join("   ")}`);
console.log(`  CLOSE was at   ${base.closeAtLeast.map((r) => `${signed(r.threshold, 0)}: ${pct(r.share)}`).join("   ")}`);
console.log(`  low reached    ${base.lowAtMost.map((r) => `${signed(r.threshold, 0)}: ${pct(r.share)}`).join("   ")}`);
console.log(
  `  closed above the open ${pct(base.targets.closeUp)}; median high ${signed(base.high.p50)}, low ${signed(base.low.p50)}, close ${signed(base.close.p50)}; ` +
    `mean high ${signed(base.meanHigh)}, mean close ${signed(base.meanClose)}; median minutes to the high ${base.minutesToHigh.p50}`
);

// ---------------------------------------------------------------------------------------------
// 3. Model selection (training period only) and the test

if (args.includes("--select-only")) {
  const cutoff = odds.testCutoff(days, testSessions);
  log(`select-only: training period is everything before ${cutoff}; the test period is not scored`);
  const { config } = odds.selectModel(days, cutoff, log);
  const train = days.filter((d) => d.date < cutoff);
  for (const f of odds.featureEffects(train, config)) {
    console.log(
      `  ${f.key.padEnd(8)} AUC lost without it: ${odds.TARGETS.map((t) => `${t.key} ${f.aucDrop[t.key].toFixed(3)}`).join("  ")}   ` +
        `alone: ${odds.TARGETS.map((t) => `${t.key} ${f.aloneAuc[t.key].toFixed(3)}`).join("  ")}`
    );
  }
  process.exit(0);
}

const result = odds.runBacktest(days, testSessions, log);
const file = { version: 1, builtAt: new Date().toISOString(), historyBuiltAt: history.builtAt, ...result };
writeFileSync(BACKTEST_PATH, JSON.stringify(file, null, 1), "utf-8");
log(`wrote ${path.relative(root, BACKTEST_PATH)}`);

const card = (title, c) => {
  console.log(`\n${title}: ${c.n} gapper-days, ${c.sessions} sessions (${c.firstDate}..${c.lastDate})`);
  for (const t of c.targets) {
    const v = odds.verdict(t);
    console.log(
      `  ${t.short.padEnd(13)} base ${pct(t.baseRate).padStart(6)} (train ${pct(t.baseRateTrain)})  AUC ${t.auc.toFixed(3)}` +
        (t.aucLow !== null ? ` [${t.aucLow.toFixed(3)}, ${t.aucHigh.toFixed(3)}]` : "") +
        `  top fifth ${pct(t.top.actual)} vs bottom fifth ${pct(t.bottom.actual)}  Brier skill ${signed(t.skill)}  ` +
        `calibration error ${pct(t.calibrationError)}  -> ${v.text}`
    );
    console.log(`      calibration: ${t.calibration.map((r) => `${r.bucket} said ${pct(r.predicted, 0)} got ${pct(r.actual, 0)} (n=${r.n})`).join(" | ")}`);
  }
  for (const g of c.trader) {
    console.log(
      `  ${g.label.padEnd(32)} n=${String(g.n).padEnd(5)} open-to-high mean ${signed(g.meanHigh)} median ${signed(g.medianHigh)}; ` +
        `open-to-close mean ${signed(g.meanClose)} median ${signed(g.medianClose)}; closed up ${pct(g.closedUp)}; median low ${signed(g.medianLow)}`
    );
  }
  for (const b of c.bands) {
    console.log(`  ${b.label.padEnd(22)} actual below the predicted median ${pct(b.belowMedian)} (ideal 50%), inside the 25th-75th band ${pct(b.insideBand)} (ideal 50%)`);
  }
};

console.log(`\nmodel: ${file.config.name}, k=${file.config.k}, shrink=${file.config.shrink}; trained on ${file.train.n} gapper-days before ${file.cutoff}`);
for (const f of file.features) {
  console.log(
    `  ${f.key.padEnd(8)} AUC lost without it: ${odds.TARGETS.map((t) => `${t.key} ${f.aucDrop[t.key].toFixed(3)}`).join("  ")}   ` +
      `alone: ${odds.TARGETS.map((t) => `${t.key} ${f.aloneAuc[t.key].toFixed(3)}`).join("  ")}`
  );
}
card("TEST PERIOD (never used to build or choose the model)", file.test);
if (file.dominant) {
  const s = file.dominant.session;
  card(
    `Test period WITHOUT ${s.date}, which supplies ${s.n} of its gapper-days (${pct(s.share)}; a typical session has ${Math.round(s.typical)}; ` +
      `${pct(s.rates.high20)} of that day's gappers reached +20%)`,
    file.dominant.without
  );
}
card("Same test rows, inputs as a 15-minute-delayed feed shows them at 9:30", file.testDelayed);
