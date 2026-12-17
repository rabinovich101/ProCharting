import pg from 'pg';

import {
  SESSION_BAR_MAX_AGE_MS,
  SESSION_BAR_OPEN_OFFSET_MS,
  SCANNER_FROM_LISTING_KEY,
  SCANNER_VWAP_ANCHORS,
  foldSessionBar,
  scannerCompatibleAlgoVersions,
  scannerVwapWaitKey,
  sessionBarFoldsOver,
  type Candle,
  type ScannerExtremePeriod,
  type SessionBar,
} from '../../../packages/scanner-core/src/index.ts';
import type { Interval, SnapshotInterval, Venue } from './intervals.ts';
import {
  FIRST_TRADE_TOLERANCE_MS,
  reachesListingInception,
  type FirstTradedPeriodBars,
  type ListingInceptionMarker,
} from './listing-inception.ts';

export type Db = pg.Pool;
export type DbQueryExecutor = Pick<Db, 'query'>;

// `bigint` and `numeric` arrive as strings by default so precision cannot be lost silently. Every
// bigint this service reads is a millisecond timestamp or a revision counter, both far inside the
// safe-integer range, and every numeric is a price. Parsing them here keeps the rest of the service
// working in numbers.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value) => Number(value));

export const createDb = (databaseUrl: string, max: number): Db => {
  const db = new pg.Pool({
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  // pg-pool re-emits an idle client's error on the pool after discarding that client. Without a
  // listener Node throws it and the process exits (57P01 at 05:00:04 UTC on 2026-10-06). The
  // error carries the client, so log its fields rather than the object.
  db.on('error', (error: Error & { code?: string }) => {
    console.error('[scanner] idle database client failed:', error.code ?? error.name, error.message);
  });
  return db;
};

/**
 * pg-pool removes its own listener from a client it checks out. If PostgreSQL terminates the
 * session mid-statement, pg rejects the statement and then emits "Connection terminated
 * unexpectedly" on the client; without a listener Node throws it and the process exits. Call this
 * right after `db.connect()` and the returned function right before `release()`, which restores the
 * pool's listener. `on`, not `once`: with no statement running pg emits twice.
 */
export const logHeldClientErrors = (client: Pick<pg.PoolClient, 'on' | 'off'>): (() => void) => {
  const onError = (error: Error & { code?: string }): void => {
    console.error('[scanner] held database client failed:', error.code ?? error.name, error.message);
  };
  client.on('error', onError);
  return () => {
    client.off('error', onError);
  };
};

export const healthCheck = async (db: Db): Promise<boolean> => {
  const result = await db.query(
    `select
       to_regclass('public.scanner_metrics') is not null as metrics,
       to_regclass('public.scanner_fundamentals') is not null as fundamentals,
       to_regclass('public.scanner_refresh_queue') is not null as queue,
            to_regclass('public.market_candles') is not null as candles,
            to_regclass('public.market_series_revisions') is not null as source_revisions,
            exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'scanner_metrics'
                      and column_name = 'source_revision') as source_revision_column`,
  );
  const row = result.rows[0] as
    | {
        metrics: boolean;
        fundamentals: boolean;
        queue: boolean;
        candles: boolean;
        source_revisions: boolean;
        source_revision_column: boolean;
      }
    | undefined;
  return Boolean(
    row?.metrics && row.fundamentals && row.queue && row.candles &&
    row.source_revisions && row.source_revision_column,
  );
};

export interface SeriesKey {
  venue: Venue;
  symbol: string;
  interval: Interval;
}

/** A `scanner_metrics` row's key, which unlike a queued series may name a derived interval. */
export interface SnapshotKey {
  venue: Venue;
  symbol: string;
  interval: SnapshotInterval;
}

/**
 * A claimed series, carrying the queue generation it was claimed at.
 *
 * The queue entry is the request to recompute a series, and it is re-raised while a worker holds
 * the lease: the ingestion trigger does it on every new candle, `enqueueStaleSeries` on a version
 * rollout, `enqueueTrendlineSweep` on a new settings set. Each moves `enqueued_at`. Completing the
 * claim by deleting the row regardless would throw those requests away along with the one that was
 * actually served -- a candle that landed mid-snapshot would never be snapshotted, and a settings
 * set would stay dark for exactly the series a worker happened to be holding. Matching the stamp on
 * delete is what keeps a re-raised request in the queue.
 */
export interface ClaimedSeries extends SeriesKey {
  /** `enqueued_at` as it stood at the claim, in the exact text form the delete compares against. */
  enqueuedAt: string;
}

/**
 * One rendering of `enqueued_at` used by both the claim and the completion, so the two can never
 * disagree about a value. Explicitly UTC and explicitly microsecond, because `timestamptz::text`
 * renders in the session's time zone and a round trip through it would depend on that setting.
 */
const QUEUE_STAMP = `to_char(queue.enqueued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * Claims a batch of dirty series. `for update skip locked` is what lets more than one worker (or
 * more than one replica) drain the same queue without coordinating: a row another worker is already
 * holding is stepped over rather than waited on.
 *
 * The claim is a lease, not a delete. A worker that dies leaves its rows to expire and be reclaimed;
 * a worker that succeeds deletes them itself.
 */
export const claimRefreshBatch = async (
  db: Db,
  intervals: readonly string[],
  limit: number,
  leaseMs: number,
): Promise<ClaimedSeries[]> => {
  const result = await db.query(
    `update public.scanner_refresh_queue as queue
        set locked_until = now() + make_interval(secs => $3::double precision),
            attempts = queue.attempts + 1
       from (
         select venue, symbol, interval
           from public.scanner_refresh_queue
          where interval = any($1::text[])
            and (locked_until is null or locked_until < now())
          order by enqueued_at
          limit $2
            for update skip locked
       ) as claimed
      where queue.venue = claimed.venue
        and queue.symbol = claimed.symbol
        and queue.interval = claimed.interval
      returning queue.venue, queue.symbol, queue.interval, ${QUEUE_STAMP} as "enqueuedAt"`,
    [intervals, limit, leaseMs / 1_000],
  );
  return result.rows as ClaimedSeries[];
};

/**
 * A series whose snapshot is current is off the queue entirely -- unless its request was re-raised
 * while the claim was held, in which case the row stays and is claimed again. See `ClaimedSeries`.
 */
export const completeRefresh = async (
  db: DbQueryExecutor,
  claimed: readonly ClaimedSeries[],
): Promise<void> => {
  if (claimed.length === 0) return;
  await db.query(
    `delete from public.scanner_refresh_queue as queue
      using unnest($1::text[], $2::text[], $3::text[], $4::text[])
              as done(venue, symbol, interval, enqueued_at)
      where queue.venue = done.venue
        and queue.symbol = done.symbol
        and queue.interval = done.interval
        and ${QUEUE_STAMP} = done.enqueued_at`,
    [
      claimed.map((k) => k.venue),
      claimed.map((k) => k.symbol),
      claimed.map((k) => k.interval),
      claimed.map((k) => k.enqueuedAt),
    ],
  );
};

/**
 * Releases a failed claim so a later pass retries it. The row keeps its attempt count, so a series
 * that fails repeatedly is visible rather than silently spinning.
 */
export const releaseRefresh = async (
  db: DbQueryExecutor,
  keys: readonly SeriesKey[],
  error: string,
): Promise<void> => {
  if (keys.length === 0) return;
  await db.query(
    `update public.scanner_refresh_queue as queue
        set locked_until = null,
            last_error = $4
       from unnest($1::text[], $2::text[], $3::text[]) as failed(venue, symbol, interval)
      where queue.venue = failed.venue
        and queue.symbol = failed.symbol
        and queue.interval = failed.interval`,
    [
      keys.map((k) => k.venue),
      keys.map((k) => k.symbol),
      keys.map((k) => k.interval),
      error.slice(0, 500),
    ],
  );
};

/**
 * Enqueues every series the lake holds that has no current snapshot row.
 *
 * Rows are matched on the exact writer version so compatible older rows still get enriched, even
 * while markets are closed. Their existing values stay readable until replacement is ready.
 *
 * It also covers a first install and any series that was ingested while no worker was running.
 *
 * The series list is `market_series_revisions`, one row per series, which the candle triggers of
 * migration 037 write on every insert, update and delete. It used to be a `group by` over
 * `market_candles`: a sequential scan of the whole heap (14 GB, 73M rows on 2026-11-16) that ran
 * 25-60 minutes on every leader start, longer behind a cold cache, and held the disk the scans
 * read from. The revisions read took 58 ms on production. A series whose candles were all
 * deleted keeps its revisions row, so it is queued too: the worker finds too little history,
 * removes any leftover snapshot row and completes the entry. On 2026-11-16, 22 of 75,547 keys had
 * no snapshot row at any version.
 */
export const enqueueStaleSeries = async (
  db: DbQueryExecutor,
  intervals: readonly string[],
  algoVersion: string,
): Promise<number> => {
  const result = await db.query(
    `insert into public.scanner_refresh_queue (venue, symbol, interval)
     select lake.venue, lake.symbol, lake.interval
       from public.market_series_revisions as lake
       left join public.scanner_metrics as current
              on current.venue = lake.venue
             and current.symbol = lake.symbol
             and current.interval = lake.interval
             and current.algo_version = $2
      where lake.venue in ('stocks', 'indices') and lake.interval = any($1::text[])
        and current.symbol is null
     on conflict (venue, symbol, interval) do update set
       enqueued_at = now(),
       locked_until = null,
       attempts = 0`,
    [intervals, algoVersion],
  );
  return result.rowCount ?? 0;
};

/**
 * Hourly rows whose derived `2h` row is missing or out of step, bound as `$1` venue and `$2` the
 * compatible algo versions.
 *
 * `Candle.Ready|120` is the worker's own verdict that the series has two-hour bars: it is written
 * only for a verified US listing with at least one 09:30-anchored bucket, the same rule that
 * decides whether the `2h` row is written. The `1h` job writes both rows in one statement with the
 * same candle and source revisions, so a `2h` row stamped differently was left behind, by a deploy
 * rollback or a failed write, and describes older candles than its source.
 */
const PENDING_TWO_HOUR_ROWS_SQL = `from public.scanner_metrics as hourly
       left join public.scanner_metrics as derived
              on derived.venue = hourly.venue
             and derived.symbol = hourly.symbol
             and derived.interval = '2h'
             and derived.algo_version = any($2::text[])
      where hourly.venue = $1
        and hourly.interval = '1h'
        and hourly.algo_version = any($2::text[])
        and hourly.values ->> 'Candle.Ready|120' = '1'
        and (derived.symbol is null
          or derived.candle_revision is distinct from hourly.candle_revision
          or derived.source_revision is distinct from hourly.source_revision)`;

/**
 * Enqueues the `1h` source of every pending `2h` row, which the `1h` job then writes, and of every
 * `2h` row whose `1h` row is gone or no longer marked, which the `1h` job then deletes: an emptied
 * tail or a listing that left the US exchanges sends the `2h` key to `gone`. Only a rollback leaves
 * such a row, because the older build rewrites or deletes the `1h` row alone.
 *
 * Nothing else would reach them: the lake holds no `2h` series for `enqueueStaleSeries` to find, and
 * on a closed market no candle write queues the source either. It reads `scanner_metrics` alone, so
 * it costs a scan of the hourly rows. A leased series is re-raised
 * the way the settings sweeps re-raise one, so the request outlives the claim.
 */
export const enqueuePendingTwoHourRows = async (
  db: DbQueryExecutor,
  algoVersion: string,
): Promise<number> => {
  const result = await db.query(
    `insert into public.scanner_refresh_queue as queue (venue, symbol, interval)
     select hourly.venue, hourly.symbol, hourly.interval
     ${PENDING_TWO_HOUR_ROWS_SQL}
     union
     select derived.venue, derived.symbol, '1h'
       from public.scanner_metrics as derived
      where derived.venue = $1
        and derived.interval = '2h'
        and not exists (
          select 1 from public.scanner_metrics as hourly
           where hourly.venue = derived.venue
             and hourly.symbol = derived.symbol
             and hourly.interval = '1h'
             and hourly.values ->> 'Candle.Ready|120' = '1')
     on conflict (venue, symbol, interval) do update set enqueued_at = clock_timestamp()
      where queue.locked_until > now()`,
    ['stocks', scannerCompatibleAlgoVersions(algoVersion)],
  );
  return result.rowCount ?? 0;
};

/** How many `2h` rows a scan cannot trust yet. Only stocks have them. */
export const countPendingTwoHourRows = async (
  db: DbQueryExecutor,
  venue: Venue,
  algoVersion: string,
): Promise<number> => {
  if (venue !== 'stocks') return 0;
  const result = await db.query(
    `select count(*)::int as pending ${PENDING_TWO_HOUR_ROWS_SQL}`,
    [venue, scannerCompatibleAlgoVersions(algoVersion)],
  );
  return Number((result.rows[0] as { pending?: unknown } | undefined)?.pending ?? 0);
};

/** One listing's forming daily bar, keyed at its session's 09:30 New York open. */
export interface SessionBarRow extends SessionBar {
  symbol: string;
}

/**
 * Stores the bars of symbols the scanner holds a daily `stocks` row for, writing only new and
 * changed bars that `deleteExpiredSessionBars` would keep at the same `now`. The change filter
 * sits in the `select`, as in `upsertFundamentals`: an `on conflict ... where` would still lock
 * and log every unchanged row each minute. Returns the number of bars written.
 */
export const upsertSessionBars = async (
  db: DbQueryExecutor,
  bars: readonly SessionBarRow[],
  now: number,
): Promise<number> => {
  // A bar the expiry below would delete is never stored: the provider returns the last bar of a
  // listing that stopped trading, and storing it re-inserts the row the delete has just removed.
  const storable = bars.filter((bar) => bar.time >= now - SESSION_BAR_MAX_AGE_MS);
  if (storable.length === 0) return 0;
  const result = await db.query(
    `insert into public.scanner_session_bars as stored
       (symbol, time, previous_time, open, high, low, close, volume, fetched_at)
     select incoming.symbol, incoming.time, incoming.previous_time, incoming.open, incoming.high,
            incoming.low, incoming.close, incoming.volume, now()
       from unnest($1::text[], $2::bigint[], $3::bigint[], $4::float8[], $5::float8[],
                   $6::float8[], $7::float8[], $8::float8[])
            as incoming(symbol, time, previous_time, open, high, low, close, volume)
       left join public.scanner_session_bars as existing on existing.symbol = incoming.symbol
      where exists (
              select 1 from public.scanner_metrics as metrics
               where metrics.venue = 'stocks' and metrics.interval = '1d'
                 and metrics.symbol = incoming.symbol
            )
        and row(existing.time, existing.previous_time, existing.open, existing.high, existing.low,
                existing.close, existing.volume)
            is distinct from
            row(incoming.time, incoming.previous_time, incoming.open, incoming.high, incoming.low,
                incoming.close, incoming.volume)
     on conflict (symbol) do update set
       time = excluded.time,
       previous_time = excluded.previous_time,
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume,
       fetched_at = excluded.fetched_at`,
    [
      storable.map((bar) => bar.symbol),
      storable.map((bar) => bar.time),
      storable.map((bar) => bar.previousTime),
      storable.map((bar) => bar.open),
      storable.map((bar) => bar.high),
      storable.map((bar) => bar.low),
      storable.map((bar) => bar.close),
      storable.map((bar) => bar.volume),
    ],
  );
  return result.rowCount ?? 0;
};

/**
 * Removes bars too old to fold (`SESSION_BAR_MAX_AGE_MS`). Readers ignore them already; this only
 * keeps a symbol that stopped trading from holding a row for ever.
 */
export const deleteExpiredSessionBars = async (db: DbQueryExecutor, now: number): Promise<number> => {
  const result = await db.query(`delete from public.scanner_session_bars where time < $1`, [
    now - SESSION_BAR_MAX_AGE_MS,
  ]);
  return result.rowCount ?? 0;
};

/**
 * The SQL form of `sessionBarFoldsOver` for the `scanner_session_bars` row aliased `bar`: at most
 * `SESSION_BAR_MAX_AGE_MS` old and not from the future, after its previous key, a stored `1d`
 * candle on or after the previous bar's New York date and none on or after the bar's. The three
 * arguments are the placeholders bound to now, now minus the age limit, and
 * `SESSION_BAR_OPEN_OFFSET_MS`. The pacer and the overlay read share it, so they fold the same bars.
 */
const sessionBarFoldsSql = (now: string, oldest: string, openOffset: string): string =>
  `bar.time <= ${now} and bar.time >= ${oldest}
            and bar.previous_time < bar.time
            and not exists (
              select 1 from public.market_candles as stored
               where stored.venue = 'stocks' and stored.symbol = bar.symbol
                 and stored.interval = '1d' and stored.time >= bar.time - ${openOffset}
            )
            and exists (
              select 1 from public.market_candles as stored
               where stored.venue = 'stocks' and stored.symbol = bar.symbol
                 and stored.interval = '1d' and stored.time >= bar.previous_time - ${openOffset}
            )`;

/**
 * Every stored session bar that folds over its symbol's stored daily series at `now`, for the
 * overlay a scan applies to the base rows (`scan.ts`). No other condition: whether a row already
 * shows the bar is the overlay's business.
 */
export const selectFoldingSessionBars = async (
  db: DbQueryExecutor,
  now: number,
): Promise<SessionBarRow[]> => {
  const result = await db.query(
    `select bar.symbol, bar.time, bar.previous_time, bar.open, bar.high, bar.low, bar.close,
            bar.volume
       from public.scanner_session_bars as bar
      where ${sessionBarFoldsSql('$1', '$2', '$3')}`,
    [now, now - SESSION_BAR_MAX_AGE_MS, SESSION_BAR_OPEN_OFFSET_MS],
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    symbol: String(row.symbol),
    time: Number(row.time),
    previousTime: Number(row.previous_time),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
  }));
};

/**
 * Queues at most `limit` daily `stocks` rows whose session bar moved since they were built, minus
 * what that queue already holds, so the snapshot worker never falls more than one cycle behind and
 * a charted symbol's own candle write still waits behind at most `limit` series.
 *
 * A candidate is exactly a row a recompute would change: its bar folds (the SQL form of
 * `sessionBarFoldsOver`: recent, a stored candle on or after the previous bar's New York date and
 * none on or after the bar's) and the row was not built from this bar. A looser test, such as "the bar differs from the row", would
 * keep every symbol whose lake row and TradingView bar disagree by a share of volume at the head of
 * the order for ever: the recompute reads the lake, writes an identical row, and an identical row
 * keeps its old `updated_at`.
 *
 * Stalest first, and only series not already queued, so this never moves another producer's
 * `enqueued_at`. Returns the number queued.
 */
export const enqueueSessionBarRefreshes = async (
  db: DbQueryExecutor,
  limit: number,
  now: number,
): Promise<number> => {
  if (limit <= 0) return 0;
  const depth = await db.query(
    `select count(*)::int as queued from public.scanner_refresh_queue
      where venue = 'stocks' and interval = '1d'`,
  );
  const slots = limit - Number((depth.rows[0] as { queued?: number } | undefined)?.queued ?? 0);
  if (slots <= 0) return 0;
  const result = await db.query(
    `insert into public.scanner_refresh_queue (venue, symbol, interval)
     select 'stocks', candidates.symbol, '1d'
       from (
         select metrics.symbol
           from public.scanner_session_bars as bar
           join public.scanner_metrics as metrics
             on metrics.venue = 'stocks' and metrics.interval = '1d'
            and metrics.symbol = bar.symbol
          where ${sessionBarFoldsSql('$2', '$3', '$4')}
            and row(metrics.as_of, metrics.open, metrics.high, metrics.low, metrics.close,
                    metrics.volume)
                is distinct from
                row(bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume)
            and not exists (
              select 1 from public.scanner_refresh_queue as queued
               where queued.venue = 'stocks' and queued.symbol = bar.symbol
                 and queued.interval = '1d'
            )
          order by metrics.updated_at
          limit $1
       ) as candidates
     on conflict (venue, symbol, interval) do nothing`,
    [slots, now, now - SESSION_BAR_MAX_AGE_MS, SESSION_BAR_OPEN_OFFSET_MS],
  );
  return result.rowCount ?? 0;
};

export const selectCandleRevision = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
): Promise<number> => {
  const result = await db.query(
    `select revision from public.market_candle_revisions where venue = $1 and interval = $2`,
    [venue, interval],
  );
  const row = result.rows[0] as { revision: number } | undefined;
  return row?.revision ?? 0;
};

export interface SymbolCandleSeries {
  symbol: string;
  candles: Candle[];
}

/** Capture before reading candles so a concurrent rewrite always leaves a detectable revision gap. */
export const selectCandleSourceRevisions = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
  interval: Interval,
): Promise<Map<string, number>> => {
  const result = await db.query(
    `select symbol, revision from public.market_series_revisions
     where venue = $1 and symbol = any($2::text[]) and interval = $3`,
    [venue, [...symbols], interval],
  );
  return new Map(
    (result.rows as Array<{ symbol: string; revision: number }>).map((row) => [
      row.symbol,
      Number(row.revision),
    ]),
  );
};

/** Indexed reads for a bounded symbol batch. A null limit reads all available history. */
/** Only US daily series take a session bar: the bars are New York sessions of `stocks` listings. */
const takesSessionBar = (venue: Venue, interval: Interval): boolean =>
  venue === 'stocks' && interval === '1d';

/**
 * The newest `limit` stored candles per symbol, oldest first (`null` reads the whole series).
 *
 * A `stocks` daily read also returns the symbol's session bar as a flagged extra row, and
 * `foldSessionBar` appends it when the lake holds nothing on or after its New York date. This is
 * the one fold point for the snapshot worker and `refine.ts`. One statement on purpose: a separate
 * bar read could see a bar the tail read was not taken beside.
 */
export const selectCandleTails = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
  interval: Interval,
  limit: number | null,
  now: number = Date.now(),
): Promise<SymbolCandleSeries[]> => {
  if (symbols.length === 0) return [];
  const sessionBar = takesSessionBar(venue, interval)
    ? `
         union all
         (select time, open, high, low, close, volume, true as session_bar, previous_time
            from public.scanner_session_bars
           where symbol = requested.symbol)`
    : '';
  const result = await db.query(
    `with requested as (
       select symbol, ordinal
         from unnest($2::text[]) with ordinality as symbols(symbol, ordinal)
     )
     select requested.symbol, candle.time, candle.open, candle.high, candle.low,
            candle.close, candle.volume, candle.session_bar, candle.previous_time
       from requested
       cross join lateral (
         (select time, open, high, low, close, volume, false as session_bar,
                 null::bigint as previous_time
            from public.market_candles
           where venue = $1 and symbol = requested.symbol and interval = $3
           order by time desc
           limit $4)${sessionBar}
       ) as candle
      order by requested.ordinal, candle.time asc`,
    [venue, symbols, interval, limit],
  );
  const grouped = new Map(symbols.map((symbol) => [symbol, [] as Candle[]]));
  const bars = new Map<string, SessionBar>();
  for (const row of result.rows as Array<
    Candle & { symbol: string; session_bar?: boolean; previous_time?: number | null }
  >) {
    const candle = {
      time: row.time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    };
    if (row.session_bar === true && typeof row.previous_time === 'number') {
      bars.set(row.symbol, { ...candle, previousTime: row.previous_time });
    } else if (row.session_bar !== true) {
      grouped.get(row.symbol)?.push(candle);
    }
  }
  return symbols.map((symbol) => ({
    symbol,
    candles: foldSessionBar(grouped.get(symbol) ?? [], bars.get(symbol), now, limit),
  }));
};

export interface SupportResistanceCandleSeries extends SymbolCandleSeries {
  complete: boolean;
}

/** Indexed calendar ranges avoid transporting years of daily bars for one W/M SNR window. */
export const selectSupportResistanceCandleTails = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
  timeframe: '1D' | '1W' | '1M',
  limit: number,
): Promise<SupportResistanceCandleSeries[]> => {
  if (timeframe === '1D') {
    const series = await selectCandleTails(db, venue, symbols, '1d', limit);
    return series.map((entry) => ({ ...entry, complete: entry.candles.length < limit }));
  }
  if (symbols.length === 0) return [];
  const unit = timeframe === '1W' ? 'week' : 'month';
  const result = await db.query(
    `with requested as (
       select symbol, ordinal from unnest($2::text[]) with ordinality as symbols(symbol, ordinal)
     ), windows as materialized (
       select requested.symbol, requested.ordinal, bounds.start_time,
              not exists (
                select 1 from public.market_candles as older
                 where older.venue = $1 and older.symbol = requested.symbol and older.interval = '1d'
                   and older.time < bounds.start_time
              ) as history_complete
         from requested
         cross join lateral (
           select time from public.market_candles
            where venue = $1 and symbol = requested.symbol and interval = '1d'
            order by time desc limit 1
         ) as latest
         cross join lateral (
           select (extract(epoch from ((
             date_trunc($4, to_timestamp(latest.time / 1000.0) at time zone 'UTC')
             - (($3::int - 1) * ('1 ' || $4)::interval)
           ) at time zone 'UTC')) * 1000)::bigint as start_time
         ) as bounds
     )
     select windows.symbol, candle.time, candle.open, candle.high, candle.low,
            candle.close, candle.volume, windows.history_complete
       from windows
       cross join lateral (
         select (extract(epoch from (date_trunc($4, to_timestamp(time / 1000.0)
                  at time zone 'UTC') at time zone 'UTC')) * 1000)::bigint as time,
                (array_agg(open order by time asc))[1] as open,
                max(high) as high, min(low) as low,
                (array_agg(close order by time desc))[1] as close,
                sum(volume)::double precision as volume
           from public.market_candles
          where venue = $1 and symbol = windows.symbol and interval = '1d'
            and time >= windows.start_time
          group by date_trunc($4, to_timestamp(time / 1000.0) at time zone 'UTC')
       ) as candle
      order by windows.ordinal, candle.time asc`,
    [venue, symbols, limit, unit],
  );
  const grouped = new Map<string, SupportResistanceCandleSeries>(
    symbols.map((symbol) => [
      symbol,
      {
        symbol,
        candles: [],
        complete: false,
      },
    ]),
  );
  for (const row of result.rows as Array<Candle & { symbol: string; history_complete: boolean }>) {
    const entry = grouped.get(row.symbol);
    if (!entry) continue;
    entry.candles.push({
      time: row.time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    });
    entry.complete = row.history_complete;
  }
  return [...grouped.values()];
};

/**
 * The most recent earnings release per symbol, in epoch milliseconds, for the Earnings-anchored
 * VWAP. One read per snapshot batch. A symbol with no known release has no entry, and its Earnings
 * keys are then never written: without the date there is no period to accumulate.
 */
export const selectLatestEarningsTimes = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
): Promise<Map<string, number>> => {
  if (symbols.length === 0) return new Map();
  const result = await db.query(
    `select symbol, earnings_date
       from public.scanner_fundamentals
      where symbol = any($1::text[]) and earnings_date is not null`,
    [symbols],
  );
  const times = new Map<string, number>();
  for (const row of result.rows as Array<{ symbol: string; earnings_date: unknown }>) {
    const time = Number(row.earnings_date);
    if (Number.isFinite(time) && time > 0) times.set(String(row.symbol), time);
  }
  return times;
};

/**
 * The time of each symbol's first stored daily bar: one indexed probe per symbol under the
 * `(venue, symbol, interval, time)` primary key. A symbol with no daily bar has no entry.
 */
export const selectFirstDailyCandleTimes = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
): Promise<Map<string, number>> => {
  const times = new Map<string, number>();
  if (symbols.length === 0) return times;
  const result = await db.query(
    `select requested.symbol, first_daily.time as first_daily_time
       from unnest($2::text[]) as requested(symbol)
       cross join lateral (
         select time from public.market_candles
          where venue = $1 and symbol = requested.symbol and interval = '1d'
          order by time asc
          limit 1
       ) as first_daily`,
    [venue, symbols],
  );
  for (const row of result.rows as Array<{ symbol: string; first_daily_time: unknown }>) {
    const time = Number(row.first_daily_time);
    if (Number.isFinite(time)) times.set(String(row.symbol), time);
  }
  return times;
};

/**
 * Each symbol's first weekly and first monthly bar with volume stored before the given first daily
 * candle, which `reachesListingInception` weighs against it (`periodBarsPredateDaily`). A bar with
 * no volume is a placeholder, not a trade. Two primary-key probes per symbol, each bounded by the
 * daily candle, so a series whose period bars start beside its daily one reads a leaf page or two.
 * A symbol with neither bar has no entry.
 */
export const selectFirstTradedPeriodBars = async (
  db: DbQueryExecutor,
  venue: Venue,
  firstDailyTimes: ReadonlyMap<string, number>,
): Promise<Map<string, FirstTradedPeriodBars>> => {
  const periodBars = new Map<string, FirstTradedPeriodBars>();
  if (firstDailyTimes.size === 0) return periodBars;
  const result = await db.query(
    `select requested.symbol, weekly.time as week_time, monthly.time as month_time
       from unnest($2::text[], $3::bigint[]) as requested(symbol, before_time)
       left join lateral (
         select time from public.market_candles
          where venue = $1 and symbol = requested.symbol and interval = '1w'
            and time < requested.before_time and volume > 0
          order by time asc
          limit 1
       ) as weekly on true
       left join lateral (
         select time from public.market_candles
          where venue = $1 and symbol = requested.symbol and interval = '1M'
            and time < requested.before_time and volume > 0
          order by time asc
          limit 1
       ) as monthly on true
      where weekly.time is not null or monthly.time is not null`,
    [venue, [...firstDailyTimes.keys()], [...firstDailyTimes.values()]],
  );
  for (const row of result.rows as Array<{
    symbol: string;
    week_time: number | null;
    month_time: number | null;
  }>) {
    periodBars.set(row.symbol, { weekTime: row.week_time, monthTime: row.month_time });
  }
  return periodBars;
};

/**
 * Each symbol's listing-inception marker, read from its daily `market_ingestion_state` row
 * (migration 053). A symbol without the row, or with neither column set, has no entry.
 */
export const selectListingInceptionMarkers = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
): Promise<Map<string, ListingInceptionMarker>> => {
  const markers = new Map<string, ListingInceptionMarker>();
  if (symbols.length === 0) return markers;
  const result = await db.query(
    `select symbol, first_trade_time, history_start_time
       from public.market_ingestion_state
      where venue = $1 and symbol = any($2::text[]) and interval = '1d'
        and (first_trade_time is not null or history_start_time is not null)`,
    [venue, symbols],
  );
  for (const row of result.rows as Array<{
    symbol: string;
    first_trade_time: number | null;
    history_start_time: number | null;
  }>) {
    markers.set(row.symbol, {
      firstTradeTime: row.first_trade_time,
      historyStartTime: row.history_start_time,
    });
  }
  return markers;
};

/** A daily row's stored answer about the listing, which its weekly and monthly rows follow. */
export interface StoredListingAnswer {
  fromListing: number;
  /** Any anchor's VWAP on the row waits on lake history (`scannerVwapWaitKey`). */
  waitsOnHistory: boolean;
}

const VWAP_WAIT_KEYS = SCANNER_VWAP_ANCHORS.map(scannerVwapWaitKey);

/** Whether any anchor's VWAP in `values` waits on lake history. */
export const waitsOnLakeHistory = (values: Readonly<Record<string, number>>): boolean =>
  VWAP_WAIT_KEYS.some((key) => values[key] !== undefined);

/**
 * Each symbol's stored daily `FROMLISTING`, and whether that row's VWAP waits on lake history, so a
 * recompute can tell whether its answer moved. A symbol without a daily row, or a row written
 * before the key existed, has no entry.
 */
export const selectStoredFromListing = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
): Promise<Map<string, StoredListingAnswer>> => {
  const stored = new Map<string, StoredListingAnswer>();
  if (symbols.length === 0) return stored;
  const result = await db.query(
    `select symbol, (values ->> $3)::float8 as from_listing, values ?| $4::text[] as waits
       from public.scanner_metrics
      where venue = $1 and interval = '1d' and symbol = any($2::text[]) and values ? $3`,
    [venue, symbols, SCANNER_FROM_LISTING_KEY, VWAP_WAIT_KEYS],
  );
  for (const row of result.rows as Array<{
    symbol: string;
    from_listing: number;
    waits: boolean;
  }>) {
    stored.set(row.symbol, { fromListing: row.from_listing, waitsOnHistory: row.waits });
  }
  return stored;
};

/**
 * Queues the weekly and monthly snapshots of symbols whose daily answer moved: whether the stored
 * history reaches the listing, or whether its gap can still close. Their VWAP completeness and wait
 * marks follow it, and nothing else queues them for it: a marker or a deeper daily history changes
 * no weekly or monthly candle.
 */
export const enqueueListingDependents = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbols: readonly string[],
): Promise<void> => {
  if (symbols.length === 0) return;
  await db.query(
    `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
     select state.venue, state.symbol, state.interval, clock_timestamp()
       from public.market_ingestion_state as state
      where state.venue = $1 and state.symbol = any($2::text[]) and state.interval in ('1w', '1M')
     on conflict (venue, symbol, interval) do update set
       enqueued_at = excluded.enqueued_at,
       locked_until = null,
       attempts = 0`,
    [venue, symbols],
  );
};

export interface DailyExtremeRequest {
  symbol: string;
  period: ScannerExtremePeriod;
  asOf: number;
  opened: number;
  /**
   * Ask only whether the stored history reaches the window, not for its levels. A precomputed
   * window's levels come from the snapshot; the lake is asked about one only for a row the
   * snapshot left without them, and without the range read that costs two index probes.
   */
  historyOnly?: boolean;
}

export interface DailyExtremeResult {
  symbol: string;
  period: ScannerExtremePeriod;
  high: number | null;
  low: number | null;
  /** The window is covered up to the row's own bar, so its levels are readable. */
  complete: boolean;
  /**
   * The series is current and its stored daily history reaches the listing's first bar, which is
   * after the window opens: a listing younger than the window. It has no reading for the window,
   * and unlike an incomplete window it gains none by waiting.
   */
  listedInsideWindow: boolean;
}

/**
 * Custom windows read indexed daily ranges across every candidate, without transferring candles
 * or imposing the expensive geometry pass's symbol cap. Both ends are bound to the row's own
 * snapshot time so a later ingested candle cannot change the level behind an older close.
 *
 * A `stocks` row built on a session bar has that bar's key as its snapshot time, which no stored
 * candle carries. When the bar still folds over the stored window, its high and low join the window
 * and the window is complete, as `selectCandleTails` would have read it. A listing that has not
 * traded since before the window opened holds no stored candle inside it. There the bar folds over
 * the newest stored candle before the opening, which the history probe returns, and is the window's
 * only session.
 *
 * A series with no stored candle at or before the window's opening never runs the range read. Its
 * newest and first stored candles and the lake's listing-inception marker are read instead. Only a
 * current series whose stored history reaches the listing's first bar is `listedInsideWindow`. A
 * series stale or absent, one the lake holds from a later date than its listing, and one without a
 * marker all stay incomplete. The first-candle probe runs only where the marker could prove a
 * listing after the opening, and that candle lies after it, beside the pages the scan reads anyway.
 * Where it ran, two more probes read the first weekly and monthly bars with volume before that
 * candle: a listing whose coarser bars traded a whole period earlier is not that young
 * (`periodBarsPredateDaily`), and stays incomplete.
 *
 * The history probe asks for the newest candle at or before `opened` (a backward index scan with a
 * limit), so it reads the index page and the heap row beside the window. An `exists` probe reads the
 * series' first candle instead, whose pages nothing else reads: on production (2026-11-14) that
 * probe was about 7 ms of cold reads per symbol, 3.5 s of a 3.8 s batch of 500, against about
 * 0.2 ms for this one.
 */
export const selectDailyExtremeWindows = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  now: number = Date.now(),
): Promise<DailyExtremeResult[]> => {
  if (requests.length === 0) return [];
  const sessionBar = takesSessionBar(venue, '1d');
  // `offset 0` keeps the history probe a subquery that runs once per window. Without it the planner
  // copies the probe into each lateral that reads `predates`, running it up to three times.
  const result = await db.query(
    `with requested as (
       select * from unnest($2::text[], $3::text[], $4::bigint[], $5::bigint[], $6::boolean[])
         with ordinality as windows(symbol, period, as_of, opened, history_only, ordinal)
     )
     select requested.symbol, requested.period, extremes.high, extremes.low,
            coalesce(extremes.latest = requested.as_of, false) as complete,
            history.predates, history.reached, newest.time as newest, first.time as first_time,
            state.first_trade_time, state.history_start_time,
            traded_week.time as first_traded_week_time,
            traded_month.time as first_traded_month_time, requested.history_only,
            requested.as_of, requested.opened, extremes.latest${
              sessionBar
                ? `,
            bar.time as bar_time, bar.previous_time as bar_previous_time,
            bar.high as bar_high, bar.low as bar_low`
                : ''
            }
       from requested
       cross join lateral (
         select max(history.time) as reached, max(history.time) is not null as predates
           from public.market_candles as history
          where history.venue = $1 and history.symbol = requested.symbol
            and history.interval = '1d' and history.time <= requested.opened
         offset 0
       ) as history
       cross join lateral (
         select max(high) as high, min(low) as low, max(time) as latest
           from public.market_candles
          where history.predates and not requested.history_only
            and venue = $1 and symbol = requested.symbol and interval = '1d'
            and time >= requested.opened and time <= requested.as_of
       ) as extremes
       cross join lateral (
         select max(newest.time) as time
           from public.market_candles as newest
          where not history.predates
            and newest.venue = $1 and newest.symbol = requested.symbol
            and newest.interval = '1d' and newest.time <= requested.as_of
       ) as newest
       left join lateral (
         -- A lateral with a limit is never flattened into a join, so the marker is one
         -- primary-key probe per window, never a scan of every daily state row.
         select marker.first_trade_time, marker.history_start_time
           from public.market_ingestion_state as marker
          where not history.predates
            and marker.venue = $1 and marker.symbol = requested.symbol and marker.interval = '1d'
          limit 1
       ) as state on true
       cross join lateral (
         -- Every stored candle lies after the opening here, so only a marker after it (Yahoo's
         -- first trade within the tolerance, or a verified start) can prove the listing that young.
         select min(first.time) as time
           from public.market_candles as first
          where not history.predates
            and (state.first_trade_time is null or state.first_trade_time >= 0)
            and (state.first_trade_time > requested.opened - ${FIRST_TRADE_TOLERANCE_MS}
                 or state.history_start_time > requested.opened)
            and first.venue = $1 and first.symbol = requested.symbol and first.interval = '1d'
       ) as first
       cross join lateral (
         -- Only where the first candle was read: the first weekly and monthly bars with volume
         -- before it. One a whole period older disproves a listing that young.
         select min(weekly.time) as time
           from public.market_candles as weekly
          where first.time is not null
            and weekly.venue = $1 and weekly.symbol = requested.symbol and weekly.interval = '1w'
            and weekly.time < first.time and weekly.volume > 0
       ) as traded_week
       cross join lateral (
         select min(monthly.time) as time
           from public.market_candles as monthly
          where first.time is not null
            and monthly.venue = $1 and monthly.symbol = requested.symbol and monthly.interval = '1M'
            and monthly.time < first.time and monthly.volume > 0
       ) as traded_month${
         sessionBar
           ? `
       left join public.scanner_session_bars as bar on bar.symbol = requested.symbol`
           : ''
       }
      order by requested.ordinal`,
    [
      venue,
      requests.map((request) => request.symbol),
      requests.map((request) => request.period),
      requests.map((request) => request.asOf),
      requests.map((request) => request.opened),
      requests.map((request) => request.historyOnly === true),
    ],
  );
  return (
    result.rows as Array<
      Omit<DailyExtremeResult, 'listedInsideWindow'> & {
        predates?: boolean;
        reached?: number | null;
        history_only?: boolean;
        newest?: number | null;
        first_time?: number | null;
        first_trade_time?: number | null;
        history_start_time?: number | null;
        first_traded_week_time?: number | null;
        first_traded_month_time?: number | null;
        as_of?: number;
        opened?: number;
        latest?: number | null;
        bar_time?: number | null;
        bar_previous_time?: number | null;
        bar_high?: number | null;
        bar_low?: number | null;
      }
    >
  ).map(({ symbol, period, high, low, complete, ...window }): DailyExtremeResult => {
    const {
      bar_time: barTime,
      bar_previous_time: previousTime,
      bar_high: barHigh,
      bar_low: barLow,
    } = window;
    // Only an explicit answer that no stored candle reaches the window opens this path. A series
    // that is stale or absent, or whose stored history may not start at the listing, stays
    // incomplete rather than ineligible.
    if (window.predates === false) {
      const current =
        window.newest === window.as_of ||
        (typeof barTime === 'number' &&
          typeof previousTime === 'number' &&
          barTime === window.as_of &&
          sessionBarFoldsOver({ time: barTime, previousTime }, window.newest, now));
      return {
        symbol,
        period,
        high: null,
        low: null,
        complete: false,
        listedInsideWindow:
          current &&
          reachesListingInception(
            window.first_time,
            {
              firstTradeTime: window.first_trade_time ?? null,
              historyStartTime: window.history_start_time ?? null,
            },
            {
              weekTime: window.first_traded_week_time ?? null,
              monthTime: window.first_traded_month_time ?? null,
            },
          ),
      };
    }
    if (
      high !== null &&
      low !== null &&
      typeof barTime === 'number' &&
      typeof previousTime === 'number' &&
      typeof barHigh === 'number' &&
      typeof barLow === 'number' &&
      barTime === window.as_of &&
      barTime >= (window.opened ?? Number.POSITIVE_INFINITY) &&
      // The window ends at the bar, so its newest stored candle is the series' newest one.
      sessionBarFoldsOver({ time: barTime, previousTime }, window.latest, now)
    ) {
      return {
        symbol,
        period,
        high: Math.max(high, barHigh),
        low: Math.min(low, barLow),
        complete: true,
        listedInsideWindow: false,
      };
    }
    if (
      window.history_only === false &&
      window.latest === null &&
      typeof barTime === 'number' &&
      typeof previousTime === 'number' &&
      typeof barHigh === 'number' &&
      typeof barLow === 'number' &&
      barTime === window.as_of &&
      barTime >= (window.opened ?? Number.POSITIVE_INFINITY) &&
      // No stored candle lies inside the window, so the newest one at or before the bar is the one
      // the history probe found before the opening.
      sessionBarFoldsOver({ time: barTime, previousTime }, window.reached, now)
    ) {
      return { symbol, period, high: barHigh, low: barLow, complete: true, listedInsideWindow: false };
    }
    return { symbol, period, high, low, complete, listedInsideWindow: false };
  });
};

export interface SnapshotRow {
  venue: Venue;
  symbol: string;
  interval: SnapshotInterval;
  asOf: number;
  algoVersion: string;
  candleRevision: number;
  sourceRevision?: number;
  bars: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  values: Record<string, number>;
  previousValues: Record<string, number>;
}

export const upsertSnapshotRows = async (
  db: DbQueryExecutor,
  rows: readonly SnapshotRow[],
): Promise<number> => {
  if (rows.length === 0) return 0;
  const result = await db.query(
    `insert into public.scanner_metrics as stored
       (venue, symbol, interval, as_of, algo_version, candle_revision, bars,
        open, high, low, close, volume, values, previous_values, updated_at, source_revision)
     select venue, symbol, interval, as_of, algo_version, candle_revision, bars,
            open, high, low, close, volume, values::jsonb, previous_values::jsonb, now(), source_revision
       from unnest(
         $1::text[], $2::text[], $3::text[], $4::bigint[], $5::text[], $6::bigint[], $7::int[],
         $8::float8[], $9::float8[], $10::float8[], $11::float8[], $12::float8[],
         $13::text[], $14::text[], $15::bigint[]
       ) as rows(venue, symbol, interval, as_of, algo_version, candle_revision, bars,
                 open, high, low, close, volume, values, previous_values, source_revision)
     on conflict (venue, symbol, interval) do update set
       as_of = excluded.as_of,
       algo_version = excluded.algo_version,
       candle_revision = excluded.candle_revision,
         source_revision = excluded.source_revision,
       bars = excluded.bars,
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume,
       values = excluded.values,
       previous_values = excluded.previous_values,
       updated_at = now()
     where (stored.as_of, stored.algo_version, stored.candle_revision, stored.source_revision,
            stored.bars, stored.open, stored.high, stored.low, stored.close, stored.volume,
            stored.values, stored.previous_values)
       is distinct from
           (excluded.as_of, excluded.algo_version, excluded.candle_revision, excluded.source_revision,
            excluded.bars, excluded.open, excluded.high, excluded.low, excluded.close, excluded.volume,
            excluded.values, excluded.previous_values)`,
    [
      rows.map((r) => r.venue),
      rows.map((r) => r.symbol),
      rows.map((r) => r.interval),
      rows.map((r) => r.asOf),
      rows.map((r) => r.algoVersion),
      rows.map((r) => r.candleRevision),
      rows.map((r) => r.bars),
      rows.map((r) => r.open),
      rows.map((r) => r.high),
      rows.map((r) => r.low),
      rows.map((r) => r.close),
      rows.map((r) => r.volume),
      rows.map((r) => JSON.stringify(r.values)),
      rows.map((r) => JSON.stringify(r.previousValues)),
      rows.map((r) => r.sourceRevision ?? 0),
    ],
  );
  return result.rowCount ?? 0;
};

/** A series the lake no longer has usable history for must not keep answering scans. */
export const deleteSnapshotRows = async (
  db: DbQueryExecutor,
  keys: readonly SnapshotKey[],
): Promise<number> => {
  if (keys.length === 0) return 0;
  const result = await db.query(
    `delete from public.scanner_metrics as metrics
      using unnest($1::text[], $2::text[], $3::text[]) as gone(venue, symbol, interval)
      where metrics.venue = gone.venue
        and metrics.symbol = gone.symbol
        and metrics.interval = gone.interval`,
    [keys.map((k) => k.venue), keys.map((k) => k.symbol), keys.map((k) => k.interval)],
  );
  return result.rowCount ?? 0;
};

export interface SnapshotCoverage {
  interval: string;
  symbols: number;
  asOf: number | null;
  atAsOf: number;
  staleVersion: number;
  /** Rows whose `as_of` trails `asOf` by more than the inactive window: listings that stopped. */
  inactive: number;
  oldestUpdate: string | null;
  /** The interval's newest `updated_at`: the stamp the ready-marker tally reads its delta from. */
  newestUpdate: string | null;
}

/**
 * Coverage per interval at the version this process is running: how many series exist, the most
 * covered settled candle, and how many are actually at it. A scan reports these so a thin snapshot
 * is visible instead of looking like a small market. `inactiveAfterMs` is the scans' own window
 * (`SCANNER_INACTIVE_AFTER_MS`), passed in because scan.ts imports this module.
 */
export const selectSnapshotCoverage = async (
  db: DbQueryExecutor,
  venue: Venue,
  algoVersion: string,
  inactiveAfterMs: number,
): Promise<SnapshotCoverage[]> => {
  const result = await db.query(
    `with current as (
       select interval, as_of, count(*)::int as symbols
         from public.scanner_metrics
        where venue = $1 and algo_version = any($3::text[])
        group by interval, as_of
     ),
     best as (
       select distinct on (interval) interval, as_of, symbols
         from current
        order by interval, symbols desc, as_of desc
     )
     select metrics.interval,
            count(*)::int as symbols,
            best.as_of,
            count(*) filter (where metrics.as_of = best.as_of)::int as at_as_of,
            count(*) filter (where metrics.algo_version <> $2)::int as stale_version,
            count(*) filter (where metrics.as_of < best.as_of - $4::bigint)::int as inactive,
            min(metrics.updated_at)::text as oldest_update,
            max(metrics.updated_at)::text as newest_update
       from public.scanner_metrics as metrics
       left join best on best.interval = metrics.interval
      where metrics.venue = $1
      group by metrics.interval, best.as_of
      order by metrics.interval`,
    [venue, algoVersion, scannerCompatibleAlgoVersions(algoVersion), inactiveAfterMs],
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    interval: String(row.interval),
    symbols: Number(row.symbols),
    asOf: row.as_of === null || row.as_of === undefined ? null : Number(row.as_of),
    atAsOf: Number(row.at_as_of),
    staleVersion: Number(row.stale_version),
    inactive: Number(row.inactive ?? 0),
    oldestUpdate: row.oldest_update === null ? null : String(row.oldest_update),
    newestUpdate:
      row.newest_update === null || row.newest_update === undefined
        ? null
        : String(row.newest_update),
  }));
};

export interface DailySession {
  asOf: number;
  symbols: number;
}

/**
 * The three newest `1d` sessions at least `minRows` rows share, newest first, over every algo
 * version. A session being folded in splits the rows between it and the one before, so the modal
 * `as_of` alone cannot say whether the snapshot is current. `minRows` is
 * `SCANNER_STALLED_SESSION_MIN_ROWS`: fewer rows on one `as_of` are listings that stopped.
 */
export const selectDailySessions = async (
  db: DbQueryExecutor,
  venue: Venue,
  minRows: number,
): Promise<DailySession[]> => {
  const result = await db.query(
    `select as_of, count(*)::int as symbols
       from public.scanner_metrics
      where venue = $1 and interval = '1d'
      group by as_of
     having count(*) >= $2
      order by as_of desc
      limit 3`,
    [venue, minRows],
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    asOf: Number(row.as_of),
    symbols: Number(row.symbols),
  }));
};

export interface FundamentalsRow {
  symbol: string;
  name: string;
  market: string;
  currency: string;
  sector: string | null;
  industry: string | null;
  country: string | null;
  iconUrl: string | null;
  indexIds: string[];
  earningsNextDate: number | null;
  earningsDate: number | null;
  values: Record<string, number>;
}

/**
 * A started run, carrying the database clock reading that began it. Once the run succeeds, its
 * stored `started_at` is the time every symbol it returned is confirmed at.
 */
export interface FundamentalsRun {
  id: number;
  startedAt: Date;
}

export const startFundamentalsRun = async (
  db: DbQueryExecutor,
  sourceVersion: string,
): Promise<FundamentalsRun> => {
  const result = await db.query(
    `insert into public.scanner_fundamentals_runs (source_version) values ($1)
     returning id, started_at`,
    [sourceVersion],
  );
  const row = result.rows[0] as { id: number; started_at: Date | string };
  return { id: Number(row.id), startedAt: new Date(row.started_at) };
};

export const finishFundamentalsRun = async (
  db: DbQueryExecutor,
  id: number,
  outcome: {
    status: 'succeeded' | 'failed';
    rowsWritten?: number;
    rowsFetched?: number;
    error?: string;
  },
): Promise<void> => {
  await db.query(
    `update public.scanner_fundamentals_runs
        set status = $2, rows_written = $3, rows_fetched = $5, error = $4, finished_at = now()
      where id = $1`,
    [
      id,
      outcome.status,
      outcome.rowsWritten ?? 0,
      outcome.error?.slice(0, 1_000) ?? null,
      outcome.rowsFetched ?? null,
    ],
  );
};

/**
 * Writes the rows that are new or whose content changed, and returns how many it wrote.
 *
 * An unchanged row is filtered out in the `select`, before the insert, so it is never touched.
 * `on conflict ... do update ... where` would skip the update but still lock every conflicting row,
 * and a row lock rewrites the tuple header: a dirtied page and WAL for every symbol, every minute.
 * `fetched_at` therefore moves only with the content, which is what keeps a refresh that changed
 * nothing out of the scanner's base-row cache identity. A row marked omitted is written even when
 * its content is unchanged, to clear the mark.
 */
export const upsertFundamentals = async (
  db: DbQueryExecutor,
  rows: readonly FundamentalsRow[],
  sourceVersion: string,
): Promise<number> => {
  if (rows.length === 0) return 0;
  const result = await db.query(
    `with incoming as (
       select symbol, name, market, currency, sector, industry, country, icon_url,
              coalesce(string_to_array(nullif(index_ids, ''), ','), '{}') as index_ids,
              earnings_next_date, earnings_date, values::jsonb as values,
              $13::text as source_version
         from unnest(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
           $8::text[], $9::text[], $10::bigint[], $11::bigint[], $12::text[]
         ) as rows(symbol, name, market, currency, sector, industry, country, icon_url,
                   index_ids, earnings_next_date, earnings_date, values)
     )
     insert into public.scanner_fundamentals
       (symbol, name, market, currency, sector, industry, country, icon_url, index_ids,
        earnings_next_date, earnings_date, values, source_version, fetched_at)
     select incoming.symbol, incoming.name, incoming.market, incoming.currency, incoming.sector,
            incoming.industry, incoming.country, incoming.icon_url, incoming.index_ids,
            incoming.earnings_next_date, incoming.earnings_date, incoming.values,
            incoming.source_version, now()
       from incoming
       left join public.scanner_fundamentals as stored on stored.symbol = incoming.symbol
      where stored.symbol is null
         or stored.unconfirmed_since is not null
         or (stored.name, stored.market, stored.currency, stored.sector, stored.industry,
             stored.country, stored.icon_url, stored.index_ids, stored.earnings_next_date,
             stored.earnings_date, stored.values, stored.source_version)
            is distinct from
            (incoming.name, incoming.market, incoming.currency, incoming.sector,
             incoming.industry, incoming.country, incoming.icon_url, incoming.index_ids,
             incoming.earnings_next_date, incoming.earnings_date, incoming.values,
             incoming.source_version)
     on conflict (symbol) do update set
       name = excluded.name,
       market = excluded.market,
       currency = excluded.currency,
       sector = excluded.sector,
       industry = excluded.industry,
       country = excluded.country,
       icon_url = excluded.icon_url,
       index_ids = excluded.index_ids,
       earnings_next_date = excluded.earnings_next_date,
       earnings_date = excluded.earnings_date,
       values = excluded.values,
       source_version = excluded.source_version,
       unconfirmed_since = null,
       fetched_at = now()`,
    [
      rows.map((r) => r.symbol),
      rows.map((r) => r.name),
      rows.map((r) => r.market),
      rows.map((r) => r.currency),
      rows.map((r) => r.sector),
      rows.map((r) => r.industry),
      rows.map((r) => r.country),
      rows.map((r) => r.iconUrl),
      rows.map((r) => r.indexIds.join(',')),
      rows.map((r) => r.earningsNextDate),
      rows.map((r) => r.earningsDate),
      rows.map((r) => JSON.stringify(r.values)),
      sourceVersion,
    ],
  );
  return result.rowCount ?? 0;
};

/**
 * A symbol the provider stopped returning (delisted, renamed, or an inactive OTC name the screener
 * scan omits) has to leave the snapshot, or its last `values` -- extended-hours quotes included --
 * keep matching filters for as long as it has metrics. After a complete refresh, every stored
 * symbol outside `returned` is gone upstream, whatever `source_version` its row carries.
 *
 * Compared by symbol, not by `fetched_at`: an unchanged row is not rewritten, so its stamp is as
 * old as its content and says nothing about whether the provider still returns it. The anti-join
 * over `unnest` is a hash join; `<> all` over ~11k elements would compare every pair.
 */
export const deleteUnreturnedFundamentalsRows = async (
  db: DbQueryExecutor,
  returned: readonly string[],
): Promise<number> => {
  // An empty list would delete the whole table. The caller's prune floor already rules it out.
  if (returned.length === 0) return 0;
  const result = await db.query(
    `delete from public.scanner_fundamentals as stored
      where not exists (
        select 1 from unnest($1::text[]) as returned(symbol) where returned.symbol = stored.symbol
      )`,
    [returned],
  );
  return result.rowCount ?? 0;
};

/**
 * Marks the stored symbols a refresh did not return, when that refresh could not prove they are
 * gone (a short page, or fewer rows than the prune floor). Freshness is confirmed per run, so
 * without the mark this run would count these rows as current.
 *
 * The mark is the row's last confirmation, not this run's start: after a two-hour outage, a short
 * page must leave an omitted row two hours old. Call it before the run is recorded as succeeded,
 * so the newest succeeded run is the previous one. That run returned every unmarked row still
 * stored, or the row would already be marked or deleted; a row written since then has the newer
 * `fetched_at`. Only runs that record `rows_fetched` count: a run by code from before migration 042
 * (before a deploy, during a blue-green overlap, after a rollback) marked nothing, so it proves
 * nothing about the rows it left out, while the rows it did return carry its restamp in
 * `fetched_at`. A row keeps its first mark, and `upsertFundamentals` clears it when the symbol comes
 * back.
 */
export const markOmittedFundamentalsRows = async (
  db: DbQueryExecutor,
  returned: readonly string[],
): Promise<number> => {
  const result = await db.query(
    `update public.scanner_fundamentals as stored
        set unconfirmed_since = greatest(
              stored.fetched_at,
              (select max(started_at) from public.scanner_fundamentals_runs
                where status = 'succeeded' and rows_fetched is not null))
      where stored.unconfirmed_since is null
        and not exists (
          select 1 from unnest($1::text[]) as returned(symbol) where returned.symbol = stored.symbol
        )`,
    [returned],
  );
  return result.rowCount ?? 0;
};

export interface FundamentalsFreshness {
  symbols: number;
  fetchedAt: string | null;
  ageMs: number | null;
  lastRunStatus: string | null;
  lastRunError: string | null;
}

/**
 * The snapshot's age is the newest succeeded run's start, since an unchanged row is confirmed by
 * the run rather than rewritten. `max(fetched_at)` is the floor: a run whose writes committed
 * before it failed still stored what it fetched.
 */
export const selectFundamentalsFreshness = async (
  db: DbQueryExecutor,
): Promise<FundamentalsFreshness> => {
  const result = await db.query(
    `with confirmed as (
       select greatest(
         (select max(started_at) from public.scanner_fundamentals_runs where status = 'succeeded'),
         (select max(fetched_at) from public.scanner_fundamentals)
       ) as at
     )
     select
       (select count(*)::int from public.scanner_fundamentals) as symbols,
       (select at::text from confirmed) as fetched_at,
       (select extract(epoch from (now() - at)) * 1000 from confirmed) as age_ms,
       (select status from public.scanner_fundamentals_runs
         where finished_at is not null order by finished_at desc limit 1) as last_status,
       (select error from public.scanner_fundamentals_runs
         where finished_at is not null order by finished_at desc limit 1) as last_error`,
  );
  const row = (result.rows[0] ?? {}) as Record<string, unknown>;
  return {
    symbols: Number(row.symbols ?? 0),
    fetchedAt: row.fetched_at === null || row.fetched_at === undefined ? null : String(row.fetched_at),
    ageMs: row.age_ms === null || row.age_ms === undefined ? null : Number(row.age_ms),
    lastRunStatus: row.last_status === null || row.last_status === undefined ? null : String(row.last_status),
    lastRunError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
  };
};

// --- Symbol directory ---------------------------------------------------------------------------
//
// The searchable instrument index behind the chart's Symbol search dialog. Kept apart from
// `scanner_fundamentals` because that snapshot filters to `type = 'stock'` (no ETFs) and refreshes
// on a scan cadence; search wants every chartable instrument and changes by the hour, not the
// minute.

/** The periods TradingView publishes a fund's NAV total return for. */
export type NavTotalReturnPeriod = '1M' | '3M' | 'YTD' | '1Y' | '3Y' | '5Y';

/** Percent per period; a period the provider left blank is null rather than absent. */
export type NavTotalReturn = Record<NavTotalReturnPeriod, number | null>;

/**
 * Builds the six-period object from a per-period reader, or null when every period is blank.
 *
 * Shared by the provider parser and the jsonb reader so both apply the same "all blank means no
 * returns" rule. The writer relies on it: a row with no returns reaches the table as SQL NULL, so
 * NULL is the column's one spelling of "no NAV series".
 */
export const readNavTotalReturn = (
  readPeriod: (period: NavTotalReturnPeriod) => number | null,
): NavTotalReturn | null => {
  const returns: NavTotalReturn = {
    '1M': readPeriod('1M'),
    '3M': readPeriod('3M'),
    YTD: readPeriod('YTD'),
    '1Y': readPeriod('1Y'),
    '3Y': readPeriod('3Y'),
    '5Y': readPeriod('5Y'),
  };
  return Object.values(returns).some((value) => value !== null) ? returns : null;
};

export interface SymbolDirectoryRow {
  symbol: string;
  name: string;
  exchange: string;
  instrumentType: string;
  /** Subtype tokens such as `etf` or `closedend`; empty when the provider sent none (every dr). */
  typespecs: string[];
  currency: string;
  country: string | null;
  iconUrl: string | null;
  marketCap: number | null;
  /** Null when every period is blank -- every stock and depositary receipt, and some funds. */
  navTotalReturn: NavTotalReturn | null;
  /** Not stored: the identity pass matches a share to its foreign listings by it. */
  isin: string | null;
}

/**
 * Search renders identity only, so a keystroke never carries the fund return figures or the
 * subtype the details pane decides its block kind with.
 */
export interface SymbolDirectoryMatch
  extends Omit<SymbolDirectoryRow, 'navTotalReturn' | 'typespecs' | 'isin'> {
  /** Relevance tier; lower wins. Mirrors the client's `SYMBOL_MATCH_TIER`. */
  tier: number;
}

/**
 * A started run, carrying the database clock reading that began it.
 *
 * `startedAt` is the cutoff the prune compares against, and it has to be sourced here rather than
 * from `new Date()` in the caller. `upsertSymbolDirectory` stamps `fetched_at` with the database's
 * `now()`, so an app-clock cutoff would put two different clocks on either side of the predicate: a
 * Node process whose clock led Postgres by more than one refresh takes would see every row it had
 * just written as stale and prune the whole directory, leaving symbol search empty until the next
 * successful run. `started_at` defaults to `now()`, so returning it costs nothing.
 */
export interface SymbolDirectoryRun {
  id: number;
  startedAt: Date;
}

export const startSymbolDirectoryRun = async (
  db: DbQueryExecutor,
  sourceVersion: string,
): Promise<SymbolDirectoryRun> => {
  const result = await db.query(
    `insert into public.symbol_directory_runs (source_version) values ($1) returning id, started_at`,
    [sourceVersion],
  );
  const row = result.rows[0] as { id: number; started_at: Date | string };
  return { id: Number(row.id), startedAt: new Date(row.started_at) };
};

export const finishSymbolDirectoryRun = async (
  db: DbQueryExecutor,
  id: number,
  outcome: { status: 'succeeded' | 'failed'; rowsWritten?: number; error?: string },
): Promise<void> => {
  await db.query(
    `update public.symbol_directory_runs
        set status = $2, rows_written = $3, error = $4, finished_at = now()
      where id = $1`,
    [id, outcome.status, outcome.rowsWritten ?? 0, outcome.error?.slice(0, 1_000) ?? null],
  );
};

/**
 * The 6h identity refresh.
 *
 * `sector`, `industry` and `classification_fetched_at` are deliberately absent from both the insert
 * column list and the `do update set` list: they are owned by the 48h classification pass, and an
 * `INSERT ... ON CONFLICT DO UPDATE SET <explicit list>` never touches a column named in neither.
 * Adding them here to "keep the statement complete" would blank every classification in the table
 * every six hours.
 *
 * `nav_total_return` is the opposite case: this pass owns it, and it is overwritten rather than
 * coalesced. The figures move every trading day, so keeping an old value through a blank response
 * would show a wrong number, while null only hides the details pane's Total toggle -- which is what
 * TradingView does when all six periods are blank. A row without returns is sent as SQL NULL, never
 * as the JSON text `null`, which would store a jsonb null: two spellings of "no NAV series" that
 * `is null` tells apart.
 *
 * `instrument_typespecs` is identity too, owned and overwritten here like `instrument_type`. It
 * travels as one comma-joined string per row and is split back with `string_to_array`: `unnest`
 * flattens a 2-D `text[][]` into one list of tokens, and JSON text would need a per-row
 * `jsonb_array_elements_text` subquery plus a `coalesce`, because an empty JSON array aggregates to
 * NULL. `string_to_array('', ',')` is `'{}'`, so a row with no tokens stores an empty array and
 * NULL stays reserved for rows no v2 pass has written. The parser drops any token holding a comma.
 *
 * `home_exchange` and `listings_fetched_at` are owned here as well, but only by a pass that read
 * the global listing table. `homeExchanges` is that pass's answer for every row, keyed by symbol; a
 * symbol absent from it has no such listing and is stored as null. `null` in its place means the
 * table could not be read, and both columns then keep what the last pass that could read it wrote.
 */
export const upsertSymbolDirectory = async (
  db: DbQueryExecutor,
  rows: readonly SymbolDirectoryRow[],
  sourceVersion: string,
  homeExchanges: ReadonlyMap<string, string> | null = null,
): Promise<number> => {
  if (rows.length === 0) return 0;
  const result = await db.query(
    `insert into public.symbol_directory
       (symbol, name, exchange, instrument_type, currency, country, icon_url, market_cap,
        nav_total_return, instrument_typespecs, source_version, fetched_at,
        home_exchange, listings_fetched_at)
     select symbol, name, exchange, instrument_type, currency, country, icon_url, market_cap,
            nav_total_return::jsonb, string_to_array(instrument_typespecs, ','), $9, now(),
            home_exchange, case when $13::boolean then now() end
       from unnest(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
         $8::double precision[], $10::text[], $11::text[], $12::text[]
       ) as rows(symbol, name, exchange, instrument_type, currency, country, icon_url, market_cap,
                 nav_total_return, instrument_typespecs, home_exchange)
     on conflict (symbol) do update set
       name = excluded.name,
       exchange = excluded.exchange,
       instrument_type = excluded.instrument_type,
       instrument_typespecs = excluded.instrument_typespecs,
       currency = excluded.currency,
       country = excluded.country,
       icon_url = excluded.icon_url,
       market_cap = excluded.market_cap,
       nav_total_return = excluded.nav_total_return,
       source_version = excluded.source_version,
       fetched_at = now(),
       home_exchange = case when $13::boolean then excluded.home_exchange
                            else symbol_directory.home_exchange end,
       listings_fetched_at = case when $13::boolean then excluded.listings_fetched_at
                                  else symbol_directory.listings_fetched_at end`,
    [
      rows.map((r) => r.symbol),
      rows.map((r) => r.name),
      rows.map((r) => r.exchange),
      rows.map((r) => r.instrumentType),
      rows.map((r) => r.currency),
      rows.map((r) => r.country),
      rows.map((r) => r.iconUrl),
      rows.map((r) => r.marketCap),
      sourceVersion,
      rows.map((r) => (r.navTotalReturn === null ? null : JSON.stringify(r.navTotalReturn))),
      rows.map((r) => r.typespecs.join(',')),
      rows.map((r) => homeExchanges?.get(r.symbol) ?? null),
      homeExchanges !== null,
    ],
  );
  return result.rowCount ?? 0;
};

/**
 * A delisted symbol has to leave the directory or search keeps offering a chart that cannot load.
 * The refresh is a full snapshot, so anything the newest successful run did not write is gone
 * upstream. Scoped by `source_version` so a shape change cannot strand old rows either.
 *
 * `fetchedBefore` must be a database clock reading -- take it from `startSymbolDirectoryRun`, never
 * from `new Date()`. `fetched_at` is written as `now()`, so an app-clock cutoff compares two
 * unsynchronised clocks and a fast app clock empties the table.
 */
export const deleteStaleSymbolDirectoryRows = async (
  db: DbQueryExecutor,
  sourceVersion: string,
  fetchedBefore: Date,
): Promise<number> => {
  const result = await db.query(
    `delete from public.symbol_directory
      where source_version <> $1 or fetched_at < $2`,
    [sourceVersion, fetchedBefore],
  );
  return result.rowCount ?? 0;
};

/**
 * Ranked lookup for one query.
 *
 * The `case` tiers mirror `features/chart/lib/symbol-search-ranking.ts` so the server and the
 * browser agree on what "most relevant" means: exact ticker, exact name, ticker prefix, name
 * prefix, name-word prefix, then the substring fallbacks. Inside a tier, market cap decides -- that
 * is the popularity signal the old client-only ranking never had, and it is what puts `TSLA` above
 * an illiquid listing that merely shares the prefix.
 *
 * `like` needs its own metacharacters escaped: an unescaped `%` in user input would match the whole
 * directory.
 */
export const searchSymbolDirectory = async (
  db: DbQueryExecutor,
  query: string,
  limit: number,
): Promise<SymbolDirectoryMatch[]> => {
  const normalized = query.trim().toUpperCase();
  if (normalized.length === 0) return [];

  const result = await db.query(
    `with q as (
       select $1::text as up, replace(replace(replace($1::text, '\\', '\\\\'), '%', '\\%'), '_', '\\_') as pattern
     )
     select symbol, name, exchange, instrument_type, currency, country, icon_url, market_cap,
            case
              when symbol = q.up                                       then 0
              when upper(name) = q.up                                  then 1
              when symbol like q.pattern || '%'                        then 10
              when upper(name) like q.pattern || '%'                   then 30
              when upper(name) like '% ' || q.pattern || '%'           then 40
              when symbol like '%' || q.pattern || '%'                 then 50
              else 60
            end as tier
       from public.symbol_directory, q
      where symbol like '%' || q.pattern || '%'
         or upper(name) like '%' || q.pattern || '%'
      order by tier asc, market_cap desc nulls last, length(symbol) asc, symbol asc
      limit $2`,
    [normalized, limit],
  );

  return result.rows.map((row) => {
    const record = row as {
      symbol: string;
      name: string;
      exchange: string;
      instrument_type: string;
      currency: string;
      country: string | null;
      icon_url: string | null;
      market_cap: number | null;
      tier: number;
    };
    return {
      symbol: record.symbol,
      name: record.name,
      exchange: record.exchange,
      instrumentType: record.instrument_type,
      currency: record.currency,
      country: record.country,
      iconUrl: record.icon_url,
      marketCap: record.market_cap,
      tier: Number(record.tier),
    };
  });
};

export interface SymbolDirectoryFreshness {
  symbols: number;
  fetchedAt: string | null;
  ageMs: number | null;
}

export const selectSymbolDirectoryFreshness = async (
  db: DbQueryExecutor,
): Promise<SymbolDirectoryFreshness> => {
  const result = await db.query(
    `select
       (select count(*)::int from public.symbol_directory) as symbols,
       (select max(fetched_at)::text from public.symbol_directory) as fetched_at,
       (select extract(epoch from (now() - max(fetched_at))) * 1000 from public.symbol_directory) as age_ms`,
  );
  const row = result.rows[0] as
    | { symbols: number | null; fetched_at: string | null; age_ms: number | null }
    | undefined;
  return {
    symbols: Number(row?.symbols ?? 0),
    fetchedAt: row?.fetched_at ?? null,
    ageMs: row?.age_ms === null || row?.age_ms === undefined ? null : Number(row.age_ms),
  };
};

//
// Classification: sector and industry for the directory's instruments.
//
// Written by a worker on its own 48h cadence and read one symbol at a time by the chart's details
// pane. The rows live on `symbol_directory` rather than in a table of their own because they
// describe exactly the instruments that table already lists; a parallel table would need the same
// key, the same prune and the same instrument-class rules, and would drift from all three.

export interface SymbolClassificationRow {
  symbol: string;
  sector: string | null;
  industry: string | null;
}

/**
 * What the details pane reads for one symbol. `instrumentType`, `typespecs` and `navTotalReturn`
 * ride along although the 6h identity pass writes them, not the classification pass: the pane asks
 * one question per charted symbol, and a second endpoint would double that round trip.
 * `instrumentType` and `typespecs` are what the pane applies TradingView's ETF rule to.
 */
export interface SymbolClassificationMatch extends SymbolClassificationRow {
  instrumentType: string;
  /**
   * Empty for a depositary receipt. `null` for a row no v2 identity pass has written yet: the
   * column is NULL until then, and reading it as `[]` would make every fund look like a non-ETF.
   */
  typespecs: string[] | null;
  classificationFetchedAt: string | null;
  navTotalReturn: NavTotalReturn | null;
}

/**
 * Returns only the id, unlike `startSymbolDirectoryRun`, which also returns the database clock.
 * That timestamp exists so the directory's prune can compare against `fetched_at` on the same
 * clock; this pass has no prune and compares nothing, so carrying it here would be dead weight.
 */
export const startSymbolClassificationRun = async (
  db: DbQueryExecutor,
  sourceVersion: string,
): Promise<number> => {
  const result = await db.query(
    `insert into public.symbol_classification_runs (source_version) values ($1) returning id`,
    [sourceVersion],
  );
  return Number((result.rows[0] as { id: number }).id);
};

export const finishSymbolClassificationRun = async (
  db: DbQueryExecutor,
  id: number,
  outcome: { status: 'succeeded' | 'failed'; rowsWritten?: number; error?: string },
): Promise<void> => {
  await db.query(
    `update public.symbol_classification_runs
        set status = $2, rows_written = $3, error = $4, finished_at = now()
      where id = $1`,
    [id, outcome.status, outcome.rowsWritten ?? 0, outcome.error?.slice(0, 1_000) ?? null],
  );
};

/**
 * One statement, columnar arrays, joined on the primary key.
 *
 * Deliberately an `update ... from` and not an upsert: the directory owns which symbols exist, and
 * a classification row for a symbol the directory has not listed is not a symbol this stack can
 * chart. Such a row is silently skipped rather than inserted, so classification can never resurrect
 * a delisted ticker the prune just removed.
 *
 * `coalesce(nullif(...))` keeps the previous value when the provider sends a blank: an empty field
 * is far more often a gap in one response than a company genuinely losing its sector, and the prune
 * already handles real disappearance by deleting the row outright. `classification_fetched_at`
 * advances unconditionally, because it answers "when did we last check", not "when did this change"
 * -- gating it on a difference would freeze the freshness signal for the ~99% of rows that never
 * move.
 */
export const updateSymbolClassification = async (
  db: DbQueryExecutor,
  rows: readonly SymbolClassificationRow[],
): Promise<number> => {
  if (rows.length === 0) return 0;
  const result = await db.query(
    `update public.symbol_directory as directory
        set sector = coalesce(nullif(incoming.sector, ''), directory.sector),
            industry = coalesce(nullif(incoming.industry, ''), directory.industry),
            classification_fetched_at = now()
       from unnest($1::text[], $2::text[], $3::text[]) as incoming(symbol, sector, industry)
      where directory.symbol = incoming.symbol`,
    [rows.map((r) => r.symbol), rows.map((r) => r.sector), rows.map((r) => r.industry)],
  );
  return result.rowCount ?? 0;
};

/**
 * Reads the stored jsonb back into the six-period shape. Defensive because the column is untyped
 * jsonb: a period that is missing or not a finite number reads as null, and an object with nothing
 * usable reads as null, so the caller never has to tell "no returns" from "unusable returns".
 */
const storedNavTotalReturn = (value: unknown): NavTotalReturn | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const stored = new Map<string, unknown>(Object.entries(value));
  return readNavTotalReturn((period) => {
    const entry = stored.get(period);
    return typeof entry === 'number' && Number.isFinite(entry) ? entry : null;
  });
};

/**
 * node-postgres parses `text[]` into a string array and NULL into null. NULL is a row no v2 pass has
 * written yet and stays `null`, so the caller can tell "not fetched" from "no tokens" (`'{}'`, a
 * depositary receipt) and fall back to its own source instead of misreading every fund.
 */
const storedTypespecs = (value: unknown): string[] | null =>
  Array.isArray(value)
    ? value.filter((token): token is string => typeof token === 'string' && token.length > 0)
    : null;

/**
 * Per-symbol lookup for the details pane.
 *
 * Every directory row that matches is returned, classified or not: the pane decides between its
 * stock "Performance" and ETF "Returns" blocks from `instrumentType` and `typespecs`, and it needs
 * them for a listing the 48h classification pass has not reached as much as for one it has. A
 * symbol the directory does not list is absent, which tells the caller to fall back to its own
 * sources.
 */
export const selectSymbolClassification = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
): Promise<SymbolClassificationMatch[]> => {
  if (symbols.length === 0) return [];
  const result = await db.query(
    `select symbol, instrument_type, instrument_typespecs, sector, industry,
            classification_fetched_at::text as classification_fetched_at, nav_total_return
       from public.symbol_directory
      where symbol = any($1::text[])`,
    [symbols],
  );
  return result.rows.map((row) => {
    const record = row as {
      symbol: string;
      instrument_type: string;
      instrument_typespecs: unknown;
      sector: string | null;
      industry: string | null;
      classification_fetched_at: string | null;
      nav_total_return: unknown;
    };
    return {
      symbol: record.symbol,
      instrumentType: record.instrument_type,
      typespecs: storedTypespecs(record.instrument_typespecs),
      sector: record.sector,
      industry: record.industry,
      classificationFetchedAt: record.classification_fetched_at,
      navTotalReturn: storedNavTotalReturn(record.nav_total_return),
    };
  });
};
