// Client for the self-hosted market-data lake (services/market-data).
// `null` means the lake was not able to answer. Stock OHLCV callers fail closed;
// they never bypass persistence by serving a direct provider response.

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
  refreshTail?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type LakeRefreshState = 'not-requested' | 'fresh' | 'degraded';

export interface LakeCandlesResult {
  candles: unknown[];
  refresh: LakeRefreshState;
}

const parseLakeRefreshState = (
  value: string | null,
  refreshRequested: boolean,
): LakeRefreshState => {
  if (value === 'fresh' || value === 'degraded' || value === 'not-requested') return value;
  // During a mixed-version rollout, an old lake does not send this header. A
  // refresh that cannot be proven fresh must not be advertised as live.
  return refreshRequested ? 'degraded' : 'not-requested';
};

export const fetchLakeCandlesResult = async (
  request: LakeCandlesRequest,
): Promise<LakeCandlesResult | null> => {
  request.signal?.throwIfAborted();
  if (!MARKET_DATA_URL) return null;

  const url = new URL(`${MARKET_DATA_URL}/candles`);
  url.searchParams.set('venue', request.venue);
  url.searchParams.set('symbol', request.symbol);
  url.searchParams.set('interval', request.interval);
  url.searchParams.set('limit', String(request.limit));
  if (request.endTime !== undefined) url.searchParams.set('endTime', String(request.endTime));
  if (request.startTime !== undefined) url.searchParams.set('startTime', String(request.startTime));
  if (request.refreshTail) url.searchParams.set('refreshTail', 'true');

  try {
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs ?? LAKE_TIMEOUT_MS);
    const response = await fetch(url, {
      cache: 'no-store',
      signal: request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    request.signal?.throwIfAborted();
    if (!Array.isArray(payload)) return null;
    return {
      candles: payload,
      refresh: parseLakeRefreshState(
        response.headers.get('x-market-data-refresh'),
        request.refreshTail === true,
      ),
    };
  } catch {
    request.signal?.throwIfAborted();
    return null;
  }
};

// Returns the lake's oldest-first [ms, o, h, l, c, v] tuples, or null when the
// lake is unconfigured, unreachable, too slow, or answered with an error.
export const fetchLakeCandles = async (request: LakeCandlesRequest): Promise<unknown[] | null> =>
  (await fetchLakeCandlesResult(request))?.candles ?? null;
