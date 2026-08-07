// Client for the self-hosted market-data lake (services/market-data).
// Every caller must tolerate `null`: any lake failure falls back to the direct
// upstream path that existed before the lake, so the app degrades to today's
// behavior whenever the lake is down or unconfigured.

const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const LAKE_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;

export type LakeVenue = 'stocks' | 'indices';

// Indices reach the same Yahoo/Alpaca upstreams as stocks; the caret prefix
// (^GSPC) is the only reliable index signal available at the API boundary.
export const lakeVenueForSymbol = (symbol: string): LakeVenue =>
  symbol.startsWith('^') ? 'indices' : 'stocks';

export interface LakeCandlesRequest {
  venue: LakeVenue;
  symbol: string;
  interval: string;
  limit: number;
  endTime?: number;
  startTime?: number;
  signal?: AbortSignal;
}

// Returns the lake's oldest-first [ms, o, h, l, c, v] tuples, or null when the
// lake is unconfigured, unreachable, too slow, or answered with an error.
export const fetchLakeCandles = async (
  request: LakeCandlesRequest,
): Promise<unknown[] | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;

  const url = new URL(`${MARKET_DATA_URL}/candles`);
  url.searchParams.set('venue', request.venue);
  url.searchParams.set('symbol', request.symbol);
  url.searchParams.set('interval', request.interval);
  url.searchParams.set('limit', String(request.limit));
  if (request.endTime !== undefined) url.searchParams.set('endTime', String(request.endTime));
  if (request.startTime !== undefined) url.searchParams.set('startTime', String(request.startTime));

  try {
    const timeoutSignal = AbortSignal.timeout(LAKE_TIMEOUT_MS);
    const response = await fetch(url, {
      cache: 'no-store',
      signal: request.signal
        ? AbortSignal.any([request.signal, timeoutSignal])
        : timeoutSignal,
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    request.signal?.throwIfAborted();
    return Array.isArray(payload) ? payload : null;
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};
