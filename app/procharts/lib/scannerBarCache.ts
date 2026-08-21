import type { ScannerIndicatorTimeframe } from './scanner.ts';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Actual candle spans for intraday Alpaca bars. Daily-plus data keeps the existing hourly TTL. */
const INTRADAY_BAR_DURATION_MS: Partial<Record<ScannerIndicatorTimeframe, number>> = {
  '1': MINUTE_MS,
  '5': 5 * MINUTE_MS,
  '15': 15 * MINUTE_MS,
  '30': 30 * MINUTE_MS,
  '60': HOUR_MS,
  '120': 2 * HOUR_MS,
  '240': 4 * HOUR_MS,
};

/**
 * Expires an intraday response at the candle boundary encoded by Alpaca's latest bar timestamp.
 * The one-hour ceiling bounds longer intraday and daily-plus caches, while the UTC-bucket fallback
 * keeps empty or closed-market responses from becoming immediately stale.
 */
export const scannerBarCacheExpiry = (
  timeframe: ScannerIndicatorTimeframe,
  latestBarTime: number | undefined,
  now = Date.now(),
): number => {
  const duration = INTRADAY_BAR_DURATION_MS[timeframe];
  const maxExpiry = now + Math.min(duration ?? HOUR_MS, HOUR_MS);
  if (duration === undefined) return maxExpiry;

  const normalizedLatest =
    latestBarTime !== undefined && Number.isFinite(latestBarTime)
      ? latestBarTime < 1_000_000_000_000
        ? latestBarTime * 1000
        : latestBarTime
      : null;
  const latestBoundary = normalizedLatest === null ? null : normalizedLatest + duration;
  const nextUtcBoundary = (Math.floor(now / duration) + 1) * duration;
  const candleBoundary =
    latestBoundary !== null && latestBoundary > now ? latestBoundary : nextUtcBoundary;

  return Math.min(maxExpiry, candleBoundary);
};
