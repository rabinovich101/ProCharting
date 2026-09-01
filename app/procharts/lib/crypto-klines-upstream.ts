import { CandleRequestPool } from '@/features/chart/lib/candle-request-pool';
import { setBoundedCacheEntry } from '@/lib/redis-cache';

/**
 * Shared upstream boundary for the crypto kline proxies.
 *
 * The four routes (`/api/binance`, `/api/binance/futures`, `/api/binance/coinm`,
 * `/api/bybit`) were bare `fetch(upstream, { cache: 'no-store' })` calls: every
 * chart load, from every visitor, cost its own round-trip to the exchange —
 * measured at 542 ms — with no coalescing, no timeout, and no cancellation.
 * `/api/stocks` has had all three for its lake reads; this brings the crypto
 * side to the same standard.
 *
 * Three layers, in order:
 *
 *  1. A bounded TTL cache keyed by the exact upstream URL. Windows that can no
 *     longer change are held for minutes; a window containing the forming bar is
 *     held only for `LIVE_TAIL_CACHE_MS`, which is far inside the tolerance the
 *     chart already assumes — the HTTP bootstrap is never the live authority,
 *     and the WebSocket reconciles the tail on connect.
 *  2. `CandleRequestPool`, so concurrent identical requests share one upstream
 *     call while each caller keeps its own cancellation lease. One client
 *     disconnecting cannot abort a call another client is still waiting on.
 *  3. A bounded upstream timeout, so a hung exchange cannot pin a route worker.
 *
 * Responses are still `no-store` to the browser: caching stays in this process
 * where the TTL is explicit, rather than in an intermediary we do not control.
 */

/** A window whose newest bar is still forming; the socket corrects it anyway. */
export const LIVE_TAIL_CACHE_MS = 2_000;
/** A window that closed long enough ago that the exchange cannot revise it. */
export const SETTLED_WINDOW_CACHE_MS = 5 * 60_000;
/** `endTime` inside this of now still covers the forming bar. */
export const SETTLED_WINDOW_MIN_AGE_MS = 2 * 60_000;
export const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_CACHE_ENTRIES = 500;

export interface UpstreamKlinesResult {
  ok: boolean;
  status: number;
  payload: unknown;
}

interface CacheEntry {
  result: UpstreamKlinesResult;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const pool = new CandleRequestPool<UpstreamKlinesResult>();

/**
 * How long this URL's result stays reusable.
 *
 * Only a request that explicitly ends in the settled past can be held for long:
 * without `endTime`, or with one near now, the newest bar is still moving.
 */
export const resolveKlinesCacheMs = (endTime: string | null, now = Date.now()): number => {
  if (endTime === null) return LIVE_TAIL_CACHE_MS;
  const parsed = Number(endTime);
  if (!Number.isFinite(parsed)) return LIVE_TAIL_CACHE_MS;
  return now - parsed >= SETTLED_WINDOW_MIN_AGE_MS ? SETTLED_WINDOW_CACHE_MS : LIVE_TAIL_CACHE_MS;
};

/**
 * Reads an exchange error message out of an upstream body.
 *
 * Binance uses `msg`, Bybit uses `retMsg`; neither is guaranteed to be present.
 */
export const upstreamErrorMessage = (payload: unknown): string | null => {
  if (typeof payload !== 'object' || payload === null) return null;
  const body = payload as { msg?: unknown; retMsg?: unknown };
  if (typeof body.msg === 'string' && body.msg.length > 0) return body.msg;
  if (typeof body.retMsg === 'string' && body.retMsg.length > 0) return body.retMsg;
  return null;
};

export interface FetchUpstreamKlinesOptions {
  signal?: AbortSignal;
  cacheMs: number;
  /**
   * Whether this body may be reused. Defaults to HTTP success, which is not
   * enough for Bybit: it reports application errors inside a 200, so caching on
   * status alone would pin a failure for the full TTL.
   */
  isCacheable?: (result: UpstreamKlinesResult) => boolean;
  now?: number;
}

const isHttpSuccess = (result: UpstreamKlinesResult) => result.ok;

export const fetchUpstreamKlines = async (
  upstreamUrl: string,
  {
    signal,
    cacheMs,
    isCacheable = isHttpSuccess,
    now = Date.now(),
  }: FetchUpstreamKlinesOptions,
): Promise<UpstreamKlinesResult> => {
  const cached = cache.get(upstreamUrl);
  if (cached && cached.expiresAt > now) return cached.result;
  if (cached) cache.delete(upstreamUrl);

  const consumerSignal = signal ?? new AbortController().signal;
  const result = await pool.acquire(upstreamUrl, consumerSignal, async (sharedSignal) => {
    const response = await fetch(upstreamUrl, {
      cache: 'no-store',
      signal: AbortSignal.any([sharedSignal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    });
    return {
      ok: response.ok,
      status: response.status,
      payload: (await response.json()) as unknown,
    };
  });

  if (cacheMs > 0 && isCacheable(result)) {
    setBoundedCacheEntry(
      cache,
      upstreamUrl,
      { result, expiresAt: Date.now() + cacheMs },
      MAX_CACHE_ENTRIES,
    );
  }
  return result;
};

/** Test seam; production callers never need it. */
export const resetUpstreamKlinesCache = () => cache.clear();
