import { setTimeout as delay } from 'node:timers/promises';
import {
  lockPeriodSeries,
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
  exchangeDayStart,
  INTERVAL_MS,
  type Interval,
} from '../../market-data/src/intervals.ts';
import { settledCandleBatchEndTime } from '../../market-data/src/candle-batch-settlement.ts';
import { levelContestedSessions } from '../../market-data/src/intraday-level.ts';
import { omitPreListingDays } from '../../market-data/src/pre-listing.ts';
import {
  ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
  ALPACA_SIP_DELAY_MS,
  clampStockHistoryStart,
  clampYahooHistoryStart,
  fetchSessionOpens,
  fetchStockCandlesForPersistence,
  findSplitLeftDays,
  hasAlpacaIntradayAccess,
  hasInventedYahooSplit,
  YAHOO_MAX_REQUEST_SPAN_MS,
  selectProvenDays,
  type StockCandleFetchResult,
  type UnservedSipDay,
} from '../../market-data/src/upstream/stocks.ts';
import { isSamePriceBasis, isSplitFactor } from '../../market-data/src/upstream/sip-basis.ts';
import { findLeftBehindPeriods, isSamePriceBar, type LeftBehindPeriods } from './period-basis.ts';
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
 * The longest history window of an intraday series Alpaca serves. `1h` to `12h` bars are built from
 * half-hour ones, and Alpaca sends about 400 of a liquid stock's per page: a year of AAPL took 22 pages
 * and 7 of an audit's 12 seconds (2026-12-23). In production windows of 512 days (`4h`) to 1,536 (`12h`)
 * ran into that timeout.
 */
const LONGEST_SIP_WINDOW_MS = 200 * DAY_MS;

/**
 * A window is planned before its requests go out, and what Yahoo keeps moves on with the clock: by up to
 * 0.6 seconds in production (2026-12-22). A window that starts right at that edge reads as incomplete.
 */
const YAHOO_RETENTION_MARGIN_MS = 3_600_000;

/**
 * How far a provider close may sit from the stored close and still be the same price basis. A
 * split moves it by at least 1.5x; a bad print the SIP check clamps leaves open and close alone.
 */
const STORED_BASIS_TOLERANCE = 0.01;

/**
 * A history window may pass with invalid provider rows only while they are at most this share of
 * its settled rows. The highest share among the walks they stopped on 2026-11-15 was 0.29; a
 * parser or validation regression would invalidate most rows and must still stop the walk.
 */
const MAX_INVALID_SHARE = 0.5;

/**
 * A history window whose only provider rows are invalid counts as empty when it holds at most this
 * many (listing-day placeholders: one or two on 2026-11-15).
 */
const MAX_INVALID_ONLY_ROWS = 5;

/**
 * Immediate re-asks of a window the provider answers empty while the lake stores rows there. A
 * glitch clears within them; a provider gap (Yahoo serves LEG and AVB only from 2026-07-17) does
 * not, and the walk then steps past the window without verifying it.
 */
const STORED_HISTORY_RETRIES = 2;

/** Immediate retries of a serialization failure, which PostgreSQL leaves to the application. */
const SERIALIZATION_RETRIES = 2;

export interface CandleAuditJob {
  venue: Venue;
  symbol: string;
  interval: Interval;
  mode: 'tail' | 'history';
  cursor: number | null;
  /**
   * The candle the window above this one vouches for as the provider's first bar, from the walk's
   * previous step (`details.markableFirstTime`); null or absent when it vouches for none.
   */
  markableFirstTime?: number | null;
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
   * Writes nothing when a provider close is off the stored close by more than 1%, or when the
   * providers disagree and neither is proven: a window this small cannot rebase a series stored on an
   * older price basis.
   */
  storedBasisOnly?: boolean;
  /** How many times this step already re-asked an empty answer over stored history. */
  storedHistoryRetry?: number;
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
  hasInventedYahooSplit?: typeof hasInventedYahooSplit;
  findSplitLeftDays?: typeof findSplitLeftDays;
  selectProvenDays?: typeof selectProvenDays;
  captureRevision?: typeof captureCandleAuditRevision;
  persistAndRead?: typeof persistAuditedCandles;
  recordCoverage?: (
    db: Db,
    job: CandleAuditJob,
    batch: StockCandleFetchResult,
    candles: readonly SourcedCandle[],
  ) => Promise<void>;
  /**
   * Marks the series' first stored candle as the provider's first bar when it is `firstTime`, the
   * candle the window verified right before an empty one vouched for.
   */
  recordHistoryStart?: (db: Db, job: CandleAuditJob, firstTime: number) => Promise<void>;
  fetchSessions?: typeof fetchSessionOpens;
}

export type CandleAuditPersistence =
  | {
      status: 'saved';
      initial: Candle[];
      final: Candle[];
      persisted: CandleUpsertResult;
      /** Intraday bars a split left behind, moved to the quarantine table (`findStrayTimes`). */
      strayTimes?: readonly number[];
    }
  | {
      status: 'concurrent-change';
      /** `revision`: a writer moved the series; `serialization`: SQLSTATE 40001 or 40P01. */
      conflict: 'revision' | 'serialization';
    };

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

const isIntradayInterval = (interval: Interval): boolean =>
  interval !== '1d' && interval !== '1w' && interval !== '1M';

/**
 * Times of the stored intraday bars a split left behind: at a time SIP has no bar for, so that no audit
 * can move them, and a split's factor or more from SIP's nearest bar of their session.
 *
 * Yahoo leaves them, mostly a quote at the close: on 2026-11-27, a short day, 470 series got one at
 * 13:00. After AAOG's 1:50 split its stayed at 0.22 beside bars of 11.
 */
const findStrayTimes = (
  stored: readonly SourcedCandle[],
  served: readonly SourcedCandle[],
): number[] => {
  const servedTimes = new Set(served.map(({ time }) => time));
  const sipBars = served.filter(({ sourceProvider }) => sourceProvider === 'alpaca_sip');
  const dateOf = ({ time }: Candle): number => exchangeDayStart(time, 'America/New_York');
  const isStray = (bar: SourcedCandle): boolean => {
    const distanceTo = ({ time }: Candle): number => Math.abs(time - bar.time);
    const nearest = sipBars.reduce<SourcedCandle | undefined>(
      (best, sip) => (best && distanceTo(best) <= distanceTo(sip) ? best : sip),
      undefined,
    );
    return (
      nearest !== undefined &&
      dateOf(nearest) === dateOf(bar) &&
      isSplitFactor(Math.log(nearest.close / bar.close))
    );
  };
  return stored
    .filter(
      (bar) =>
        (bar.sourceProvider === 'yahoo' || bar.sourceProvider === 'legacy') &&
        !servedTimes.has(bar.time) &&
        isStray(bar),
    )
    .map(({ time }) => time);
};

/** Moves stored candles to the quarantine table, where the original stays. */
const quarantineCandles = async (
  db: DbQueryExecutor,
  { venue, symbol, interval }: CandleAuditJob,
  times: readonly number[],
  reason: string,
): Promise<void> => {
  await db.query(
    `with removed as (
       delete from public.market_candles
        where venue = $1 and symbol = $2 and interval = $3 and time = any($4::bigint[])
        returning venue, symbol, interval, time, open, high, low, close, volume, ingested_at
     )
     insert into public.market_candles_quarantine as kept
       (venue, symbol, interval, time, open, high, low, close, volume, ingested_at, quarantine_reason)
     select removed.*, $5 from removed
     on conflict (venue, symbol, interval, time) do update set
       open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
       volume = excluded.volume, ingested_at = excluded.ingested_at,
       quarantine_reason = excluded.quarantine_reason, quarantined_at = now(), repaired_at = null`,
    [venue, symbol, interval, times, reason],
  );
};

/**
 * The series revision trigger participates in this serializable transaction. A
 * concurrent writer either changes the observed revision or causes serialization
 * failure, rolling back the entire canonical write, including moved period keys.
 * No transaction or lock is held while fetching from a provider.
 *
 * `replacedSipTimes` are stored SIP rows on a price basis the provider check refused, or weeks and
 * months a split left behind. They are deleted first, because the upsert never puts Yahoo's row over a
 * SIP row. `isYahooConfirmed` is the upsert's.
 */
export const persistAuditedCandles = async (
  db: Pick<Db, 'connect'>,
  job: CandleAuditJob,
  window: CandleAuditWindow,
  candles: readonly SourcedCandle[],
  expectedRevision: string,
  signal?: AbortSignal,
  replacedSipTimes: readonly number[] = [],
  isYahooConfirmed = false,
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
      return { status: 'concurrent-change', conflict: 'revision' };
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
    const save = (
      rows: readonly SourcedCandle[],
      isConfirmed: boolean,
    ): Promise<CandleUpsertResult> =>
      upsertCandlesInTransactionDetailed(
        client,
        job.venue,
        job.symbol,
        job.interval,
        rows,
        isConfirmed,
      );
    let replaced = 0;
    if (replacedSipTimes.length > 0) {
      if (job.interval === '1w' || job.interval === '1M') {
        await lockPeriodSeries(client, job.venue, job.symbol, job.interval);
      }
      await client.query(
        `delete from public.market_candles
          where venue = $1 and symbol = $2 and interval = $3 and time = any($4::bigint[])
            and source_provider = 'alpaca_sip'`,
        [job.venue, job.symbol, job.interval, replacedSipTimes],
      );
      // First, because the upsert judges the other rows by the stored ones beside them. These were
      // judged against SIP's.
      const replacements = candles.filter(({ time }) => replacedSipTimes.includes(time));
      ({ changed: replaced } = await save(replacements, true));
    }
    const saved = await save(candles, isYahooConfirmed);
    const persisted: CandleUpsertResult = { ...saved, changed: replaced + saved.changed };
    const strayTimes = isIntradayInterval(job.interval) ? findStrayTimes(initial, candles) : [];
    if (strayTimes.length > 0) {
      await quarantineCandles(client, job, strayTimes, 'left behind by a split of its session');
    }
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
    return { status: 'saved', initial, final, persisted, strayTimes };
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
      return { status: 'concurrent-change', conflict: 'serialization' };
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
};

/**
 * The job and options that audit exactly one settled stock daily session, keyed at its open, or the
 * ones from it to `lastTime`. A tail job, because the result advances no history cursor. Stored basis
 * only: after a split the provider serves the session on today's basis while its stored neighbours
 * keep the old one, and writing it put DHY 2026-04-30 at 17.6 between sessions of 1.76 (2026-10-19).
 */
export const stockDailySessionAudit = (
  symbol: string,
  time: number,
  lastTime = time,
): { job: CandleAuditJob; options: Pick<CandleAuditOptions, 'window' | 'storedBasisOnly'> } => ({
  job: { venue: 'stocks', symbol, interval: '1d', mode: 'tail', cursor: null },
  options: { window: { start: time, end: lastTime }, storedBasisOnly: true },
});

/** How far one audit window reaches back; history mode walks back one span per step. */
const auditWindowSpanMs = (job: Pick<CandleAuditJob, 'symbol' | 'interval' | 'mode'>): number => {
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
    isIntradayInterval(job.interval) && hasAlpacaIntradayAccess(job.symbol, job.interval)
      ? LONGEST_SIP_WINDOW_MS
      : Number.MAX_SAFE_INTEGER,
  );
};

/** Window sizes limit both provider work and memory, including 24-hour FX sessions. */
export const planCandleAuditWindow = (job: CandleAuditJob, now: number): CandleAuditWindow => {
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid audit observation time.');
  if (job.cursor !== null && (!Number.isSafeInteger(job.cursor) || job.cursor <= 0)) {
    throw new Error('Invalid candle audit cursor.');
  }
  const tradingHours = tradingHoursForVenue(job.venue);
  const requestedBy = now + YAHOO_RETENTION_MARGIN_MS;
  const retentionStart = clampStockHistoryStart(
    job.symbol,
    job.interval,
    1,
    requestedBy,
    tradingHours,
  );
  const yahooStart = clampYahooHistoryStart(job.symbol, job.interval, 1, requestedBy, tradingHours);
  const span = auditWindowSpanMs(job);
  const cursor = job.mode === 'history' ? job.cursor : null;
  const end = cursor !== null && cursor >= retentionStart ? Math.min(cursor, now) : now;
  // Where Yahoo's bars are used, the fetch vouches for no more than Yahoo keeps. So a window lies inside
  // that, or before it, where SIP answers. If SIP has no bars either, one that ends within the margin is
  // asked again until Yahoo has dropped them.
  const reach = end > yahooStart ? Math.max(retentionStart, yahooStart) : retentionStart;
  const start = Math.max(reach, end - span);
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
 * Whether the lake keeps its SIP day, week or month although the answer holds Yahoo's row for it: SIP
 * does not serve the day in the range asked for, or the period is not built from SIP's days today. The
 * upsert never puts Yahoo's row over a SIP one, so asking again changes nothing. FLD's 2024-10-14, one
 * share off Yahoo's, kept its daily walk at the first window while 525 older days stood at a 25th of
 * their price. A bar that opens or closes on another price is still a defect.
 */
const isKeptSipBar = (
  interval: Interval,
  provider: SourcedCandle,
  stored: Candle & { sourceProvider?: string },
): boolean =>
  !isIntradayInterval(interval) &&
  provider.sourceProvider === 'yahoo' &&
  stored.sourceProvider === 'alpaca_sip' &&
  isSamePriceBar(provider, stored);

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
 *
 * A SIP bar the lake keeps beside Yahoo's (`isKeptSipBar`) is no defect either.
 */
const holdsMergedCandle =
  (interval: Interval, now: number, venue: Venue) =>
  (provider: SourcedCandle, stored: Candle & { sourceProvider?: string }): boolean =>
    hasSameCandleValues(provider, stored) ||
    isKeptSipBar(interval, provider, stored) ||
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
  hasInventedYahooSplit,
  findSplitLeftDays,
  selectProvenDays,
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
  recordHistoryStart: (db, job, firstTime) =>
    markHistoryStartVerified(db, job.venue, job.symbol, job.interval, firstTime),
  fetchSessions: fetchSessionOpens,
};

/**
 * The stored weeks or months of a stock's history window that a split left on the old price, or that
 * lack trades their days have by now (period-basis.ts); null when the providers did not answer for their days. Only those since SIP's
 * first session: before it a day moves with Yahoo's answer alone, which carries the weeks too, and a
 * read of all days can take production's disk ten seconds.
 */
const readLeftBehindPeriods = async (
  db: Db,
  { venue, symbol }: CandleAuditJob,
  interval: '1w' | '1M',
  window: CandleAuditWindow,
  served: readonly SourcedCandle[],
  { now, timeoutMs, signal }: CandleAuditOptions,
  io: CandleAuditIo,
): Promise<LeftBehindPeriods | null> => {
  const read = (storedInterval: Interval, start: number): Promise<SourcedCandle[]> =>
    io.read(db, venue, symbol, storedInterval, start, window.end) as Promise<SourcedCandle[]>;
  const start = Math.max(
    window.start,
    canonicalPeriodOpen(ALPACA_DAILY_CANONICAL_HISTORY_START_MS, interval),
  );
  // The days of the running period are not all settled: they cannot judge its live bar.
  const settled = (await read(interval, start)).filter(
    ({ time }) => !isFormingPeriodKey(time, interval, now, venue),
  );
  return findLeftBehindPeriods(interval, settled, served, {
    read: (from) => read('1d', from),
    fetch: async (from, to) => {
      const withDeadline = (): AbortSignal => {
        const deadline = AbortSignal.timeout(timeoutMs);
        return signal ? AbortSignal.any([signal, deadline]) : deadline;
      };
      try {
        const daily = await io.fetch(
          symbol,
          '1d',
          from,
          to,
          AUDIT_FETCH_LIMIT,
          timeoutMs,
          withDeadline(),
        );
        if (daily.degraded) return null;
        // With the days only Yahoo has: LAB's from before 2022-04-06. The lake's days can be wrong in the
        // same way as these, beside right weeks, so these have to be proven by themselves.
        const days = dedupeAndSort([...daily.candles, ...(daily.yahooOnlyDays ?? [])]);
        if (!io.selectProvenDays) return { days, prices: days, sipCandles: [] };
        const yahooTimes = new Set(
          days
            .filter(
              ({ time, sourceProvider }) =>
                sourceProvider === 'yahoo' &&
                time >= ALPACA_DAILY_CANONICAL_HISTORY_START_MS &&
                !daily.refusedSipTimes?.has(time),
            )
            .map(({ time }) => time),
        );
        return await io.selectProvenDays(
          symbol,
          from,
          days,
          yahooTimes,
          timeoutMs,
          withDeadline(),
        );
      } catch {
        return null;
      }
    },
    fetchSessions: async (from, to) => {
      if (!io.fetchSessions) return [];
      try {
        return await io.fetchSessions(from, to, timeoutMs, signal);
      } catch {
        return null;
      }
    },
  });
};

/** A row with no price at all: zero volume and a zero price (a no-trade placeholder). */
const isPriceless = (candle: Candle): boolean =>
  candle.volume === 0 && Math.min(candle.open, candle.high, candle.low, candle.close) <= 0;

/**
 * Compares actual provider candles with canonical storage, repairs through the
 * ordinary provenance/settlement path, then proves each repair by reading again.
 * Only explicit provider coverage can verify empty history. Absent timestamps
 * are not invented from a calendar grid, and provider absence never deletes rows. The one exception
 * goes to the quarantine table: an intraday bar a split left behind (`findStrayTimes`).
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
  /** Whether a split its own prices refute moved Yahoo's rows at `times`; null: no answer. */
  const isYahooRefuted = async (times: readonly number[]): Promise<boolean | null> => {
    if (!io.hasInventedYahooSplit) return false;
    try {
      const from = Math.max(...times);
      return await io.hasInventedYahooSplit(job.symbol, from, options.timeoutMs, options.signal);
    } catch {
      options.signal?.throwIfAborted();
      return null;
    }
  };
  /** Which stored SIP days SIP has stopped serving a split left behind; null: no answer. */
  const askSplitLeftDays = async (
    days: readonly UnservedSipDay[],
  ): Promise<ReadonlySet<number> | null> => {
    if (!io.findSplitLeftDays) return new Set();
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    try {
      return await io.findSplitLeftDays(job.symbol, days, options.timeoutMs, signal);
    } catch {
      options.signal?.throwIfAborted();
      return null;
    }
  };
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
  // Intraday bars of a session whose daily price is not SIP's, on the level of the lake's daily bar.
  batch = await levelContestedSessions(db, job.symbol, batch);
  if (batch.contested) details.sessionsWithoutDay = batch.contested.sessions.length;
  const fetchedCount = batch.candles.length;
  batch = await omitPreListingDays(db, job.symbol, batch);
  if (batch.candles.length < fetchedCount) {
    details.preListingDays = fetchedCount - batch.candles.length;
  }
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
  const validation = inRange.map((candle) => ({
    candle,
    rule: validateCandle(candle, {
      allowNonPositivePrices: venueAllowsNonPositivePrices(job.venue),
    }),
  }));
  const valid = validation.flatMap(({ candle, rule }) => (rule === null ? [candle] : []));
  // A row the lake's CHECK constraints refuse (Yahoo's open outside its own high and low, zero
  // prices): it can never be stored, so it is the provider's defect, kept here with its rule.
  const invalid = validation.flatMap(({ candle, rule }) => (rule === null ? [] : [{ candle, rule }]));
  const candles = dedupeAndSort(valid);
  Object.assign(details, {
    providers: batch.providers,
    providerCoverageStart: batch.coverageStart,
    providerCoverageEnd: batch.coverageEnd,
    providerDegraded: batch.degraded,
    invalid: invalid.length,
    unsettledSkipped: unsettled.length,
  });
  if (invalid.length > 0) {
    details.invalidTimes = invalid.slice(0, AUDIT_SAMPLE_LIMIT).map(({ candle }) => candle.time);
    const rules: Record<string, number> = {};
    for (const { rule } of invalid) rules[rule] = (rules[rule] ?? 0) + 1;
    details.invalidRules = rules;
  }
  // SIP sessions whose price basis was refused or is not proven (sip-basis.ts in market-data).
  const refusedSipTimes = batch.refusedSipTimes ?? new Set<number>();
  const unprovenCount = candles.filter((candle) => candle.isUnproven).length;
  if (refusedSipTimes.size > 0 || unprovenCount > 0) {
    details.sipBasis = { refused: refusedSipTimes.size, unproven: unprovenCount };
  }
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
        (row: Candle & { sourceProvider?: string }) => [row.time, row],
      ),
    );
    const yahooCloses = new Map(batch.referenceCandles?.map((row) => [row.time, row.close]));
    const offBasis = candles.flatMap((candle) => {
      const row = stored.get(candle.time);
      if (row === undefined) return [];
      // Yahoo's row stands in for a refused SIP one, and rounds a penny stock more than SIP does.
      const isOffBasis =
        refusedSipTimes.has(candle.time) && row.sourceProvider === 'alpaca_sip'
          ? !isSamePriceBasis(candle.close, row.close)
          : Math.abs(candle.close / row.close - 1) > STORED_BASIS_TOLERANCE;
      // The providers disagree and the stored price is one of theirs: it may be the right one.
      const yahooClose = yahooCloses.get(candle.time);
      const isDisputed =
        candle.isUnproven === true &&
        yahooClose !== undefined &&
        (isSamePriceBasis(row.close, candle.close) || isSamePriceBasis(row.close, yahooClose));
      return isOffBasis || isDisputed
        ? [
            {
              time: candle.time,
              storedClose: row.close,
              providerClose: candle.close,
              ...(isDisputed ? { disputed: true, yahooClose } : {}),
            },
          ]
        : [];
    });
    if (offBasis.length > 0) {
      // Nothing but Yahoo serves these, and its own prices can refute the split that moved them:
      // the stored price may be the right one.
      const yahooOnlyTimes = candles
        .filter(
          ({ time, sourceProvider }) =>
            sourceProvider === 'yahoo' &&
            !refusedSipTimes.has(time) &&
            offBasis.some((row) => row.time === time),
        )
        .map(({ time }) => time);
      const isRefuted = yahooOnlyTimes.length > 0 ? await isYahooRefuted(yahooOnlyTimes) : false;
      if (isRefuted === null) details.providerDegraded = true;
      return {
        ...base,
        status: 'unresolved',
        nextCursor: job.cursor,
        details: {
          ...details,
          historyCycleCompleted: false,
          reason: 'off-stored-basis',
          offBasisTimes: offBasis.slice(0, AUDIT_SAMPLE_LIMIT).map(({ time }) => time),
          // Both closes, so a caller can tell one price factor from another instrument's prices.
          offBasis: offBasis
            .slice(0, AUDIT_SAMPLE_LIMIT)
            .map((row) =>
              isRefuted && yahooOnlyTimes.includes(row.time)
                ? { ...row, disputed: true, yahooClose: row.providerClose }
                : row,
            ),
        },
      };
    }
  }
  if (candles.length === 0) {
    // Every row the provider serves is a settled invalid one, as for a listing day's zero-price
    // placeholder (XSUN, PTAIY): the lake could store none of them, so the window is as empty as one
    // without rows.
    const onlyInvalidRows =
      invalid.length > 0 &&
      invalid.length <= MAX_INVALID_ONLY_ROWS &&
      batch.candles.length === invalid.length;
    if (
      job.mode === 'history' &&
      (batch.candles.length === 0 || onlyInvalidRows) &&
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
        // The walk verified the window above this one on its previous step. The candle that window
        // vouched for (the provider's first priced bar there, with nothing stored before it) is
        // the provider's first bar if it is still the series' first stored candle. Only a daily
        // window (819 days) is long enough to rule out a trading halt; an aimed window is not part
        // of the walk; a cycle's first window has none above it. An invalid row with a price is a
        // session the lake lacks, so only a window without any price can mark the start.
        if (
          job.interval === '1d' &&
          !options.window &&
          // SIP has sessions here, on a refused basis: the series does not start above them.
          refusedSipTimes.size === 0 &&
          job.cursor !== null &&
          typeof job.markableFirstTime === 'number' &&
          invalid.every(({ candle }) => isPriceless(candle))
        ) {
          await io.recordHistoryStart?.(db, job, job.markableFirstTime);
        }
        return {
          ...base,
          status: 'healthy',
          details: {
            ...details,
            providerEmpty: batch.candles.length === 0 && !batch.contested,
            reason: batch.contested
              ? 'sessions-without-day'
              : batch.candles.length === 0
                ? 'verified-empty-history'
                : 'provider-invalid-only',
            ...(job.mode === 'history' && !options.window ? { markableFirstTime: null } : {}),
          },
        };
      }
      // The provider serves nothing storable where the lake holds rows. A glitch clears when the
      // window is asked again; a provider gap does not: Yahoo lists LEG and AVB from 2026-07-17 and
      // serves no earlier bar, while the lake holds decades of them. The walk then steps past the
      // window unverified, and vouches for no candle in it.
      const retry = options.storedHistoryRetry ?? 0;
      if (!options.window && retry < STORED_HISTORY_RETRIES) {
        await delay(500 * (retry + 1), undefined, { signal: options.signal });
        return auditCandleSeries(db, job, { ...options, storedHistoryRetry: retry + 1 }, io);
      }
      return {
        ...base,
        status: options.window ? 'unresolved' : 'unavailable',
        nextCursor: options.window ? job.cursor : window.nextCursor,
        details: {
          ...details,
          historyCycleCompleted: false,
          providerEmpty: batch.candles.length === 0,
          reason: 'provider-empty-for-stored-history',
          storedCount: stored.length,
          ...(options.window ? {} : { markableFirstTime: null }),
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
  let writableCandles = candles;
  const replacedSipTimes: number[] = [];
  const yahooOnlyDays = (batch.yahooOnlyDays ?? []).filter((day) => validateCandle(day) === null);
  // The days of a stock's history window that Yahoo alone answers for, also where its price does not
  // hold. The lake can still have SIP's.
  const sipTimes = new Set(
    candles.filter(({ sourceProvider }) => sourceProvider === 'alpaca_sip').map(({ time }) => time),
  );
  const unservedDays =
    job.venue === 'stocks' && job.interval === '1d' && job.mode === 'history'
      ? dedupeAndSort([...candles, ...(batch.referenceCandles ?? [])]).filter(
          (day) =>
            day.time >= Math.max(window.start, ALPACA_DAILY_CANONICAL_HISTORY_START_MS) &&
            day.time <= Math.min(window.end, settledThrough) &&
            !sipTimes.has(day.time) &&
            !refusedSipTimes.has(day.time) &&
            validateCandle(day) === null,
        )
      : [];
  if (refusedSipTimes.size > 0 || yahooOnlyDays.length > 0 || unservedDays.length > 0) {
    const stored = new Map(
      (await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end)).map(
        (row: Candle & { sourceProvider?: string }) => [row.time, row],
      ),
    );
    // Where SIP's price is refused, Yahoo's row replaces the stored SIP one, unless that is on Yahoo's
    // basis: then it is right and more precise, and stands.
    writableCandles = candles.filter((candle) => {
      const row = stored.get(candle.time);
      if (!refusedSipTimes.has(candle.time) || row?.sourceProvider !== 'alpaca_sip') return true;
      if (isSamePriceBasis(row.close, candle.close)) return false;
      replacedSipTimes.push(candle.time);
      return true;
    });
    // A day only Yahoo has is audited where the lake stores it: FLD's 525 from before SIP's first one
    // stayed at a 25th of their price after its split. None is added: Yahoo lists days without a trade too.
    const storedYahooDays = yahooOnlyDays.filter(({ time }) => {
      const row = stored.get(time);
      return row !== undefined && row.sourceProvider !== 'alpaca_sip';
    });
    if (storedYahooDays.length > 0) {
      details.yahooOnlyDays = storedYahooDays.length;
      writableCandles = dedupeAndSort([...writableCandles, ...storedYahooDays]);
    }
    // The upsert never puts Yahoo's row over a SIP one. Where a split left SIP's behind, it gives way.
    // Any other on another price stays, and is compared below, so the window does not pass over it.
    const offPriceDays = unservedDays.flatMap((yahoo) => {
      const row = stored.get(yahoo.time);
      return row?.sourceProvider === 'alpaca_sip' && !isSamePriceBar(row, yahoo)
        ? [{ stored: row, yahoo }]
        : [];
    });
    if (offPriceDays.length > 0) {
      writableCandles = dedupeAndSort([
        ...writableCandles,
        ...offPriceDays.map(({ yahoo }) => yahoo),
      ]);
      const leftTimes = await askSplitLeftDays(offPriceDays);
      replacedSipTimes.push(...(leftTimes ?? []));
      details.leftBehindDays = {
        found: offPriceDays.length,
        replaced: leftTimes?.size ?? 0,
        ...(leftTimes === null ? { unanswered: true } : {}),
      };
    }
    options.signal?.throwIfAborted();
  }
  let areProvidersUnanswered = false;
  if (
    job.venue === 'stocks' &&
    job.mode === 'history' &&
    (job.interval === '1w' || job.interval === '1M')
  ) {
    const leftBehind = await readLeftBehindPeriods(
      db,
      job,
      job.interval,
      window,
      candles,
      options,
      io,
    );
    options.signal?.throwIfAborted();
    if (leftBehind === null) {
      areProvidersUnanswered = true;
      details.leftBehind = 'unanswered';
    } else if (leftBehind.replacedTimes.length + leftBehind.rebuilt.length > 0) {
      replacedSipTimes.push(...leftBehind.replacedTimes);
      writableCandles = dedupeAndSort([...writableCandles, ...leftBehind.rebuilt]);
      details.leftBehind = {
        replaced: leftBehind.replacedTimes.length,
        rebuilt: leftBehind.rebuilt.length,
      };
    }
  }
  let initial: Candle[];
  let final: Candle[];
  let persisted: CandleUpsertResult;
  let strayTimes: readonly number[] = [];
  if (io.persistAndRead && expectedRevision !== undefined) {
    const { persistAndRead } = io;
    const persist = async (
      revision: string,
      isYahooConfirmed: boolean,
    ): Promise<CandleAuditPersistence> => {
      const save = (): Promise<CandleAuditPersistence> =>
        persistAndRead(
          db,
          job,
          window,
          writableCandles,
          revision,
          options.signal,
          isYahooConfirmed ? [] : replacedSipTimes,
          isYahooConfirmed,
        );
      let saved = await save();
      // A serialization failure says nothing about this series: the serializable transaction is
      // simply to be run again, after the one it conflicted with. The revision check inside still
      // refuses a write that a newer one overtook.
      for (
        let retry = 1;
        retry <= SERIALIZATION_RETRIES &&
        saved.status === 'concurrent-change' &&
        saved.conflict === 'serialization';
        retry += 1
      ) {
        await delay(100 * retry, undefined, { signal: options.signal });
        saved = await save();
      }
      return saved;
    };
    let reconciliation = await persist(expectedRevision, false);
    if (reconciliation.status === 'saved') {
      const { initial: before, persisted: first } = reconciliation;
      const heldBackYahooTimes = writableCandles
        .filter(
          ({ time, sourceProvider }) =>
            sourceProvider === 'yahoo' && first.heldBackTimes?.has(time) === true,
        )
        .map(({ time }) => time);
      // The stored series is a weak witness (ACCH): Yahoo's own prices have the last word.
      const isRefuted =
        heldBackYahooTimes.length > 0 ? await isYahooRefuted(heldBackYahooTimes) : true;
      if (heldBackYahooTimes.length > 0) details.isYahooRefuted = isRefuted;
      if (isRefuted === null) areProvidersUnanswered = true;
      if (isRefuted === false) {
        const revision = (await io.captureRevision?.(db, job)) ?? expectedRevision;
        const second = await persist(revision, true);
        reconciliation =
          second.status === 'saved'
            ? {
                ...second,
                initial: before,
                persisted: {
                  ...second.persisted,
                  changed: first.changed + second.persisted.changed,
                },
              }
            : second;
      }
    }
    if (reconciliation.status === 'concurrent-change') {
      return {
        ...base,
        status: 'unresolved',
        checked: candles.length,
        nextCursor: job.cursor,
        details: {
          ...details,
          historyCycleCompleted: false,
          reason: 'concurrent-change',
          conflict: reconciliation.conflict,
        },
      };
    }
    ({ initial, final, persisted, strayTimes = [] } = reconciliation);
  } else {
    initial = await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end);
    options.signal?.throwIfAborted();
    persisted = await io.upsert(db, job.venue, job.symbol, job.interval, writableCandles);
    final = await io.read(db, job.venue, job.symbol, job.interval, window.start, window.end);
  }
  // Both reads use the merge's rule, so a stored forming bar that already holds the
  // provider's extremes is neither a defect nor an unresolved repair. An unproven price the writer
  // held back is no evidence against the stored row.
  const isSameCandle = holdsMergedCandle(job.interval, options.now, job.venue);
  const comparedCandles = writableCandles.filter(
    (candle) => !persisted.heldBackTimes?.has(candle.time),
  );
  const before = compareCandles(comparedCandles, initial, isSameCandle);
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
  const defectCount = before.remaining - expectedLiveUpdates + strayTimes.length;
  const after = compareCandles(comparedCandles, final, isSameCandle);
  const finalRows = new Map(final.map((row) => [row.time, row]));
  const keptSipBars = comparedCandles.filter((candle) => {
    const row = finalRows.get(candle.time);
    return row && !hasSameCandleValues(candle, row) && isKeptSipBar(job.interval, candle, row);
  }).length;
  // A stored row at a time the provider serves only invalid is one the provider no longer vouches for.
  // Where SIP's price is refused, the invalid row is Yahoo's stand-in: SIP still serves the session.
  const storedTimes = new Set(final.map((candle) => candle.time));
  const invalidStoredTimes = invalid
    .map(({ candle }) => candle.time)
    .filter((time) => storedTimes.has(time) && !refusedSipTimes.has(time));
  // In a settled history window an invalid row is a permanent provider defect: Yahoo serves the same
  // rows on every retry, and the lake can never store them. The walk reports them and moves on,
  // unless they are most of the window (a parser or validation regression) or the lake holds a row
  // there the provider no longer vouches for. The tail keeps retrying: a recent row can be restated.
  const invalidBlocks =
    invalid.length > 0 &&
    (job.mode !== 'history' ||
      options.window !== undefined ||
      invalid.length > MAX_INVALID_SHARE * inRange.length ||
      invalidStoredTimes.length > 0);
  const isUnresolved =
    after.remaining > 0 ||
    batch.degraded ||
    invalidBlocks ||
    incompleteCoverage ||
    areProvidersUnanswered;
  const invalidReason =
    invalid.length > 0 && after.remaining === 0 && !batch.degraded && !incompleteCoverage
      ? { reason: 'provider-invalid-candles' }
      : {};
  // The candle this window vouches for as the provider's first bar, should the walk's next window be
  // empty: the provider's first valid row here, when nothing is stored before it (a stored row the
  // provider does not serve is unverified: a reused ticker's old company, legacy rows Yahoo dropped)
  // and neither an invalid row with a price nor a refused SIP session Yahoo has no row for precedes
  // it. A stock's first row from SIP's era in a window reaching below SIP's first session also needs
  // Yahoo to serve rows here: an empty Yahoo answer there (Yahoo serves LEG only from 2026-07-17)
  // says nothing about the listing.
  const firstValid = candles[0]?.time;
  const firstStored = final.reduce<number | undefined>(
    (earliest, candle) => (earliest === undefined || candle.time < earliest ? candle.time : earliest),
    undefined,
  );
  const yahooServesWindow =
    candles.some((candle) => candle.sourceProvider === 'yahoo') ||
    (batch.referenceCandles?.length ?? 0) > 0;
  const vouchesFirstBar =
    firstValid !== undefined &&
    firstStored === firstValid &&
    !invalid.some(({ candle }) => candle.time < firstValid && !isPriceless(candle)) &&
    ![...refusedSipTimes].some((time) => time < firstValid) &&
    (job.venue !== 'stocks' ||
      window.start >= ALPACA_DAILY_CANONICAL_HISTORY_START_MS ||
      firstValid < ALPACA_DAILY_CANONICAL_HISTORY_START_MS ||
      yahooServesWindow);
  const markable =
    job.mode === 'history' && !options.window && !isUnresolved
      ? { markableFirstTime: vouchesFirstBar ? firstValid : null }
      : {};
  // The receipt ends before the first skipped session, so a gap-fill that needs it still fetches.
  // A window holding an unstorable row is not recorded as covered.
  if (!isUnresolved && invalid.length === 0) {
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
      ...invalidReason,
      ...markable,
      ...(invalidStoredTimes.length > 0
        ? { invalidStoredTimes: invalidStoredTimes.slice(0, AUDIT_SAMPLE_LIMIT) }
        : {}),
      historyCycleCompleted: !isUnresolved && job.mode === 'history' && window.nextCursor === null,
      revised: before.revised.length,
      expectedLiveUpdates,
      defectCount,
      ...(strayTimes.length > 0 ? { strayBars: strayTimes.length } : {}),
      ...(keptSipBars > 0 ? { keptSipBars } : {}),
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
