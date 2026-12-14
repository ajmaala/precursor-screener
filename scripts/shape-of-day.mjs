// Builds the "shape of the day" study (the 09:50 push / 11:50 peak claim) from the shared minute
// dataset and writes data/shape-of-day.json. Offline: it only reads data/cache, never the API.
//   node scripts/shape-of-day.mjs           build and print a summary
//   node scripts/shape-of-day.mjs --dry     print the summary without writing the file
// Run `node scripts/market-minutes-check.mjs` first; final numbers need "not pulled yet 0".
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const { createJiti } = await import(pathToFileURL(path.join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href);
const jiti = createJiti(pathToFileURL(root + path.sep).href, { alias: { "@": path.join(root, "src") } });
const study = await jiti.import(path.join(root, "src", "lib", "study", "shape-of-day.ts"));
const { minuteLabel } = await jiti.import(path.join(root, "src", "lib", "study", "market-minutes.ts"));

const dry = process.argv.includes("--dry");
const t0 = Date.now();
const file = await study.buildShapeOfDay();

const pct = (x, d = 1) => (x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(d)}%`);
const time = (m) => (m === null || m === undefined ? "n/a" : minuteLabel(Math.round(m)));
const d = file.dataset;
console.log(
  `[shape] ${d.sessions} sessions ${d.firstDate}..${d.lastDate} (not pulled yet ${d.sessionsMissing}), ` +
    `${d.rowsUsed} of ${d.rowsLoaded} stock-days used, dropped ${JSON.stringify(d.dropped)}, ` +
    `excluded ${d.excludedSessions.map((e) => `${e.date} (${e.rows})`).join(", ") || "none"}`
);

for (const u of Object.values(file.universes)) {
  console.log(`\n=== ${u.label}: ${u.rows} stock-days, ${u.gapRows} gappers, ${u.sessions} sessions, ${u.symbols} symbols`);
  for (const g of Object.values(u.groups)) {
    console.log(
      `  ${g.short.padEnd(20)} n=${String(g.n).padEnd(5)} symbols ${String(g.symbols).padEnd(5)} high ${pct(g.hodPct.median)} ` +
        `close ${pct(g.medianClosePct)} closed>open ${pct(g.closedAboveOpenShare, 0)} high at ${time(g.hodMinute.median)} ` +
        `(${time(g.hodMinute.p25)}–${time(g.hodMinute.p75)})`
    );
  }
  console.log("  High-of-day windows (share of highs):");
  for (const w of [...u.hod.windows, u.hod.claimWindow]) {
    console.log(
      `    ${w.label}  even ${pct(w.evenShare).padStart(6)}  ` +
        Object.entries(w.groups)
          .map(([id, c]) => `${id} ${pct(c.share)} (${c.count})`)
          .join("  ")
    );
  }
  const st = u.structure.byThreshold[String(u.structure.threshold)];
  for (const id of ["hod50", "hod30", "gapTop10"]) {
    const s = st[id];
    console.log(
      `  Structure ${id} (n=${s.n}): first high ${time(s.firstHighMinute.median)} at ${pct(s.firstHighPct.median)}, ` +
        `beaten later ${pct(s.exceeded.share, 0)}, both halves of the claim ${pct(s.claim.strict.share)} (${s.claim.strict.count})`
    );
    console.log("    " + s.shapes.map((x) => `${x.label}: ${pct(x.share, 0)} (${x.count})`).join(" | "));
  }
  const r = u.rules;
  console.log(
    `  Rules on ${r.rows} gappers with pre-market volume; in-sample ${r.split.inSample.sessions} sessions ` +
      `(${r.split.inSample.first}..${r.split.inSample.last}), out-of-sample ${r.split.outOfSample.sessions} ` +
      `(${r.split.outOfSample.first}..${r.split.outOfSample.last})`
  );
  for (const x of r.results) {
    const a = x.gross.inSample;
    const b = x.gross.outOfSample;
    const flag = x.id === r.pickedId ? " <= picked" : x.isBaseline ? " <= baseline" : "";
    console.log(
      `    ${x.label.padEnd(58)} IS n=${String(a.trades).padEnd(5)} mean ${pct(a.mean, 2).padStart(7)} med ${pct(a.median, 2).padStart(7)} | ` +
        `OOS n=${String(b.trades).padEnd(5)} win ${pct(b.winRate, 0).padStart(4)} mean ${pct(b.mean, 2).padStart(7)} ` +
        `med ${pct(b.median, 2).padStart(7)} p5 ${pct(b.p5, 1).padStart(7)} worst ${pct(b.worst, 0).padStart(5)} ` +
        `net mean ${pct(x.net.outOfSample.mean, 2).padStart(7)}${flag}`
    );
  }
  for (const v of u.verdict) console.log(`  VERDICT ${v.title}: ${v.status}\n    ${v.text}`);
}
for (const note of file.notes) console.log(`NOTE ${note}`);

if (dry) {
  console.log(`\n[shape] dry run, nothing written (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
} else {
  const out = await study.writeShapeOfDay(file);
  console.log(`\n[shape] wrote ${path.relative(root, out)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}
