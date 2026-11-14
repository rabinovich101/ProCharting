import {
  logFetchWindow,
  markHistoryStartVerified,
  selectRangeCandles,
  selectRangeSourcedCandles,
  updateFirstTradeTime,
  updateIngestionState,
  upsertCandlesDetailed,
  upsertCandlesInTransactionDetailed,
  type CandleUpsertResult,
  type Db,
  type DbQueryExecutor,
} from '../../market-data/src/db.ts';
import {
  canonicalPeriodOpen,
  INTERVAL_MS,
  type Interval,
} from '../../market-data/src/intervals.ts';
import { settledCandleBatchEndTime } from '../../market-data/src/candle-batch-settlement.ts';
import {
  ALPACA_SIP_DELAY_MS,
  clampStockHistoryStart,
  fetchStockCandlesForPersistence,
  YAHOO_MAX_REQUEST_SPAN_MS,
  type StockCandleFetchResult,
} from '../../market-data/src/upstream/stocks.ts';
import {
  dedupeAndSort,
  EXTENDED_HOURS_VENUE,
  tradingHoursForVenue,
  validateCandle,
  venueAllowsNonPositivePrices,
  type Candle,
  type SourcedCandle,
  type Venue,
} from '../../market-data/src/types.ts';

const DAY_MS = 86_400_000;
const AUDIT_HISTORY_BARS = 512;
const AUDIT_FETCH_LIMIT = 10_000;
const AUDIT_SAMPLE_LIMIT = 20;

/**
 * How far a provider close may sit from the stored close and still be the same price basis. A
 * split moves it by at least 1.5x; a bad print the SIP check clamps leaves open and close alone.
 */
const STORED_BASIS_TOLERANCE = 0.01;

export interface CandleAuditJob {
  venue: Venue;
  symbol: string;
  interval: Interval;
  mode: 'tail' | 'history';
  cursor: number | null;
}

export interface CandleAuditOptions {
  now: number;
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * Audits exactly this range instead of the job's planned window, for a check aimed at known
   * sessions (the lake consistency sweep's SIP daily outliers). Inclusive, epoch ms.
   */
  window?: { start: number; end: number };
  /**
   * Writes nothing when a provider close is off the stored close by more than 1%: a window this
   * small cannot rebase a series stored on an older price basis.
   */
  storedBasisOnly?: boolean;
}

export interface CandleAuditWindow {
  start: number;
  end: number;
  nextCursor: number | null;
  retentionStart: number;
}

export interface CandleAuditResult {
  status: 'healthy' | 'repaired' | 'unavailable' | 'unresolved';
  checked: number;
  missing: number;
  changed: number;
  remaining: number;
  nextCursor: number | null;
  details: Record<string, unknown>;
}

export interface CandleAuditIo {
  fetch: typeof fetchStockCandlesForPersistence;
  read: typeof selectRangeCandles;
  upsert: typeof upsertCandlesDetailed;
  captureRevision?: typeof captureCandleAuditRevision;
  persistAndRead?: typeof persistAuditedCandles;
  recordCoverage?: (
    db: Db,
    job: CandleAuditJob,
    batch: StockCandleFetchResult,
    candles: readonly SourcedCandle[],
  ) => Promise<void>;
  /**
   * Marks the series' first stored candle as the provider's first bar when it lies in
   * `previousWindow`, the window the history walk verified right before an empty one.
   */
  recordHistoryStart?: (
    db: Db,
    job: CandleAuditJob,
    previousWindow: { start: number; end: number },
  ) => Promise<void>;
}

export type CandleAuditPersistence =
  | { status: 'saved'; initial: Candle[]; final: Candle[]; persisted: CandleUpsertResult }
  | { status: 'concurrent-change' };

/** Capture before provider IO so a delayed response cannot overwrite a newer ingestion. */
export const captureCandleAuditRevision = async (
  db: DbQueryExecutor,
  job: CandleAuditJob,
): Promise<string> => {
  const result = await db.query<{ revision: string }>(
    `select revision::text from public.market_series_revisions
     where venue = $1 and symbol = $2 and interval = $3`,
    [job.venue, job.symbol, job.interval],
  );
  return result.rows[0]?.revision ?? '0';
};

/**
 * The series revision trigger participates in this serializable transaction. A
 * concurrent writer either changes the observed revision or causes serialization
 * failure, rolling back the entire canonical write, including moved period keys.
 * No transaction or lock is held while fetching from a provider.
 */
export const persistAuditedCandles = async (
  db: Pick<Db, 'connect'>,
  job: CandleAuditJob,
  window: CandleAuditWindow,
  candles: readonly SourcedCandle[],
  expectedRevision: string,
  signal?: AbortSignal,
): Promise<CandleAuditPersistence> => {
  const client = await db.connect();
  let discardClient = false;
  try {
    signal?.throwIfAborted();
    await client.query('begin isolation level serializable');
    // Rounded float8 text can hide genuine differences or invent mismatches. Keep
    // both verification reads exact without changing storage or other sessions.
    await client.query(
      "set local lock_timeout = '5s'; set local statement_timeout = '15s'; set local extra_float_digits = 3",
    );
    if ((await captureCandleAuditRevision(client, job)) !== expectedRevision) {
      await client.query('rollback');
      return { status: 'concurrent-change' };
    }
    const initial = await selectRangeSourcedCandles(
      client,
      job.venue,
      job.symbol,
      job.interval,
      window.start,
      window.end,
    );
    signal?.throwIfAborted();
    const persisted = await upsertCandlesInTransactionDetailed(
      client,
      job.venue,
      job.symbol,
      job.interval,
      candles,
    );
    const final = await selectRangeSourcedCandles(
      client,
      job.venue,
      job.symbol,
      job.interval,
      window.start,
      window.end,
    );
    signal?.throwIfAborted();
    await client.query('commit');
    return { status: 'saved', initial, final, persisted };
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    signal?.throwIfAborted();
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error.code === '40001' || error.code === '40P01')
    ) {
      return { status: 'concurrent-change' };
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
};

/**
 * The job and options that audit exactly one settled stock daily session, keyed at its open. A tail
 * job, because the result advances no history cursor. Stored basis only: after a split the
 * provider serves the session on today's basis while its stored neighbours keep the old one, and
 * writing it put DHY 2026-04-30 at 17.6 between sessions of 1.76 (2026-10-19).
 */
export const stockDailySessionAudit = (
  symbol: string,
  time: number,
): { job: CandleAuditJob; options: Pick<CandleAuditOptions, 'window' | 'storedBasisOnly'> } => ({
  job: { venue: 'stocks', symbol, interval: '1d', mode: 'tail', cursor: null },
  options: { window: { start: time, end: time }, storedBasisOnly: true },
});

/** How far one audit window reaches back; history mode walks back one span per step. */
const auditWindowSpanMs = (job: Pick<CandleAuditJob, 'interval' | 'mode'>): number => {
  const intervalMs = INTERVAL_MS[job.interval];
  const calendarPadding =
    job.interval === '1d' ? 1.6 : job.interval === '1w' || job.interval === '1M' ? 1.1 : 6;
  const requestedSpan =
    job.mode === 'tail'
      ? Math.max(8 * DAY_MS, 4 * intervalMs)
      : Math.ceil(AUDIT_HISTORY_BARS * intervalMs * calendarPadding);
  // Yahoo's one-minute request limit applies even when SIP is also configured:
  // a provider fallback must remain a valid, bounded request.
  return Math.min(
    requestedSpan,
    (AUDIT_FETCH_LIMIT - 1) * intervalMs,
    YAHOO_MAX_REQUEST_SPAN_MS[job.interval] ?? Number.MAX_SAFE_INTEGER,
  );
};

/** Window sizes limit both provider work and memory, including 24-hour FX sessions. */
export const planCandleAuditWindow = (job: CandleAuditJob, now: number): CandleAuditWindow => {
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid audit observation time.');
  if (job.cursor !== null && (!Number.isSafeInteger(job.cursor) || job.cursor <= 0)) {
    throw new Error('Invalid candle audit cursor.');
  }
  const retentionStart = Math.max(
    1,
    clampStockHistoryStart(job.symbol, job.interval, 1, now, tradingHoursForVenue(job.venue)),
  );
  const span = auditWindowSpanMs(job);
  const cursor = job.mode === 'history' ? job.cursor : null;
  const end = cursor !== null && cursor >= retentionStart ? Math.min(cursor, now) : now;
  const start = Math.max(retentionStart, end - span);
  return {
    start,
    end,
    nextCursor: job.mode === 'history' && start > retentionStart ? start - 1 : null,
    retentionStart,
  };
};

/**
 * Whether a 1w/1M key is the period forming at `now` -- the same test the lake's
 * merge uses. An exchange east of UTC keys its period at its own midnight, the
 * last UTC day of the previous UTC period (Sunday 23:00 UTC for London under BST),
 * so outside the US-only stocks venue the key plus one day names the UTC period
 * the exchange period overlaps. London-zone periods folded into the previous UTC
 * period's key (April on 1M, the first BST week on 1W) still read as settled.
 */
const isFormingPeriodKey = (
  time: number,
  interval: '1w' | '1M',
  now: number,
  venue: Venue,
): boolean => {
  const current = canonicalPeriodOpen(now, interval);
  return (
    canonicalPeriodOpen(time, interval) === current ||
    (venue !== 'stocks' && canonicalPeriodOpen(time + DAY_MS, interval) === current)
  );
};

const hasSameCandleValues = (left: Candle, right: Candle): boolean =>
  left.open === right.open &&
  left.high === right.high &&
  left.low === right.low &&
  left.close === right.close &&
  left.volume === right.volume;

/**
 * The lake merges a forming Yahoo 1w/1M bar instead of replacing it
 * (`upsertCandlesWithExecutor` in market-data): high and volume keep the larger
 * value, low the smaller, open and close take the provider's. A stored bar that
 * already holds the provider's extremes is that merge's result, so exact equality
 * would report a landed repair as unresolved on every attempt until the period
 * rolls over. The test is one-sided: a stored bar narrower than the provider's is
 * still a defect.
 *
 * A Yahoo row restating a stored Yahoo row of a US stock's intraday interval keeps
 * the larger volume the same way, because Yahoo re-serves the NYSE/Arca minute fifteen
 * minutes back with volume 0 all session; its extended-hours series too, whose pre- and
 * post-market rows Yahoo serves at volume 0. Its prices must still match exactly, and a
 * stored SIP row is compared exactly: the upsert's rank keeps it whole.
 *
 * A stored SIP daily row whose extremes are narrower than the provider's, with the same open,
 * close and volume, is one the extreme check clamped, fetched now without that check. The upsert
 * keeps it (`unclampedSipDaily` in market-data's db.ts), so it holds the provider's bar too.
 */
const holdsMergedCandle =
  (interval: Interval, now: number, venue: Venue) =>
  (provider: SourcedCandle, stored: Candle & { sourceProvider?: string }): boolean =>
    hasSameCandleValues(provider, stored) ||
    ((interval === '1w' || interval === '1M') &&
      provider.sourceProvider === 'yahoo' &&
      isFormingPeriodKey(provider.time, interval, now, venue) &&
      stored.open === provider.open &&
      stored.close === provider.close &&
      stored.high >= provider.high &&
      stored.low <= provider.low &&
      stored.volume >= provider.volume) ||
    ((venue === 'stocks' || venue === EXTENDED_HOURS_VENUE) &&
      interval !== '1d' &&
      interval !== '1w' &&
      interval !== '1M' &&
      provider.sourceProvider === 'yahoo' &&
      stored.sourceProvider === 'yahoo' &&
      stored.open === provider.open &&
      stored.high === provider.high &&
      stored.low === provider.low &&
      stored.close === provider.close &&
      stored.volume >= provider.volume) ||
    (interval === '1d' &&
      provider.sourceProvider === 'alpaca_sip' &&
      stored.sourceProvider === 'alpaca_sip' &&
      stored.open === provider.open &&
      stored.close === provider.close &&
      stored.volume === provider.volume &&
      stored.low >= provider.low &&
      stored.high <= provider.high);

const compareCandles = <T extends Candle>(
  expected: readonly T[],
  stored: readonly Candle[],
  isSame: (expected: T, stored: Candle) => boolean = hasSameCandleValues,
): {
  missing: number[];
  revised: number[];
  remaining: number;
} => {
  const storedByTime = new Map(stored.map((candle) => [candle.time, candle]));
  const missing: number[] = [];
  const revised: number[] = [];
  for (const candle of expected) {
    const persisted = storedByTime.get(candle.time);
    if (!persisted) missing.push(candle.time);
    else if (!isSame(candle, persisted)) revised.push(candle.time);
  }
  return { missing, revised, remaining: missing.length + revised.length };
};

export const defaultCandleAuditIo: CandleAuditIo = {
  fetch: fetchStockCandlesForPersistence,
  read: selectRangeSourcedCandles,
  upsert: upsertCandlesDetailed,
  captureRevision: captureCandleAuditRevision,
  persistAndRead: persistAuditedCandles,
  recordCoverage: async (db, job, batch, candles) => {
    await updateIngestionState(
      db,
      job.venue,
      job.symbol,
      job.interval,
      candles[0].time,
      candles[candles.length - 1].time,
      batch.coverageStart,
      batch.coverageEnd,
      INTERVAL_MS[job.interval],
    );
    if (batch.firstTradeTime !== undefined) {
      await updateFirstTradeTime(db, job.venue, job.symbol, job.interval, batch.firstTradeTime);
    }
    await Promise.all(
      batch.providers.map((provider) =>
        logFetchWindow(
          db,
          job.venue,
          job.symbol,
          job.interval,
          provider,
          batch.coverageStart,
          batch.coverageEnd,
          candles.length,
        ),
      ),
    );
  },
  recordHistoryStart: (db, job, previousWindow) =>
    markHistoryStartVerified(
      db,
      job.venue,
      job.symbol,
      job.interval,
      previousWindow.start,
      previousWindow.end,
    ),
};

/**
 * Compares actual provider candles with canonical storage, repairs through the
 * ordinary provenance/settlement path, then proves each repair by reading again.
 * Only explicit provider coverage can verify empty history. Absent timestamps
 * are not invented from a calendar grid, and provider absence never deletes rows.
 */
export const auditCandleSeries = async (
  db: Db,
  job: CandleAuditJob,
  options: CandleAuditOptions,
  io: CandleAuditIo = defaultCandleAuditIo,
): Promise<CandleAuditResult> => {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error('Invalid candle audit timeout.');
  }
  options.signal?.throwIfAborted();
  const window: CandleAuditWindow = options.window
    ? { ...options.window, nextCursor: job.cursor, retentionStart: options.window.start }
    : planCandleAuditWindow(job, options.now);
  if ((io.captureRevision === undefined) !== (io.persistAndRead === undefined)) {
    throw new Error('Candle audit persistence requires revision capture and transactional writes.');
  }
  const expectedRevision = await io.captureRevision?.(db, job);
  const details: Record<string, unknown> = {
    start: window.start,
    end: window.end,
    retentionStart: window.retentionStart,
    historyCycleCompleted: job.mode === 'history' && window.nextCursor === null,
  };
  const base = { checked: 0, missing: 0, changed: 0, remaining: 0, nextCursor: window.nextCursor };
  let batch: StockCandleFetchResult;
  try {
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    batch = await io.fetch(
      job.symbol,
      job.interval,
      window.start,
      window.end,
      AUDIT_FETCH_LIMIT,
      options.timeoutMs,
      signal,
      { allowNonPositivePrices: venueAllowsNonPositivePrices(job.venue) },
      tradingHoursForVenue(job.venue),
    );
    signal.throwIfAborted();
  } catch (error) {
    options.signal?.throwIfAborted();
    return {
      ...base,
      status: 'unavailable',
      // Retry the failed historical window; a transport failure is not an audit.
      nextCursor: job.cursor,
      details: {
        ...details,
        historyCycleCompleted: false,
        reason: 'provider-error',
        errorCategory:
          error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
            ? 'timeout'
            : 'request-failed',
      },
    };
  }
  options.signal?.throwIfAborted();
  // An extended-hours bar is settled once SIP serves it, its interval plus SIP's delay after it
  // opens. Until then the live path stores Yahoo's forming bar, which the next poll revises.
  const settledThrough =
    job.venue === 'stocks' || job.venue === 'indices'
      ? settledCandleBatchEndTime(job.interval, options.now, options.now)
      : job.venue === EXTENDED_HOURS_VENUE
        ? options.now - INTERVAL_MS[job.interval] - ALPACA_SIP_DELAY_MS
        : options.now - INTERVAL_MS[job.interval];
  const inWindow = batch.candles.filter(
    (candle) => candle.time >= window.start && candle.time <= window.end,
  );
  // A US stock's daily row for a session that has not settled belongs to the live path: it is
  // neither compared nor written here. Stored, it would keep this moment's prices until the nightly
  // sweep replaces it, and /scanner folds its delayed session bar only onto a series without that
  // session (`sessionBarFoldsOver` in packages/scanner-core). Indices take no session bar, and the
  // New York cutoff would hold back an eastern index's settled day.
  const isUnsettledStockSession = (candle: Candle): boolean =>
    job.venue === 'stocks' && job.interval === '1d' && candle.time > settledThrough;
  const unsettled = inWindow.filter(isUnsettledStockSession);
  const inRange = inWindow.filter((candle) => !isUnsettledStockSession(candle));
  const valid = inRange.filter(
    (candle) =>
      validateCandle(candle, {
        allowNonPositivePrices: venueAllowsNonPositivePrices(job.venue),
      }) === null,
  );
  const candles = dedupeAndSort(valid);
  Object.assign(details, {
    providers: batch.providers,
    providerCoverageStart: batch.coverageStart,
    providerCoverageEnd: batch.coverageEnd,
    providerDegraded: batch.degraded,
    invalid: inRange.length - valid.length,
    unsettledSkipped: unsettled.length,
  });
  // SIP daily extremes Yahoo does not reach. Refuted ones arrive already clamped and are
  // repaired by the comparison below like any revision; the rest are kept as SIP sent them
  // and only reported, because no second independent source settles them.
  const disputes = (batch.disputes ?? []).filter(
    (dispute) => dispute.time >= window.start && dispute.time <= window.end,
  );
  if (disputes.length > 0) {
    details.sipDailyDisputes = {
      refuted: disputes.filter((dispute) => dispute.verdict === 'refuted').length,
      confirmed: disputes.filter((dispute) => dispute.verdict === 'confirmed').length,
      unverifiable: disputes.filter((dispute) => dispute.verdict === 'unverifiable').length,
      withheld: disputes.filter((dispute) => dispute.verdict === 'withheld').length,
      samples: disputes.slice(0, AUDIT_SAMPLE_LIMIT),
    };
  }
  const incompleteCoverage =
    !Number.isFinite(batch.coverageStart) ||
    !Number.isFinite(batch.coverageEnd) ||
    batch.coverageStart > window.start ||
    batch.coverageEnd < window.end;
  details.incompleteCoverage = incompleteCoverage;
  if (options.storedBasisOnly && candles.length > 0) {
    const stored = new Map(
      (await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end)).map(
        (candle) => [candle.time, candle],
      ),
    );
    const offBasisTimes = candles
      .filter((candle) => {
        const row = stored.get(candle.time);
        return row !== undefined && Math.abs(candle.close / row.close - 1) > STORED_BASIS_TOLERANCE;
      })
      .map((candle) => candle.time);
    if (offBasisTimes.length > 0) {
      return {
        ...base,
        status: 'unresolved',
        nextCursor: job.cursor,
        details: {
          ...details,
          historyCycleCompleted: false,
          reason: 'off-stored-basis',
          offBasisTimes: offBasisTimes.slice(0, AUDIT_SAMPLE_LIMIT),
        },
      };
    }
  }
  if (candles.length === 0) {
    if (
      job.mode === 'history' &&
      batch.candles.length === 0 &&
      !batch.degraded &&
      !incompleteCoverage
    ) {
      const stored = await io.read(
        db,
        job.venue,
        job.symbol,
        job.interval,
        window.start,
        window.end,
      );
      if (stored.length === 0) {
        // The walk verified the window above this one on its previous step, so a series whose first
        // stored candle lies there starts at the provider's first bar. Only a daily window (819
        // days) is long enough to rule out a trading halt; an aimed window is not part of the walk.
        if (job.interval === '1d' && !options.window) {
          await io.recordHistoryStart?.(db, job, {
            start: window.end + 1,
            end: window.end + 1 + auditWindowSpanMs(job),
          });
        }
        return {
          ...base,
          status: 'healthy',
          details: { ...details, providerEmpty: true, reason: 'verified-empty-history' },
        };
      }
      return {
        ...base,
        status: 'unresolved',
        nextCursor: job.cursor,
        details: {
          ...details,
          historyCycleCompleted: false,
          providerEmpty: true,
          reason: 'provider-empty-for-stored-history',
          storedCount: stored.length,
        },
      };
    }
    // Every row the provider sent is an unsettled session (a listing's first day, or a thin name
    // Yahoo serves as one row at its last print): nothing to judge yet, and no provider failure.
    if (unsettled.length > 0 && inRange.length === 0) {
      return {
        ...base,
        status: batch.degraded || incompleteCoverage ? 'unresolved' : 'healthy',
        nextCursor: job.cursor,
        details: { ...details, historyCycleCompleted: false, reason: 'only-unsettled-candles' },
      };
    }
    return {
      ...base,
      status: 'unavailable',
      nextCursor: job.cursor,
      details: { ...details, historyCycleCompleted: false, reason: 'no-provider-candles' },
    };
  }
  let initial: Candle[];
  let final: Candle[];
  let persisted: CandleUpsertResult;
  if (io.persistAndRead && expectedRevision !== undefined) {
    const reconciliation = await io.persistAndRead(
      db,
      job,
      window,
      candles,
      expectedRevision,
      options.signal,
    );
    if (reconciliation.status === 'concurrent-change') {
      return {
        ...base,
        status: 'unresolved',
        checked: candles.length,
        nextCursor: job.cursor,
        details: { ...details, historyCycleCompleted: false, reason: 'concurrent-change' },
      };
    }
    ({ initial, final, persisted } = reconciliation);
  } else {
    initial = await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end);
    options.signal?.throwIfAborted();
    persisted = await io.upsert(db, job.venue, job.symbol, job.interval, candles);
    final = await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end);
  }
  // Both reads use the merge's rule, so a stored forming bar that already holds the
  // provider's extremes is neither a defect nor an unresolved repair.
  const isSameCandle = holdsMergedCandle(job.interval, options.now, job.venue);
  const before = compareCandles(candles, initial, isSameCandle);
  const revisedTimes = new Set(before.revised);
  const expectedLiveUpdates =
    job.mode === 'tail'
      ? candles.filter(
          (candle) =>
            candle.sourceProvider === 'yahoo' &&
            (job.interval === '1w' || job.interval === '1M'
              ? job.venue !== 'stocks' && job.venue !== 'indices'
                ? isFormingPeriodKey(candle.time, job.interval, options.now, job.venue)
                : candle.time > settledThrough ||
                  // An eastern index's anchor sits before the New York cutoff.
                  (canonicalPeriodOpen(candle.time, job.interval) !==
                    canonicalPeriodOpen(options.now, job.interval) &&
                    isFormingPeriodKey(candle.time, job.interval, options.now, job.venue))
              : candle.time > settledThrough) &&
            revisedTimes.has(candle.time),
        ).length
      : 0;
  const defectCount = before.remaining - expectedLiveUpdates;
  const after = compareCandles(candles, final, isSameCandle);
  const isUnresolved =
    after.remaining > 0 || batch.degraded || valid.length !== inRange.length || incompleteCoverage;
  // The receipt ends before the first skipped session, so a gap-fill that needs it still fetches.
  if (!isUnresolved) {
    await io.recordCoverage?.(
      db,
      job,
      unsettled.length > 0
        ? { ...batch, coverageEnd: Math.min(...unsettled.map((candle) => candle.time)) - 1 }
        : batch,
      candles,
    );
  }
  return {
    status: isUnresolved ? 'unresolved' : defectCount > 0 ? 'repaired' : 'healthy',
    checked: candles.length,
    missing: before.missing.length,
    changed: persisted.changed,
    remaining: after.remaining,
    nextCursor: isUnresolved ? job.cursor : window.nextCursor,
    details: {
      ...details,
      historyCycleCompleted: !isUnresolved && job.mode === 'history' && window.nextCursor === null,
      revised: before.revised.length,
      expectedLiveUpdates,
      defectCount,
      rejected: persisted.rejected,
      incompleteCoverage,
      missingTimes: before.missing.slice(0, AUDIT_SAMPLE_LIMIT),
      revisedTimes: before.revised.slice(0, AUDIT_SAMPLE_LIMIT),
      unresolvedTimes: [...after.missing, ...after.revised].slice(0, AUDIT_SAMPLE_LIMIT),
      latestProviderTime: candles[candles.length - 1].time,
      latestProviderClose: candles[candles.length - 1].close,
      latestStoredTime: final.at(-1)?.time ?? null,
      latestStoredClose: final.at(-1)?.close ?? null,
    },
  };
};
