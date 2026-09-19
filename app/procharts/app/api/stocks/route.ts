import { NextResponse, after } from 'next/server';
import {
  fetchLakeCandles,
  fetchLakeCandlesResult,
  lakeVenueForSymbol,
  type LakeRefreshState,
} from '@/lib/market-data';
import { setBoundedCacheEntry } from '@/lib/redis-cache';
import {
  createStockCandleSnapshotIdentity,
  parseCanonicalStockCandleTuples,
  sliceStockCandleSnapshot,
  stockCandleSnapshotKey,
  stockCandleSnapshotStore,
  type StockCandleSnapshotEnvelope,
  type StockCandleSnapshotIdentity,
} from '@/lib/stock-candle-snapshot-cache';
import { apiErrorResponse } from '@/lib/api-error';
import { isSupportedStockInterval, isValidStockSymbol, normalizeStockSymbol } from './_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SHARED_REFRESH_MAX_ENTRIES = 200;

// How stale a cached window may be and still answer a chart outright.
//
// Serving the snapshot immediately and refreshing in `after()` is what keeps a cold chart's
// first paint fast, and in normal operation the snapshot is under a second old. Its only
// other bound was the seven-day retention, though, so a chart opened just after an opening
// bell could be answered from a window stored before that bell -- measured in production at
// 96 minutes for MRNA and 39 for AAOI, both ending on the previous session. A window that
// old cannot be trusted to contain the interval currently forming, so it waits briefly for
// the refresh it already started rather than answering from memory alone.
const SNAPSHOT_IMMEDIATE_MAX_AGE_MS = 30_000;
// Long enough for a warm lake round trip, short enough that a slow one still paints. The
// stale window remains the answer when the refresh misses it.
const STALE_SNAPSHOT_REFRESH_GRACE_MS = 1_500;

interface CurrentStockRefreshResult {
  candles: unknown[];
  refresh: LakeRefreshState;
  /** The lake's own verdict, echoed for diagnosis only. Never branched on. */
  tailState: string | null;
  confirmedAt: number | null;
  snapshot: StockCandleSnapshotEnvelope | null;
  persistence: Promise<StockCandleSnapshotEnvelope | null>;
}

const currentRefreshes = new Map<string, Promise<CurrentStockRefreshResult | null>>();

const refreshCurrentStockSnapshot = (
  identity: StockCandleSnapshotIdentity,
  limit: number,
  allowPartial = false,
): Promise<CurrentStockRefreshResult | null> => {
  const key = `${stockCandleSnapshotKey(identity)}\u0000${limit}\u0000${allowPartial ? 'partial' : 'full'}`;
  const cached = currentRefreshes.get(key);
  if (cached) return cached;

  const request = (async () => {
    const observedAt = Date.now();
    const lakeResult = await fetchLakeCandlesResult({
      venue: identity.venue,
      symbol: identity.symbol,
      interval: identity.interval,
      limit,
      endTime: Date.now(),
      refreshTail: true,
      allowPartial,
    });
    if (!lakeResult) return null;
    const candles = parseCanonicalStockCandleTuples(lakeResult.candles);
    if (!candles) return null;

    const persistResult = !allowPartial || lakeResult.refresh === 'fresh';
    const persistence = persistResult
      ? stockCandleSnapshotStore.storeSnapshot(identity, candles, {
          confirmed: lakeResult.refresh === 'fresh',
          coverageLimit: lakeResult.refresh === 'fresh' ? limit : Math.min(limit, candles.length),
          observedAt,
        })
      : Promise.resolve(null);
    // Fresh canonical rows are already validated. Keep the serialized cache update
    // alive after the response without making first paint wait for Redis I/O.
    const snapshot = lakeResult.refresh === 'fresh' ? null : await persistence;
    if (lakeResult.refresh !== 'fresh' && persistResult && !snapshot && candles.length > 0) {
      return null;
    }
    const confirmedAt =
      lakeResult.refresh === 'fresh' ? Date.now() : (snapshot?.confirmedAt ?? null);
    return {
      candles,
      refresh: lakeResult.refresh,
      tailState: lakeResult.tailState,
      confirmedAt,
      snapshot,
      persistence,
    };
  })();
  setBoundedCacheEntry(currentRefreshes, key, request, SHARED_REFRESH_MAX_ENTRIES);
  const clear = () => {
    if (currentRefreshes.get(key) === request) currentRefreshes.delete(key);
  };
  // Share the refresh until persistence finishes, including requests arriving
  // after its early response while the snapshot is still absent from the cache.
  void request.then((refreshed) => refreshed?.persistence).then(clear, clear);
  return request;
};

const lastCandleTimeHeader = (candles: readonly unknown[]): Record<string, string> => {
  const latest = candles.at(-1);
  if (!Array.isArray(latest) || !Number.isSafeInteger(latest[0]) || latest[0] <= 0) return {};
  return { 'X-Candle-Last-Time-Ms': String(latest[0]) };
};

const candleHeaders = ({
  ageMs,
  cache,
  confirmed,
  refresh,
  candles,
  confirmedAt = null,
  tailState = null,
}: {
  ageMs: number | null;
  cache: 'fresh' | 'stale' | 'miss';
  confirmed: boolean;
  refresh: LakeRefreshState;
  candles: readonly unknown[];
  confirmedAt?: number | null;
  tailState?: string | null;
}) => ({
  'Cache-Control': 'no-store',
  ...(ageMs === null ? {} : { 'X-Candle-Age-Ms': String(Math.max(0, Math.floor(ageMs))) }),
  'X-Candle-Cache': cache,
  'X-Candle-Confirmed': String(confirmed),
  'X-Market-Data-Refresh': refresh,
  // `X-Market-Data-Refresh` collapses the lake's newer verdicts onto its three-token
  // vocabulary, so a stale tail and a refreshed one look identical on it. This reports which
  // it actually was. No client reads it; it exists so an operator can tell them apart.
  ...(tailState === null ? {} : { 'X-Market-Data-Tail-State': tailState }),
  'X-Candle-Bar-Count': String(candles.length),
  ...lastCandleTimeHeader(candles),
  ...(confirmedAt === null
    ? {}
    : {
        'X-Candle-Confirmed-At-Ms': String(confirmedAt),
        'X-Candle-Confirmed-Age-Ms': String(Math.max(0, Date.now() - confirmedAt)),
      }),
});

const staleSnapshotResponse = (snapshot: StockCandleSnapshotEnvelope, limit: number) =>
  NextResponse.json(sliceStockCandleSnapshot(snapshot, limit), {
    headers: candleHeaders({
      ageMs: Date.now() - snapshot.storedAt,
      cache: 'stale',
      confirmed: false,
      refresh: 'degraded',
      candles: sliceStockCandleSnapshot(snapshot, limit),
      confirmedAt: snapshot.confirmedAt,
    }),
  });

/**
 * A completed refresh, as the response. `confirmed` picks the lake's own rows; otherwise
 * the persisted envelope answers, sliced to the request. The envelope may retain older
 * history outside this suffix, but it must never reintroduce a row the lake omitted.
 */
const refreshedResponse = (refreshed: CurrentStockRefreshResult, limit: number) => {
  const confirmed = refreshed.refresh === 'fresh';
  const candles = confirmed
    ? refreshed.candles
    : refreshed.snapshot
      ? sliceStockCandleSnapshot(refreshed.snapshot, limit)
      : refreshed.candles;
  return NextResponse.json(candles, {
    headers: candleHeaders({
      ageMs: confirmed ? 0 : refreshed.snapshot ? Date.now() - refreshed.snapshot.storedAt : null,
      cache: confirmed ? 'fresh' : 'miss',
      confirmed,
      refresh: refreshed.refresh,
      tailState: refreshed.tailState,
      candles,
      confirmedAt: refreshed.confirmedAt,
    }),
  });
};

/** The refresh already in flight, but only if it lands inside `graceMs`. */
const refreshWithinGrace = async (
  refresh: Promise<CurrentStockRefreshResult | null>,
  graceMs: number,
): Promise<CurrentStockRefreshResult | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      refresh.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), graceMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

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

  if (!/^\d{1,16}$/.test(value)) {
    throw new Error('Invalid endTime.');
  }

  const endTime = Number(value);
  if (!Number.isSafeInteger(endTime) || endTime <= 0) {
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
    return apiErrorResponse('Invalid stock symbol.', 400);
  }
  if (!isSupportedStockInterval(interval)) {
    return apiErrorResponse('Invalid stock interval.', 400);
  }

  let endTime: number;
  try {
    endTime = parseEndTime(searchParams.get('endTime'));
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : 'Invalid endTime.', 400);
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
          candles: lakeCandles,
        }),
      });
    }
    request.signal.throwIfAborted();
    return apiErrorResponse('Stock market data is temporarily unavailable.', 502);
  }

  const confirmationRequested = searchParams.get('confirm') === 'true';
  const partialBootstrapRequested =
    !confirmationRequested && searchParams.get('partial') === 'true';
  const identity = createStockCandleSnapshotIdentity({ venue, symbol, interval });
  // Redis/L1 lookup and the canonical lake refresh are independent. Starting
  // them together avoids a cold-cache Redis -> lake waterfall; a cache hit can
  // still return immediately while `after()` keeps this same refresh alive.
  const cachedSnapshotPromise = stockCandleSnapshotStore.get(identity);
  const refreshPromise = refreshCurrentStockSnapshot(identity, limit, partialBootstrapRequested);
  const refreshCompletion = partialBootstrapRequested
    ? refreshPromise.then((refreshed) =>
        refreshed?.refresh === 'fresh'
          ? refreshed
          : refreshCurrentStockSnapshot(identity, limit, false),
      )
    : refreshPromise;
  continueAfterResponse(refreshCompletion.then((refreshed) => refreshed?.persistence));
  const firstResult = await Promise.race([
    cachedSnapshotPromise.then((snapshot) => ({ snapshot })),
    refreshPromise.then((refreshed) => ({ refreshed })),
  ]);
  request.signal.throwIfAborted();
  if ('refreshed' in firstResult && firstResult.refreshed?.refresh === 'fresh') {
    return refreshedResponse(firstResult.refreshed, limit);
  }
  const cachedSnapshot =
    'snapshot' in firstResult ? firstResult.snapshot : await cachedSnapshotPromise;
  request.signal.throwIfAborted();
  if (
    !confirmationRequested &&
    cachedSnapshot &&
    (cachedSnapshot.coverageLimit >= limit || partialBootstrapRequested)
  ) {
    // A cached canonical window is displayable immediately, but only the
    // concurrently refreshed lake/SSE tail can confirm it as live.
    if (
      cachedSnapshot.confirmedAt !== null &&
      Date.now() - cachedSnapshot.confirmedAt <= SNAPSHOT_IMMEDIATE_MAX_AGE_MS
    ) {
      return staleSnapshotResponse(cachedSnapshot, limit);
    }

    // Too old to stand in for the interval currently forming. Wait briefly on the refresh
    // that is already running; the stale window is still the answer if it does not land.
    const graced = await refreshWithinGrace(refreshCompletion, STALE_SNAPSHOT_REFRESH_GRACE_MS);
    request.signal.throwIfAborted();
    if (graced) return refreshedResponse(graced, limit);
    return staleSnapshotResponse(cachedSnapshot, limit);
  }

  const refreshed = await refreshPromise;
  request.signal.throwIfAborted();
  if (refreshed) {
    const confirmed = refreshed.refresh === 'fresh';
    // With no reusable snapshot, an undersized cache-only read cannot finish
    // the opening load. Await the full repair already running in after().
    if (
      partialBootstrapRequested &&
      !cachedSnapshot &&
      !confirmed &&
      refreshed.candles.length < limit
    ) {
      const repaired = await refreshCompletion;
      request.signal.throwIfAborted();
      if (repaired) return refreshedResponse(repaired, limit);
    }
    if (!confirmationRequested || confirmed || !cachedSnapshot) {
      return refreshedResponse(refreshed, limit);
    }
  }

  if (cachedSnapshot) return staleSnapshotResponse(cachedSnapshot, limit);

  return apiErrorResponse('Stock market data is temporarily unavailable.', 502, {
    headers: candleHeaders({
      ageMs: 0,
      cache: 'miss',
      confirmed: false,
      refresh: 'degraded',
      candles: [],
    }),
  });
}
