/** `millionsUsd` already scaled to millions, matching Finnhub's convention. */
export function formatMarketCap(millionsUsd: number): string {
  if (millionsUsd >= 1_000_000) return `$${(millionsUsd / 1_000_000).toFixed(2)}T`;
  if (millionsUsd >= 1_000) return `$${(millionsUsd / 1_000).toFixed(2)}B`;
  return `$${millionsUsd.toFixed(0)}M`;
}

/** `shares` is a raw share count (e.g. from our own bar data), not pre-scaled. */
export function formatShareVolume(shares: number): string {
  if (shares >= 1_000_000) return `${(shares / 1_000_000).toFixed(1)}M`;
  if (shares >= 1_000) return `${(shares / 1_000).toFixed(1)}K`;
  return shares.toFixed(0);
}

/** Raw dollar amount (e.g. shares × price for a single transaction), not pre-scaled. */
export function formatDollarAmount(usd: number): string {
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`;
  return `$${Math.round(usd).toLocaleString()}`;
}
