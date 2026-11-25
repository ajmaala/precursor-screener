// Shared throttled fetch for all Finnhub endpoints (news, profile, fundamentals) — one budget,
// not one per module, since they all count against the same free-tier 60 req/min cap.
const MIN_REQUEST_INTERVAL_MS = 1100; // ~55/min, safe margin under the 60/min cap
let lastRequestAt = 0;

async function throttle() {
  const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
}

export async function finnhubGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) {
    throw new Error("FINNHUB_API_KEY is not set (see .env.example).");
  }

  await throttle();
  const qs = new URLSearchParams({ ...params, token: apiKey });
  const res = await fetch(`https://finnhub.io/api/v1/${path}?${qs.toString()}`);

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Finnhub error (${path}): HTTP ${res.status} ${body}`);
  }

  return res.json();
}
