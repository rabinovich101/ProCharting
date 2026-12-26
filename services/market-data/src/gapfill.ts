import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import {
  claimFetchWindow,
  completeFetchWindowClaim,
  hasCandleAfter,
  isFetchWindowClaimHeld,
  logFetchWindow,
  releaseFetchWindowClaim,
  selectLatestCandles,
  selectLatestCandlesInRange,
  updateIngestionState,
  upsertCandles,
  wasWindowFetchedRecently,
  wasWindowFetchedRecentlyWithBars,
  type CandleBounds,
  type Db,
} from './db.ts';
import { INTERVAL_MS, type Interval } from './intervals.ts';
import { levelContestedSessions } from './intraday-level.ts';
import { omitPreListingDays } from './pre-listing.ts';
import {
  ALPACA_SIP_DELAY_MS,
  canonicalizePeriodCandles,
  fetchStockCandlesForPersistence,
  getStockProviderMode,
} from './upstream/stocks.ts';
import {
  dedupeAndSort,
  filterValidProviderCandles,
  tradingHoursForVenue,
  venueAllowsNonPositivePrices,
  type Candle,
  type Venue,
} from './types.ts';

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

/** Whether a read's newest cached row is older than its window end by a stale interval. */
export const isTailStale = (
  maxTime: number,
  request: GapRequest,
  tailStaleCapMs: number,
): boolean => maxTime < request.end - Math.min(INTERVAL_MS[request.interval], tailStaleCapMs);

/**
 * Decides which ranges must be fetched upstream before re-reading the cache.
 * Coverage is boundary-based (head/tail) only — interior gaps are normal for
 * stocks (weekends, holidays) and must not trigger refetches.
 *
 * `hasLaterCandle`: the series stores a candle after `request.end`, as it does for every history
 * page a chart requests (the page ends 1 ms before the first bar the chart holds).
 */
export const planGapFill = (
  bounds: CandleBounds,
  request: GapRequest,
  tailStaleCapMs: number,
  hasLaterCandle = false,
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
  if (request.refreshTail) {
    fetches.push({
      start: tailCorrectionStart(request.interval, bounds.maxTime),
      end: request.end,
      refreshTail: true,
    });
  } else if (isTailStale(bounds.maxTime, request, tailStaleCapMs)) {
    // The newest row of a page the series continues past is settled history, not a tail: only
    // keys after it can be missing. Fetched with it, the provider's one session replaced a stored
    // one whatever price basis the series is on. SUPN on 2026-12-21, after the ticker passed to
    // another company: every 120-bar chart page left one of its bars among the previous
    // company's.
    fetches.push({ start: bounds.maxTime + (hasLaterCandle ? 1 : 0), end: request.end });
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
  /**
   * `fresh-unverified` is a live tail refresh whose upstream answered and held no
   * bars at all. It is deliberately not `degraded`: nothing failed, and the rows
   * already held are still the complete authoritative series -- a delisted symbol
   * answers this way forever and its chart is correct. It is equally not `fresh`,
   * because no evidence of the current tail was ever seen.
   *
   * `deferred` is the different, far more common thing it used to be confused with:
   * this request did no upstream work because a concurrent one owns the tail-refresh
   * claim, or had just completed the same bucket. That says nothing about the tail
   * either way. Separating the two is what makes `fresh-unverified` actionable:
   * `tailRefreshBucketMs` is capped at 10s and the chart's SSE relay polls on exactly
   * that period, so for any charted symbol an ordinary `/api/stocks` read routinely
   * loses the claim -- and used to be scored identically to a genuinely dark upstream.
   */
  refresh: 'not-requested' | 'fresh' | 'fresh-unverified' | 'deferred' | 'degraded';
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

const waitForClaimedBootstrap = async (
  db: Db,
  request: LakeCandlesRequest,
  claim: FetchClaimIdentity,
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

/**
 * Waits for the request that holds a populated series' tail claim to finish.
 *
 * A loser used to re-read the database at once, before the owner had written anything,
 * and so answered with the very tail the owner was replacing -- during a session, the
 * previous day's daily bar, scored `deferred` and served as confirmed. The chart opens a
 * stock with an HTTP read and an SSE poll moments apart, so one of them routinely lost that
 * way and painted the previous close before the other painted the current price.
 * Waiting makes a deferred read as current as the refresh it deferred to. An owner that
 * fails releases the claim, and a wait that times out, like one whose owner released,
 * serves the stored rows exactly as before.
 */
const waitForClaimedTailRefresh = async (
  db: Db,
  request: LakeCandlesRequest,
  claim: FetchClaimIdentity,
): Promise<void> => {
  const timeoutSignal = AbortSignal.timeout(config.liveTailFetchTimeoutMs);
  const waitSignal = request.signal
    ? AbortSignal.any([request.signal, timeoutSignal])
    : timeoutSignal;

  while (!waitSignal.aborted) {
    const held = await isFetchWindowClaimHeld(
      db,
      request.venue,
      request.symbol,
      request.interval,
      'yahoo',
      claim.start,
      claim.end,
    );
    if (!held) return;
    try {
      await delay(50, undefined, { signal: waitSignal });
    } catch {
      break;
    }
  }
  request.signal?.throwIfAborted();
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
): Promise<LakeCandlesResult> => {
  request.signal?.throwIfAborted();
  const initial = await readCached(db, request);
  request.signal?.throwIfAborted();
  const bounds = boundsOf(initial);
  const hasLaterCandle =
    !request.refreshTail &&
    bounds.maxTime !== null &&
    isTailStale(bounds.maxTime, request, config.tailStaleCapMs) &&
    (await hasCandleAfter(db, request.venue, request.symbol, request.interval, request.end));
  request.signal?.throwIfAborted();
  const fetches = planGapFill(bounds, request, config.tailStaleCapMs, hasLaterCandle);
  if (request.allowPartial && initial.length > 0 && fetches.length > 0) {
    return { candles: initial, source: 'db', refresh: 'degraded' };
  }
  const providerMode = getStockProviderMode(request.symbol, request.interval, request.end);

  let upserted = 0;
  let failed = 0;
  let degraded = false;
  // `failed` and `degraded` only ever observe a leg that threw. A fulfilled leg can
  // still return zero rows -- Yahoo answers an empty chart for a symbol that no longer
  // trades -- and a leg that loses the tail claim returns before any upstream call is
  // made at all. Neither is a failure, so count what the live leg actually brought back.
  let tailRows = 0;
  // ...and record the deferral separately, because those two zero-row cases are not the
  // same fact. Only an upstream that answered and held nothing is evidence about the
  // tail; a leg that never called upstream is evidence about contention.
  let tailDeferred = false;
  // Live-tail keys the provider sent but the persistence boundary rejected, newer than every
  // valid row it sent.
  const rejectedTailTimes: number[] = [];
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
              ),
            ),
          );
          if (recentlyCompleted.some(Boolean)) {
            tailDeferred = true;
            return 0;
          }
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
            )
          : null;
        if (range.refreshTail && tailClaimToken === null) {
          if (initial.length === 0) {
            await waitForClaimedBootstrap(db, request, {
              start: claimStart,
              end: claimEnd,
            });
          } else {
            await waitForClaimedTailRefresh(db, request, {
              start: claimStart,
              end: claimEnd,
            });
          }
          tailDeferred = true;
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
          const fetched = await fetchStockCandlesForPersistence(
            request.symbol,
            request.interval,
            range.start,
            range.end,
            request.limit,
            fetchTimeoutMs,
            fetchSignal,
            { allowNonPositivePrices: venueAllowsNonPositivePrices(request.venue) },
            tradingHoursForVenue(request.venue),
          );
          const result = await omitPreListingDays(
            db,
            request.symbol,
            await levelContestedSessions(db, request.symbol, fetched),
          );
          if (result.degraded) degraded = true;
          request.signal?.throwIfAborted();
          const candles = dedupeAndSort(
            filterValidProviderCandles(result.candles, {
              venue: request.venue,
              symbol: request.symbol,
              interval: request.interval,
              provider: result.providers.join('+'),
            }),
          );
          if (range.refreshTail === true) {
            const newestValid = candles.at(-1)?.time ?? -Infinity;
            for (const candle of result.candles) {
              if (candle.time > newestValid) rejectedTailTimes.push(candle.time);
            }
            // Count the provider's own rows, never `upserted`: an unchanged restatement
            // is a real answer that reports zero affected rows.
            tailRows += candles.length;
            if (candles.length === 0 && initial.length > 0) {
              console.warn(
                `[market-data] live tail refresh obtained no bars for ${request.venue}:` +
                  `${request.symbol} ${request.interval} from ${result.providers.join('+')}; ` +
                  'serving the stored series unchanged.',
              );
            }
          }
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
              candles[0].time,
              candles[candles.length - 1].time,
              result.coverageStart,
              result.coverageEnd,
              INTERVAL_MS[request.interval],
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
  request.signal?.throwIfAborted();
  // A rejected newest row the lake does not hold leaves the tail a bar or a period short of the
  // quote (CMI's 1W on 2026-10-19): not fresh. One it holds from an earlier valid write is
  // already served; while that bar is forming, its own recovery reports any failure.
  const storedTimes = new Set(finalCandles.map((candle) => candle.time));
  if (rejectedTailTimes.some((time) => !storedTimes.has(time))) degraded = true;
  if (finalCandles.length === 0 && failed === fetches.length && fetches.length > 0) {
    throw new Error(
      `No cached candles and upstream failed for ${request.symbol} ${request.interval}.`,
    );
  }
  // A deferred read called no upstream, so on its own it says nothing about the tail. But
  // the claim it lost is shared: whichever replica holds it completes the same
  // `market_fetch_windows` row with the bars it obtained, and that row is the one fact every
  // replica can read. Poll phases are stable, so with two relays charting one series the
  // same one loses the claim on every bucket -- without this lookup its viewers would never
  // learn that upstream had gone dark, because they never observe the empty answer. A
  // deferral over a series nobody has obtained a bar for in three buckets is therefore
  // reported as unverified. Bars, not completions: the outage completes the bucket too,
  // with zero rows. An empty-series bootstrap keeps `deferred` -- there is no stored tail
  // to be behind on -- and the identity is the populated series' stable claim, (0, 0).
  const tailReceiptWindowMs = 3 * config.tailRefreshBucketMs;
  const tailVouched =
    request.refreshTail &&
    tailDeferred &&
    failed === 0 &&
    !degraded &&
    tailRows === 0 &&
    initial.length > 0
      ? await wasWindowFetchedRecentlyWithBars(
          db,
          request.venue,
          request.symbol,
          request.interval,
          'yahoo',
          0,
          0,
          tailReceiptWindowMs,
        )
      : true;
  request.signal?.throwIfAborted();
  return {
    candles: finalCandles,
    source: upserted > 0 ? (initial.length === 0 ? 'upstream' : 'mixed') : 'db',
    refresh: !request.refreshTail
      ? 'not-requested'
      : failed > 0 || degraded
        ? 'degraded'
        : tailRows > 0
          ? 'fresh'
          : // A deferral outranks the empty-upstream reading: if any live leg skipped its
            // upstream call, this request never had the chance to observe the tail, and
            // claiming otherwise is what made the signal useless -- unless the shared
            // receipt says nobody else observed it either.
            tailDeferred && tailVouched
            ? 'deferred'
            : 'fresh-unverified',
  };
};
