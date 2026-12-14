/**
 * Builds or updates the pre-market gapper study from the command line (no dev server needed):
 *
 *   node scripts/build-premarket-study.mjs [days] [--oldest-first]
 *
 * Loads the TypeScript builder through jiti (already in node_modules via the Tailwind
 * toolchain), so no tsx/npm install is needed. Per-day results are cached in data/cache, so a
 * rerun only fetches trading days not built yet; the same cache is used by
 * POST /api/premarket-study/rebuild.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
try {
  process.loadEnvFile(path.join(root, ".env.local"));
} catch {
  // Keys may already be in the environment.
}

const args = process.argv.slice(2);
const days = Number(args.find((a) => /^\d+$/.test(a))) || undefined;
const oldestFirst = args.includes("--oldest-first");

const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const { runBuildNow, getBuildStatus } = await jiti.import(path.join(root, "src/lib/study/premarket-builder.ts"));

const timer = setInterval(() => {
  const s = getBuildStatus();
  console.log(`${s.daysDone}/${s.daysTotal} days (${s.daysFromCache} cached) · ${s.currentDay ?? ""} · ${s.requests} requests`);
}, 15_000);
try {
  const s = await runBuildNow(days, oldestFirst);
  console.log(`Done: ${s.daysDone} days, ${s.requests} requests${s.error ? ` · ${s.error}` : ""}`);
} finally {
  clearInterval(timer);
}
