import { NextResponse, after } from 'next/server';
import { isSupportedStockInterval, isValidStockSymbol, normalizeStockSymbol } from './_lib';
import {
  fetchLakeCandles,
  fetchLakeCandlesResult,
  lakeVenueForSymbol,
  type LakeRefreshState,
} from '@/lib/market-data';
import { setBoundedCacheEntry } from '@/lib/redis-cache';
import {
  createStockCandleSnapshotIdentity,
  sliceStockCandleSnapshot,
  stockCandleSnapshotKey,
  stockCandleSnapshotStore,
  type StockCandleSnapshotEnvelope,
  type StockCandleSnapshotIdentity,
} from '@/lib/stock-candle-snapshot-cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SHARED_REFRESH_MAX_ENTRIES = 200;

interface CurrentStockRefreshResult {
  candles: unknown[];
  refresh: LakeRefreshState;
  snapshot: StockCandleSnapshotEnvelope | null;
}

const currentRefreshes = new Map<string, Promise<CurrentStockRefreshResult | null>>();

const refreshCurrentStockSnapshot = (
  identity: StockCandleSnapshotIdentity,
  limit: number,
): Promise<CurrentStockRefreshResult | null> => {
  const key = `${stockCandleSnapshotKey(identity)}\u0000${limit}`;
  const cached = currentRefreshes.get(key);
  if (cached) return cached;

  const request = (async () => {
    const lakeResult = await fetchLakeCandlesResult({
      venue: identity.venue,
      symbol: identity.symbol,
      interval: identity.interval,
      limit,
      endTime: Date.now(),
      refreshTail: true,
    });
    if (!lakeResult) return null;

    const snapshot = await stockCandleSnapshotStore.storeSnapshot(identity, lakeResult.candles, {
      confirmed: lakeResult.refresh === 'fresh',
      coverageLimit: limit,
    });
    if (!snapshot && lakeResult.candles.length > 0) return null;
    return { candles: lakeResult.candles, refresh: lakeResult.refresh, snapshot };
  })();
  setBoundedCacheEntry(currentRefreshes, key, request, SHARED_REFRESH_MAX_ENTRIES);
  void request.then(
    () => {
      if (currentRefreshes.get(key) === request) currentRefreshes.delete(key);
    },
    () => {
      if (currentRefreshes.get(key) === request) currentRefreshes.delete(key);
    },
  );
  return request;
};

const candleHeaders = ({
  ageMs,
  cache,
  confirmed,
  refresh,
}: {
  ageMs: number;
  cache: 'fresh' | 'stale' | 'miss';
  confirmed: boolean;
  refresh: LakeRefreshState;
}) => ({
  'Cache-Control': 'no-store',
  'X-Candle-Age-Ms': String(Math.max(0, Math.floor(ageMs))),
  'X-Candle-Cache': cache,
  'X-Candle-Confirmed': String(confirmed),
  'X-Market-Data-Refresh': refresh,
});

const staleSnapshotResponse = (snapshot: StockCandleSnapshotEnvelope, limit: number) =>
  NextResponse.json(sliceStockCandleSnapshot(snapshot, limit), {
    headers: candleHeaders({
      ageMs: Date.now() - snapshot.storedAt,
      cache: 'stale',
      confirmed: false,
      refresh: 'degraded',
    }),
  });

const continueAfterResponse = (task: Promise<unknown>) => {
  try {
    after(() =>
      task.then(
        () => undefined,
        () => undefined,
      ),
    );
  } catch {
    // Direct route-unit calls do not install Next's request work store. The
    // already-started promise still completes in that long-lived test/process.
    void task.catch(() => {});
  }
};

const parseEndTime = (value: string | null) => {
  if (value === null) return Date.now();

  if (!/^\d{10,16}$/.test(value)) {
    throw new Error('Invalid endTime.');
  }

  const endTime = Number(value);
  if (!Number.isFinite(endTime)) {
    throw new Error('Invalid endTime.');
  }

  return endTime;
};

export async function GET(request: Request) {
  request.signal.throwIfAborted();
  const { searchParams } = new URL(request.url);
  const symbol = normalizeStockSymbol(searchParams.get('symbol') ?? '');
  const interval = searchParams.get('interval') ?? '1d';

  if (!isValidStockSymbol(symbol)) {
    return NextResponse.json({ error: 'Invalid stock symbol.' }, { status: 400 });
  }
  if (!isSupportedStockInterval(interval)) {
    return NextResponse.json({ error: 'Invalid stock interval.' }, { status: 400 });
  }

  let endTime: number;
  try {
    endTime = parseEndTime(searchParams.get('endTime'));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Invalid endTime.' },
      { status: 400 },
    );
  }

  const requestedLimit = Number(searchParams.get('limit') ?? '1000');
  const limit = Math.max(
    1,
    Math.min(5000, Math.floor(Number.isFinite(requestedLimit) ? requestedLimit : 1000)),
  );

  const historicalRequest = searchParams.get('endTime') !== null;
  const venue = lakeVenueForSymbol(symbol);
  if (historicalRequest) {
    // Pagination remains an authoritative lake read and never enters or falls
    // back to the current-tail snapshot cache.
    const lakeCandles = await fetchLakeCandles({
      venue,
      symbol,
      interval,
      limit,
      endTime,
      refreshTail: false,
      signal: request.signal,
    });
    if (lakeCandles !== null) {
      return NextResponse.json(lakeCandles, {
        headers: candleHeaders({
          ageMs: 0,
          cache: 'miss',
          confirmed: false,
          refresh: 'not-requested',
        }),
      });
    }
    request.signal.throwIfAborted();
    return NextResponse.json(
      { error: 'Stock market data is temporarily unavailable.' },
      { status: 502 },
    );
  }

  const confirmationRequested = searchParams.get('confirm') === 'true';
  const identity = createStockCandleSnapshotIdentity({ venue, symbol, interval });
  // Redis/L1 lookup and the canonical lake refresh are independent. Starting
  // them together avoids a cold-cache Redis -> lake waterfall; a cache hit can
  // still return immediately while `after()` keeps this same refresh alive.
  const cachedSnapshotPromise = stockCandleSnapshotStore.get(identity);
  const refreshPromise = refreshCurrentStockSnapshot(identity, limit);
  const cachedSnapshot = await cachedSnapshotPromise;
  request.signal.throwIfAborted();
  if (!confirmationRequested && cachedSnapshot && cachedSnapshot.coverageLimit >= limit) {
    // A cached canonical window is displayable immediately, but only the
    // concurrently refreshed lake/SSE tail can confirm it as live.
    continueAfterResponse(refreshPromise);
    return staleSnapshotResponse(cachedSnapshot, limit);
  }

  const refreshed = await refreshPromise;
  request.signal.throwIfAborted();
  if (refreshed) {
    const confirmed = refreshed.refresh === 'fresh';
    if (!confirmationRequested || confirmed || !cachedSnapshot) {
      // A successful refresh is the response authority. The persisted
      // envelope may retain older history outside this requested suffix, but
      // it must never reintroduce a row the lake omitted from this response.
      const candles = confirmed
        ? refreshed.candles
        : refreshed.snapshot
          ? sliceStockCandleSnapshot(refreshed.snapshot, limit)
          : refreshed.candles;
      return NextResponse.json(candles, {
        headers: candleHeaders({
          ageMs: 0,
          cache: confirmed ? 'fresh' : 'miss',
          confirmed,
          refresh: refreshed.refresh,
        }),
      });
    }
  }
  if (cachedSnapshot) return staleSnapshotResponse(cachedSnapshot, limit);

  return NextResponse.json(
    { error: 'Stock market data is temporarily unavailable.' },
    {
      headers: candleHeaders({
        ageMs: 0,
        cache: 'miss',
        confirmed: false,
        refresh: 'degraded',
      }),
      status: 502,
    },
  );
}
