import { promises as fs } from "fs";
import os from "os";
import path from "path";

// On Vercel (and other serverless hosts) the project folder is read-only; only the OS temp dir
// is writable, and it is wiped between cold starts. Locally we keep the persistent data/cache.
const CACHE_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), "precursor-cache")
  : path.join(process.cwd(), "data", "cache");

function cachePath(key: string): string {
  const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(CACHE_DIR, `${safeKey}.json`);
}

export async function readCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(cachePath(key), "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Best-effort: a cache that can't be written must never fail the request that fetched the data. */
export async function writeCache<T>(key: string, data: T): Promise<void> {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(cachePath(key), JSON.stringify(data), "utf-8");
  } catch (err) {
    console.warn(`[cache] could not write ${key}:`, err instanceof Error ? err.message : err);
  }
}
