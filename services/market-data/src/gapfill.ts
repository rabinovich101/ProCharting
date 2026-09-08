import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import {
  assertStockAdjustmentEpoch,
  claimFetchWindow,
  completeFetchWindowClaim,
  logFetchWindow,
  releaseFetchWindowClaim,
  selectLatestCandles,
  selectLatestCandlesInRange,
  updateIngestionState,
  upsertCandles,
  wasWindowFetchedRecently,
  type CandleBounds,
  type Db,
} from './db.ts';
import {
  ensureStockAdjustment,
  readableStockAdjustmentEpoch,
  verifyFetchedStockAdjustment,
} from './stock-adjustments.ts';
import { StockAdjustmentPendingError } from './stock-adjustment-types.ts';
import { INTERVAL_MS, type Interval } from './intervals.ts';
import {
  ALPACA_SIP_DELAY_MS,
  canonicalizePeriodCandles,
  fetchStockCandlesForPersistence,
  getStockProviderMode,
} from './upstream/stocks.ts';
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
  // Current-chart reads must restate the cached tail even when its interval has
  // not elapsed. Historical pagination leaves this false.
  refreshTail?: boolean;
}

export interface FetchRange {
  start: number;
  end: number;
  refreshTail?: true;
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
  request.end -
  Math.ceil(
    request.limit * INTERVAL_MS[request.interval] * calendarPadForInterval(request.interval),
  );

export const tailCorrectionStart = (interval: Interval, maxTime: number): number => {
  const delayedSipLookbackMs =
    ALPACA_SIP_DELAY_MS + INTERVAL_MS[interval] + config.tailRefreshBucketMs;
  const lookbackMs =
    interval === '1d'
      ? 8 * 24 * 60 * 60 * 1000
      : Math.max(4 * INTERVAL_MS[interval], delayedSipLookbackMs);
  return Math.max(0, maxTime - lookbackMs);
};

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
    fetches.push({
      start: Math.max(0, request.start ?? paddedWindowStart(request)),
      end: request.end,
      ...(request.refreshTail ? { refreshTail: true } : {}),
    });
    return fetches;
  }

  // Tail: live reads include the cached maximum so a forming/finalized provider
  // bar can replace that exact row. Starting at maxTime + 1 permanently skipped
  // same-timestamp revisions.
  const staleMs = Math.min(intervalMs, tailStaleCapMs);
  if (request.refreshTail) {
    fetches.push({
      start: tailCorrectionStart(request.interval, bounds.maxTime),
      end: request.end,
      refreshTail: true,
    });
  } else if (bounds.maxTime < request.end - staleMs) {
    fetches.push({ start: bounds.maxTime, end: request.end });
  }

  // Head: older bars than the cached minimum are wanted.
  if (request.start !== undefined) {
    if (bounds.count < request.limit && bounds.minTime > request.start + intervalMs) {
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
  refreshTail?: boolean;
  /** Return existing canonical rows before a missing head or tail is filled. */
  allowPartial?: boolean;
  signal?: AbortSignal;
}

export interface LakeCandlesResult {
  candles: Candle[];
  source: 'db' | 'mixed' | 'upstream';
  refresh: 'not-requested' | 'fresh' | 'degraded';
  adjustmentEpoch?: number;
}

export interface FetchClaimIdentity {
  start: number;
  end: number;
}

/**
 * Empty live bootstraps use a stable negative point instead of moving epoch
 * timestamps. Equal coverage requests now contend across replicas and reuse
 * one evidence row, while distinct implicit limits/explicit starts stay apart.
 */
export const bootstrapClaimIdentity = (
  request: Pick<LakeCandlesRequest, 'interval' | 'limit' | 'start'>,
): FetchClaimIdentity => {
  const sentinel =
    request.start === undefined
      ? -Math.max(1, request.limit)
      : -(Math.floor(request.start / INTERVAL_MS[request.interval]) + 1_000_000);
  return { start: sentinel, end: sentinel };
};

/**
 * How far to over-read for calendar intervals before collapsing duplicates.
 *
 * The row query is `order by time desc limit N`, so deduplicating *after* the
 * slice cannot recover displaced history: production held 440 rows for a single
 * APP week, which meant a limit of 400 returned two hours of data instead of
 * 400 weeks. Reading a bounded multiple first lets the collapse below reach
 * real bars. The cap keeps a pathological series from unbounded reads.
 */
const PERIOD_OVERREAD_FACTOR = 8;
const PERIOD_OVERREAD_MAX = 20_000;

const isCalendarPeriod = (interval: Interval): interval is '1w' | '1M' =>
  interval === '1w' || interval === '1M';

const readRows = (db: Db, request: LakeCandlesRequest, limit: number): Promise<Candle[]> =>
  request.start !== undefined
    ? selectLatestCandlesInRange(
        db,
        request.venue,
        request.symbol,
        request.interval,
        request.start,
        request.end,
        limit,
      )
    : selectLatestCandles(db, request.venue, request.symbol, request.interval, request.end, limit);

/**
 * Read cached rows, collapsing stored calendar-period artifacts on the way out.
 *
 * Ingest canonicalizes these already, so in a healthy series this is a no-op.
 * Legacy Yahoo intraday artifacts are removed inside every database selector,
 * before pagination, where provenance is still available. This layer only needs
 * the bounded weekly/monthly over-read used by calendar-period collapse.
 */
const readCached = async (db: Db, request: LakeCandlesRequest): Promise<Candle[]> => {
  if (!isCalendarPeriod(request.interval)) return readRows(db, request, request.limit);

  const overRead = Math.min(request.limit * PERIOD_OVERREAD_FACTOR, PERIOD_OVERREAD_MAX);
  const rows = await readRows(db, request, overRead);
  const canonical = canonicalizePeriodCandles(rows, request.interval);

  if (canonical.length !== rows.length) {
    console.warn(
      `[market-data] collapsed ${rows.length - canonical.length} duplicate ` +
        `${request.interval} row(s) for ${request.venue}:${request.symbol} on read; ` +
        'stored history needs the period dedupe migration.',
    );
  }

  return canonical.slice(-request.limit);
};

/** Keep the established lake readable when only metadata refresh is unavailable. */
const readDegradedStockSnapshot = async (
  db: Db,
  request: LakeCandlesRequest,
  expectedEpoch?: number,
): Promise<LakeCandlesResult | undefined> => {
  request.signal?.throwIfAborted();
  if (request.venue !== 'stocks') return undefined;
  const adjustmentEpoch = await readableStockAdjustmentEpoch(db, request.symbol);
  if (
    adjustmentEpoch === undefined ||
    (expectedEpoch !== undefined && adjustmentEpoch !== expectedEpoch)
  )
    return undefined;
  const candles = await readCached(db, request);
  await assertStockAdjustmentEpoch(db, request.symbol, adjustmentEpoch);
  return { candles, source: 'db', refresh: 'degraded', adjustmentEpoch };
};

const waitForClaimedBootstrap = async (
  db: Db,
  request: LakeCandlesRequest,
  claim: FetchClaimIdentity,
  adjustmentEpoch?: number,
): Promise<void> => {
  const timeoutSignal = AbortSignal.timeout(config.liveTailFetchTimeoutMs);
  const waitSignal = request.signal
    ? AbortSignal.any([request.signal, timeoutSignal])
    : timeoutSignal;

  while (!waitSignal.aborted) {
    if ((await readCached(db, request)).length > 0) return;
    const completed = await Promise.all(
      (['yahoo', 'alpaca'] as const).map((provider) =>
        wasWindowFetchedRecently(
          db,
          request.venue,
          request.symbol,
          request.interval,
          provider,
          claim.start,
          claim.end,
          config.tailRefreshBucketMs,
          adjustmentEpoch,
        ),
      ),
    );
    if (completed.some(Boolean)) return;
    try {
      await delay(50, undefined, { signal: waitSignal });
    } catch {
      request.signal?.throwIfAborted();
      break;
    }
  }

  throw new Error(
    `Timed out waiting for the claimed bootstrap of ${request.symbol} ${request.interval}.`,
  );
};

const boundsOf = (candles: readonly Candle[]): CandleBounds => ({
  count: candles.length,
  minTime: candles.length === 0 ? null : candles[0].time,
  maxTime: candles.length === 0 ? null : candles[candles.length - 1].time,
});

/**
 * Cache-first candle read: serves whatever the lake holds, fetches the missing
 * head/tail from upstream (unless the same window was fetched inside the
 * cooldown), persists everything fetched, then re-reads and returns.
 *
 * Throws only when the cache is empty and every upstream fetch failed. Callers
 * fail closed rather than bypassing the persistence boundary.
 */
export const getLakeCandles = async (
  db: Db,
  request: LakeCandlesRequest,
  checkAdjustment: typeof ensureStockAdjustment = ensureStockAdjustment,
): Promise<LakeCandlesResult> => {
  request.signal?.throwIfAborted();
  let adjustmentEpoch: number | undefined;
  try {
    adjustmentEpoch = await checkAdjustment(db, request.venue, request.symbol, request.signal);
  } catch (error) {
    if (!(error instanceof StockAdjustmentPendingError)) throw error;
    const snapshot = await readDegradedStockSnapshot(db, request);
    if (snapshot === undefined) throw error;
    return snapshot;
  }
  const initial = await readCached(db, request);
  request.signal?.throwIfAborted();
  const fetches = planGapFill(boundsOf(initial), request, config.tailStaleCapMs);
  if (request.allowPartial && initial.length > 0 && fetches.length > 0) {
    if (adjustmentEpoch !== undefined) {
      await assertStockAdjustmentEpoch(db, request.symbol, adjustmentEpoch);
    }
    return {
      candles: initial,
      source: 'db',
      refresh: 'degraded',
      ...(adjustmentEpoch === undefined ? {} : { adjustmentEpoch }),
    };
  }
  const providerMode = getStockProviderMode(request.symbol, request.interval, request.end);

  let upserted = 0;
  let failed = 0;
  let degraded = false;
  if (fetches.length > 0) {
    const settled = await Promise.allSettled(
      fetches.map(async (range) => {
        request.signal?.throwIfAborted();
        // Once a series exists, every live correction for this symbol/timeframe
        // shares one stable claim regardless of a moving tail start or request
        // limit. An empty-series bootstrap stays range-specific: a small SSE
        // bootstrap must not suppress a simultaneous wider history request.
        const populatedTailCorrection = range.refreshTail === true && initial.length > 0;
        const bootstrapClaim = bootstrapClaimIdentity(request);
        const claimStart = populatedTailCorrection ? 0 : bootstrapClaim.start;
        const claimEnd = populatedTailCorrection ? 0 : bootstrapClaim.end;
        const claimProvider = 'yahoo';
        const tailBucketStart =
          Math.floor(Date.now() / config.tailRefreshBucketMs) * config.tailRefreshBucketMs;
        if (range.refreshTail && initial.length === 0) {
          // A zero-candle live response is only short-lived evidence, so a
          // following relay cycle can recover from a temporarily empty upstream.
          const recentlyCompleted = await Promise.all(
            (['yahoo', 'alpaca'] as const).map((provider) =>
              wasWindowFetchedRecently(
                db,
                request.venue,
                request.symbol,
                request.interval,
                provider,
                claimStart,
                claimEnd,
                config.tailRefreshBucketMs,
                adjustmentEpoch,
              ),
            ),
          );
          if (recentlyCompleted.some(Boolean)) return 0;
        }
        const tailClaimToken = range.refreshTail
          ? await claimFetchWindow(
              db,
              request.venue,
              request.symbol,
              request.interval,
              claimProvider,
              claimStart,
              claimEnd,
              tailBucketStart,
              config.tailRefreshLeaseMs,
              adjustmentEpoch,
            )
          : null;
        if (range.refreshTail && tailClaimToken === null) {
          if (initial.length === 0) {
            await waitForClaimedBootstrap(
              db,
              request,
              {
                start: claimStart,
                end: claimEnd,
              },
              adjustmentEpoch,
            );
          }
          return 0;
        }
        if (
          !range.refreshTail &&
          (await wasWindowFetchedRecently(
            db,
            request.venue,
            request.symbol,
            request.interval,
            providerMode,
            range.start,
            range.end,
            config.fetchWindowCooldownMs,
          ))
        ) {
          return 0;
        }

        try {
          request.signal?.throwIfAborted();
          const fetchTimeoutMs = range.refreshTail
            ? config.liveTailFetchTimeoutMs
            : config.fetchTimeoutMs;
          const fetchSignal = range.refreshTail
            ? AbortSignal.any(
                request.signal
                  ? [request.signal, AbortSignal.timeout(fetchTimeoutMs)]
                  : [AbortSignal.timeout(fetchTimeoutMs)],
              )
            : request.signal;
          const result = await fetchStockCandlesForPersistence(
            request.symbol,
            request.interval,
            range.start,
            range.end,
            request.limit,
            fetchTimeoutMs,
            fetchSignal,
          );
          if (result.degraded) degraded = true;
          await verifyFetchedStockAdjustment(
            db,
            request.venue,
            request.symbol,
            adjustmentEpoch,
            result,
            request.signal,
          );
          request.signal?.throwIfAborted();
          const candles = dedupeAndSort(
            filterValidProviderCandles(result.candles, {
              venue: request.venue,
              symbol: request.symbol,
              interval: request.interval,
              provider: result.providers.join('+'),
            }),
          );
          const rows = await upsertCandles(
            db,
            request.venue,
            request.symbol,
            request.interval,
            candles,
            adjustmentEpoch,
          );
          if (candles.length > 0) {
            await updateIngestionState(
              db,
              request.venue,
              request.symbol,
              request.interval,
              candles[0].time,
              candles[candles.length - 1].time,
              result.coverageStart,
              result.coverageEnd,
              INTERVAL_MS[request.interval],
              adjustmentEpoch,
            );
          }
          await Promise.all(
            result.providers.map((provider) => {
              const evidenceRangeStart = range.refreshTail ? claimStart : result.coverageStart;
              const evidenceRangeEnd = range.refreshTail ? claimEnd : result.coverageEnd;
              return tailClaimToken !== null && provider === claimProvider
                ? completeFetchWindowClaim(
                    db,
                    request.venue,
                    request.symbol,
                    request.interval,
                    provider,
                    claimStart,
                    claimEnd,
                    tailClaimToken,
                    tailBucketStart,
                    candles.length,
                    adjustmentEpoch,
                  )
                : logFetchWindow(
                    db,
                    request.venue,
                    request.symbol,
                    request.interval,
                    provider,
                    evidenceRangeStart,
                    evidenceRangeEnd,
                    candles.length,
                    adjustmentEpoch,
                  );
            }),
          );
          if (tailClaimToken !== null && !result.providers.includes(claimProvider)) {
            await releaseFetchWindowClaim(
              db,
              request.venue,
              request.symbol,
              request.interval,
              claimProvider,
              claimStart,
              claimEnd,
              tailClaimToken,
              tailBucketStart,
            );
          }
          return rows;
        } catch (error) {
          if (tailClaimToken !== null) {
            await releaseFetchWindowClaim(
              db,
              request.venue,
              request.symbol,
              request.interval,
              claimProvider,
              claimStart,
              claimEnd,
              tailClaimToken,
              tailBucketStart,
            );
          }
          throw error;
        }
      }),
    );

    request.signal?.throwIfAborted();
    for (const result of settled) {
      if (result.status === 'fulfilled') upserted += result.value;
      else {
        if (result.reason instanceof StockAdjustmentPendingError) {
          const snapshot = await readDegradedStockSnapshot(db, request, adjustmentEpoch);
          if (snapshot === undefined) throw result.reason;
          return snapshot;
        }
        failed += 1;
        console.warn(
          `[market-data] upstream fetch failed for ${request.venue}:${request.symbol} ${request.interval}:`,
          result.reason instanceof Error ? result.reason.message : result.reason,
        );
      }
    }
  }

  request.signal?.throwIfAborted();
  const finalCandles = fetches.length === 0 ? initial : await readCached(db, request);
  if (adjustmentEpoch !== undefined) {
    await assertStockAdjustmentEpoch(db, request.symbol, adjustmentEpoch);
  }
  request.signal?.throwIfAborted();
  if (finalCandles.length === 0 && failed === fetches.length && fetches.length > 0) {
    throw new Error(
      `No cached candles and upstream failed for ${request.symbol} ${request.interval}.`,
    );
  }
  return {
    candles: finalCandles,
    ...(adjustmentEpoch === undefined ? {} : { adjustmentEpoch }),
    source: upserted > 0 ? (initial.length === 0 ? 'upstream' : 'mixed') : 'db',
    refresh: !request.refreshTail ? 'not-requested' : failed > 0 || degraded ? 'degraded' : 'fresh',
  };
};
