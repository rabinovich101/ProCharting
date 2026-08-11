import { config } from './config.ts';
import {
  logFetchWindow,
  selectBounds,
  selectLatestCandles,
  selectRangeCandles,
  updateIngestionState,
  upsertCandles,
  wasWindowFetchedRecently,
  type CandleBounds,
  type Db,
} from './db.ts';
import { INTERVAL_MS, type Interval } from './intervals.ts';
import { fetchStockCandlesWithProvider, getStockProviderMode } from './upstream/stocks.ts';
import { dedupeAndSort, filterValidProviderCandles, type Candle, type Venue } from './types.ts';

// ---------------------------------------------------------------------------
// Pure coverage planning (unit-tested without a database)

export interface GapRequest {
  interval: Interval;
  // Max bars wanted, and the window end (inclusive, epoch ms).
  limit: number;
  end: number;
  // Explicit window start. Omitted means "the latest `limit` bars at or before end".
  start?: number;
}

export interface FetchRange {
  start: number;
  end: number;
}

// Calendar padding when converting a bar count into a time window. Equity
// sessions are 6.5h of 24h, 5 days of 7: intraday budgets 6x, daily 1.6x,
// weekly/monthly near 1:1 (same heuristic as the app's MCP candle path).
export const calendarPadForInterval = (interval: Interval): number => {
  if (interval === '1d') return 1.6;
  if (interval === '1w') return 1.1;
  if (interval === '1M') return 1.05;
  return 6;
};

export const paddedWindowStart = (request: GapRequest): number =>
  request.end - Math.ceil(request.limit * INTERVAL_MS[request.interval] * calendarPadForInterval(request.interval));

/**
 * Decides which ranges must be fetched upstream before re-reading the cache.
 * Coverage is boundary-based (head/tail) only — interior gaps are normal for
 * stocks (weekends, holidays) and must not trigger refetches.
 */
export const planGapFill = (
  bounds: CandleBounds,
  request: GapRequest,
  tailStaleCapMs: number,
): FetchRange[] => {
  const intervalMs = INTERVAL_MS[request.interval];
  const fetches: FetchRange[] = [];

  if (bounds.count === 0 || bounds.minTime === null || bounds.maxTime === null) {
    fetches.push({ start: Math.max(0, request.start ?? paddedWindowStart(request)), end: request.end });
    return fetches;
  }

  // Tail: the newest cached bar is older than the staleness budget.
  const staleMs = Math.min(intervalMs, tailStaleCapMs);
  if (bounds.maxTime < request.end - staleMs) {
    fetches.push({ start: bounds.maxTime + 1, end: request.end });
  }

  // Head: older bars than the cached minimum are wanted.
  if (request.start !== undefined) {
    if (bounds.minTime > request.start + intervalMs) {
      fetches.push({ start: request.start, end: bounds.minTime - 1 });
    }
  } else if (bounds.count < request.limit) {
    const missingBars = request.limit - bounds.count;
    const headEnd = bounds.minTime - 1;
    const headStart = Math.max(
      paddedWindowStart(request),
      headEnd - Math.ceil(missingBars * intervalMs * calendarPadForInterval(request.interval)),
    );
    fetches.push({ start: Math.max(0, headStart), end: headEnd });
  }

  return fetches.filter((range) => range.start <= range.end);
};

// ---------------------------------------------------------------------------
// Orchestration against the database and upstreams

export interface LakeCandlesRequest {
  venue: Venue;
  symbol: string;
  interval: Interval;
  limit: number;
  end: number;
  start?: number;
  signal?: AbortSignal;
}

export interface LakeCandlesResult {
  candles: Candle[];
  source: 'db' | 'mixed' | 'upstream';
}

const readCached = (db: Db, request: LakeCandlesRequest): Promise<Candle[]> =>
  request.start !== undefined
    ? selectRangeCandles(db, request.venue, request.symbol, request.interval, request.start, request.end)
    : selectLatestCandles(db, request.venue, request.symbol, request.interval, request.end, request.limit);

const boundsOf = (candles: readonly Candle[]): CandleBounds => ({
  count: candles.length,
  minTime: candles.length === 0 ? null : candles[0]!.time,
  maxTime: candles.length === 0 ? null : candles[candles.length - 1]!.time,
});

/**
 * Cache-first candle read: serves whatever the lake holds, fetches the missing
 * head/tail from upstream (unless the same window was fetched inside the
 * cooldown), persists everything fetched, then re-reads and returns.
 *
 * Throws only when the cache is empty and every upstream fetch failed — the
 * caller (app route) then falls back to its own direct upstream path.
 */
export const getLakeCandles = async (
  db: Db,
  request: LakeCandlesRequest,
): Promise<LakeCandlesResult> => {
  request.signal?.throwIfAborted();
  const initial = await readCached(db, request);
  request.signal?.throwIfAborted();
  const fetches = planGapFill(boundsOf(initial), request, config.tailStaleCapMs);
  const providerMode = getStockProviderMode(request.symbol, request.interval);

  let upserted = 0;
  let failed = 0;
  if (fetches.length > 0) {
    const settled = await Promise.allSettled(
      fetches.map(async (range) => {
        request.signal?.throwIfAborted();
        if (
          await wasWindowFetchedRecently(
            db,
            request.venue,
            request.symbol,
            request.interval,
            providerMode,
            range.start,
            range.end,
            config.fetchWindowCooldownMs,
          )
        ) {
          return 0;
        }
        request.signal?.throwIfAborted();
        const result = await fetchStockCandlesWithProvider(
          request.symbol,
          request.interval,
          range.start,
          range.end,
          request.limit,
          config.fetchTimeoutMs,
          request.signal,
        );
        request.signal?.throwIfAborted();
        const candles = dedupeAndSort(
          filterValidProviderCandles(result.candles, {
            venue: request.venue,
            symbol: request.symbol,
            interval: request.interval,
            provider: result.provider,
          }),
        );
        const rows = await upsertCandles(
          db,
          request.venue,
          request.symbol,
          request.interval,
          candles,
        );
        if (candles.length > 0) {
          await updateIngestionState(
            db,
            request.venue,
            request.symbol,
            request.interval,
            candles[0]!.time,
            candles[candles.length - 1]!.time,
            result.coverageStart,
            result.coverageEnd,
            INTERVAL_MS[request.interval],
          );
        }
        await logFetchWindow(
          db,
          request.venue,
          request.symbol,
          request.interval,
          result.provider,
          result.coverageStart,
          result.coverageEnd,
          candles.length,
        );
        return rows;
      }),
    );

    request.signal?.throwIfAborted();
    for (const result of settled) {
      if (result.status === 'fulfilled') upserted += result.value;
      else {
        failed += 1;
        console.warn(
          `[market-data] upstream fetch failed for ${request.venue}:${request.symbol} ${request.interval}:`,
          result.reason instanceof Error ? result.reason.message : result.reason,
        );
      }
    }
  }

  if (initial.length === 0 && failed === fetches.length && fetches.length > 0) {
    throw new Error(`No cached candles and upstream failed for ${request.symbol} ${request.interval}.`);
  }

  request.signal?.throwIfAborted();
  const finalCandles = fetches.length === 0 ? initial : await readCached(db, request);
  request.signal?.throwIfAborted();
  return {
    candles: finalCandles,
    source: upserted > 0 ? (initial.length === 0 ? 'upstream' : 'mixed') : 'db',
  };
};
