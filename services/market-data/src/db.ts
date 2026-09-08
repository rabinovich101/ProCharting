import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  STOCK_ADJUSTMENT_CHECK_INTERVAL_MS,
  StockAdjustmentPendingError,
} from './stock-adjustment-types.ts';
import {
  validateCandle,
  venueAllowsNonPositivePrices,
  type Candle,
  type SourcedCandle,
  type Venue,
} from './types.ts';
import type { Interval } from './intervals.ts';

const { Pool } = pg;

// int8 (time columns) comes back as a string by default; epoch-millisecond
// values fit safely in a JS number.
pg.types.setTypeParser(20, (value: string) => Number(value));

export type Db = pg.Pool;
export type DbQueryExecutor = Pick<Db, 'query'>;
export type FetchProvider = 'yahoo' | 'alpaca';

/** Reject responses fetched before a whole-symbol repair, including in-flight old pages. */
export const assertStockAdjustmentEpoch = async (
  db: DbQueryExecutor,
  symbol: string,
  expected: number,
  lock = false,
): Promise<void> => {
  const result = await db.query<{
    epoch: number;
    pending: boolean;
    lease_token: string | null;
    fresh: boolean;
  }>(
    `select epoch, pending, lease_token,
       checked_at > clock_timestamp() - $2 * interval '1 millisecond' as fresh from public.stock_adjustment_state
     where symbol = $1${lock ? ' for share' : ''}`,
    [symbol, STOCK_ADJUSTMENT_CHECK_INTERVAL_MS],
  );
  const state = result.rows[0];
  if (
    !state ||
    state.epoch !== expected ||
    state.pending ||
    (lock && (!state.fresh || state.lease_token !== null))
  ) {
    throw new StockAdjustmentPendingError(state?.epoch ?? expected);
  }
};

const LEGACY_YAHOO_INTRADAY_INTERVAL_MS: Partial<Record<Interval, number>> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
};

/**
 * Stored rows no longer carry Yahoo's `regularMarketTime`, so the read boundary
 * can only remove the conservative legacy fingerprint: a Yahoo/legacy flat,
 * zero-volume row whose timestamp disagrees with every real phase in the same
 * series. Some split-session exchanges legitimately use multiple hourly phases.
 *
 * The phase lookup intentionally reads the full series and the predicate is
 * inserted before ORDER BY/LIMIT. That means an arbitrarily polluted tail cannot
 * displace genuine bars, while external and SIP rows are never classified by a
 * Yahoo-specific heuristic. The phase lookup fails open when no reference row
 * exists, and known-phase flat rows also survive because their provenance is
 * ambiguous without the original response metadata.
 */
const canonicalCandlePredicate = (
  candleAlias: string,
  interval: Interval,
  symbolSql: string,
): string => {
  const verified = (alias: string): string => `($1 <> 'stocks' or
    ${alias}.adjustment_epoch = (select epoch from public.stock_adjustment_state
      where symbol = ${symbolSql} and signature is not null and not pending))`;
  const intervalMs = LEGACY_YAHOO_INTRADAY_INTERVAL_MS[interval];
  if (intervalMs === undefined) return verified(candleAlias);

  const isFlatZeroVolume = (alias: string): string =>
    `${alias}.volume = 0 and ${alias}.open = ${alias}.high and ` +
    `${alias}.open = ${alias}.low and ${alias}.open = ${alias}.close`;

  const realReferenceWhere = (alias: string): string => `${alias}.venue = $1
           and ${alias}.symbol = ${symbolSql}
           and ${alias}.interval = $3
           and ${verified(alias)}
           and ${alias}.source_provider in ('yahoo', 'legacy')
           and not (${isFlatZeroVolume(alias)})`;
  const hasReferencePhase = `exists (
        select 1
          from public.market_candles as reference
         where ${realReferenceWhere('reference')}
      )`;
  const matchesReferencePhase = `exists (
        select 1
          from public.market_candles as reference
         where ${realReferenceWhere('reference')}
           and mod(reference.time, ${String(intervalMs)}) =
               mod(${candleAlias}.time, ${String(intervalMs)})
      )`;

  return `${verified(candleAlias)} and not (
    ${candleAlias}.source_provider in ('yahoo', 'legacy')
    and ${isFlatZeroVolume(candleAlias)}
    and ${hasReferencePhase}
    and not ${matchesReferencePhase}
  )`;
};

export const createDb = (databaseUrl: string, max: number): Db =>
  new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
  });

export const healthCheck = async (db: Db): Promise<boolean> => {
  try {
    // Validate the deployed schema, not only the TCP connection. A service
    // without the latest migrations must fail readiness instead of accepting
    // durable jobs that its worker cannot claim.
    await db.query(
      `select run.engine_version, run.strategy_language, run.strategy_source,
              run.lowered_strategy_source, run.start_time, run.end_before,
              target.ordinal, result.status, trade.trade_ordinal, trade.trade,
              fetch_window.claim_token, fetch_window.adjustment_epoch, fetch_window.claim_bucket_start,
              ingestion.adjustment_epoch,
              fetch_window.claim_expires_at, candle.source_provider, candle.adjustment_epoch,
              candle_revision.revision, candle_revision.updated_at,
              adjustment.epoch, adjustment.split_events, adjustment.pending,
              adjustment.lease_token, adjustment.lease_expires_at, adjustment_audit.replacements
         from public.strategy_backtest_runs as run
         cross join public.strategy_backtest_targets as target
         cross join public.strategy_backtest_results as result
         cross join public.strategy_backtest_trades as trade
         cross join public.market_candles as candle
         cross join public.market_candle_revisions as candle_revision
         cross join public.market_fetch_windows as fetch_window
         cross join public.market_ingestion_state as ingestion
         cross join public.stock_adjustment_state as adjustment
         cross join public.stock_adjustment_audit as adjustment_audit
        limit 0`,
    );
    const capabilities = await db.query(
      `with run_constraints as (
         select conname, contype, convalidated,
                regexp_replace(
                  regexp_replace(
                    lower(pg_catalog.pg_get_constraintdef(oid, true)),
                    '::text',
                    '',
                    'g'
                  ),
                  '[[:space:]]+',
                  '',
                  'g'
                ) as canonical_definition
           from pg_catalog.pg_constraint
          where conrelid = 'public.strategy_backtest_runs'::regclass
       ), run_columns as (
         select column_name, data_type, is_nullable,
                regexp_replace(
                  lower(coalesce(column_default, '')),
                  '::text',
                  '',
                  'g'
                ) as canonical_default
           from information_schema.columns
          where table_schema = 'public'
            and table_name = 'strategy_backtest_runs'
            and column_name in ('strategy_language', 'lowered_strategy_source')
       )
       select exists (
         select 1
           from run_columns
          where column_name = 'strategy_language'
            and data_type = 'text'
            and is_nullable = 'NO'
            and canonical_default = '''proscript'''
       ) as strategy_language_column_ready,
       exists (
         select 1
           from run_columns
          where column_name = 'lowered_strategy_source'
            and data_type = 'text'
            and is_nullable = 'YES'
            and canonical_default = ''
       ) as lowered_source_column_ready,
       not exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_full_daily'
       ) as all_timeframes_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_date_window'
            and contype = 'c'
            and convalidated
       ) as date_windows_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_bars_v2'
            and contype = 'c'
            and convalidated
       ) as large_bar_windows_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_language'
            and contype = 'c'
            and convalidated
            and canonical_definition =
              'check(strategy_language=any(array[''proscript'',''python'']))'
       ) as strategy_languages_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_python_selected_scope'
            and contype = 'c'
            and convalidated
            and canonical_definition =
              'check(strategy_language<>''python''orscope=''selected'')'
       ) as python_scope_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_lowered_source'
            and contype = 'c'
            and convalidated
            and canonical_definition =
              'check(strategy_language=''python''andlowered_strategy_sourceisnotnullandbtrim(lowered_strategy_source)<>''''andoctet_length(lowered_strategy_source)>=1andoctet_length(lowered_strategy_source)<=100000orstrategy_language=''proscript''andlowered_strategy_sourceisnull)'
       ) as python_lowering_ready,
       exists (
         select 1
           from run_constraints
          where conname = 'strategy_backtest_runs_language_engine'
            and contype = 'c'
            and convalidated
            and canonical_definition =
              'check(strategy_language=''python''andengine_version=''python-ast-v1+proscript-v2''orstrategy_language=''proscript''and(engine_version=any(array[''proscript-v1'',''proscript-v2''])))'
       ) as python_engine_ready,
       (
         select count(*) = 3
           from pg_catalog.pg_trigger
          where tgrelid = 'public.market_candles'::regclass
            and tgname in (
              'market_candles_revision_insert',
              'market_candles_revision_update',
              'market_candles_revision_delete'
            )
            and tgenabled <> 'D'
            and not tgisinternal
       ) as candle_revision_triggers_ready`,
    );
    const capabilityRow = capabilities.rows[0] as
      | {
          all_timeframes_ready?: boolean;
          date_windows_ready?: boolean;
          large_bar_windows_ready?: boolean;
          strategy_language_column_ready?: boolean;
          lowered_source_column_ready?: boolean;
          strategy_languages_ready?: boolean;
          python_scope_ready?: boolean;
          python_lowering_ready?: boolean;
          python_engine_ready?: boolean;
          candle_revision_triggers_ready?: boolean;
        }
      | undefined;
    return (
      capabilityRow?.all_timeframes_ready === true &&
      capabilityRow.date_windows_ready === true &&
      capabilityRow.large_bar_windows_ready === true &&
      capabilityRow.strategy_language_column_ready === true &&
      capabilityRow.lowered_source_column_ready === true &&
      capabilityRow.strategy_languages_ready === true &&
      capabilityRow.python_scope_ready === true &&
      capabilityRow.python_lowering_ready === true &&
      capabilityRow.python_engine_ready === true &&
      capabilityRow.candle_revision_triggers_ready === true
    );
  } catch {
    return false;
  }
};

export interface CandleUpsertResult {
  changed: number;
  rejected: number;
}

const upsertCandlesWithExecutor = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
  adjustmentEpoch?: number,
): Promise<CandleUpsertResult> => {
  if (candles.length === 0) return { changed: 0, rejected: 0 };

  const times: number[] = [];
  const opens: number[] = [];
  const highs: number[] = [];
  const lows: number[] = [];
  const closes: number[] = [];
  const volumes: number[] = [];
  const sourceProviders: string[] = [];
  for (const candle of candles) {
    const reason = validateCandle(candle, {
      allowNonPositivePrices: venueAllowsNonPositivePrices(venue),
    });
    if (reason !== null) {
      throw new Error(`Invalid candle at time ${String(candle.time)}: ${reason}.`);
    }
    times.push(candle.time);
    opens.push(candle.open);
    highs.push(candle.high);
    lows.push(candle.low);
    closes.push(candle.close);
    volumes.push(candle.volume);
    sourceProviders.push(candle.sourceProvider);
  }

  // Same-source restatements self-repair, while the explicit rank makes the
  // final row order-independent across concurrent Yahoo, SIP, and external
  // writers on the same epoch. A verified basis replaces any obsolete basis.
  const upsertSql = `insert into public.market_candles as existing
       (venue, symbol, interval, time, open, high, low, close, volume, source_provider, adjustment_epoch)
     select $1, $2, $3, t, o, h, l, c, v, source_provider, $11::bigint
       from unnest(
         $4::bigint[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
         $9::float8[], $10::text[]
       ) as rows(t, o, h, l, c, v, source_provider)
     on conflict (venue, symbol, interval, time) do update set
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume,
       source_provider = excluded.source_provider,
       adjustment_epoch = excluded.adjustment_epoch
     where (($11::bigint is not null and existing.adjustment_epoch is distinct from $11)
       or case excluded.source_provider
             when 'external' then 0
             when 'legacy' then 1
             when 'yahoo' then 2
             when 'alpaca_sip' then 3
             else -1
           end >=
           case existing.source_provider
             when 'external' then 0
             when 'legacy' then 1
             when 'yahoo' then 2
             when 'alpaca_sip' then 3
             else 4
           end)
       and row(
             existing.open, existing.high, existing.low, existing.close,
             existing.volume, existing.source_provider, existing.adjustment_epoch
           ) is distinct from row(
             excluded.open, excluded.high, excluded.low, excluded.close,
             excluded.volume, excluded.source_provider, excluded.adjustment_epoch
           )`;
  let acceptedIndexes = times.map((_, index) => index);
  let rejected = 0;
  if (interval === '1w' || interval === '1M') {
    await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      JSON.stringify([venue, symbol, interval]),
    ]);

    // A provider response can temporarily contain less of the forming period
    // than an earlier response. Classify every candidate while the series lock
    // is held and before deleting a moved key: ON CONFLICT only sees an exact
    // primary key and therefore cannot protect a richer differently-keyed row.
    const rejectedResult = await db.query(
      `select distinct incoming.ordinality::int as ordinality
         from unnest(
           $4::bigint[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
           $9::float8[], $10::text[]
         ) with ordinality as incoming(t, o, h, l, c, v, source_provider, ordinality)
        where exists (
          select 1
            from public.market_candles as stored
           where stored.venue = $1 and stored.symbol = $2 and stored.interval = $3
              and ($11::bigint is null or stored.adjustment_epoch = $11)
             and date_trunc(
                   case when $3 = '1w' then 'week' else 'month' end,
                   timezone('UTC', to_timestamp(stored.time / 1000.0))
                 ) = date_trunc(
                   case when $3 = '1w' then 'week' else 'month' end,
                   timezone('UTC', to_timestamp(incoming.t / 1000.0))
                 )
             and (
               case incoming.source_provider
                 when 'external' then 0
                 when 'legacy' then 1
                 when 'yahoo' then 2
                 when 'alpaca_sip' then 3
                 else -1
               end <
               case stored.source_provider
                 when 'external' then 0
                 when 'legacy' then 1
                 when 'yahoo' then 2
                 when 'alpaca_sip' then 3
                 else 4
               end
               or (
                 incoming.source_provider = 'yahoo'
                 and stored.source_provider = 'yahoo'
                 and date_trunc(
                       case when $3 = '1w' then 'week' else 'month' end,
                       timezone('UTC', to_timestamp(incoming.t / 1000.0))
                     ) = date_trunc(
                       case when $3 = '1w' then 'week' else 'month' end,
                       timezone('UTC', statement_timestamp())
                     )
                 and (
                   incoming.t > stored.time
                   or (incoming.t = stored.time and incoming.o <> stored.open)
                   or incoming.h < stored.high
                   or incoming.l > stored.low
                   or incoming.v < stored.volume
                 )
               )
             )
        )`,
      [
        venue,
        symbol,
        interval,
        times,
        opens,
        highs,
        lows,
        closes,
        volumes,
        sourceProviders,
        adjustmentEpoch ?? null,
      ],
    );
    const rejectedOrdinals = new Set(
      rejectedResult.rows.map((row: Record<string, unknown>) => Number(row.ordinality) - 1),
    );
    acceptedIndexes = acceptedIndexes.filter((index) => !rejectedOrdinals.has(index));
    rejected = times.length - acceptedIndexes.length;
    if (rejected > 0) {
      console.warn(
        `[market-data] rejected ${String(rejected)} regressive period candle(s) ` +
          `for ${venue}:${symbol} ${interval}`,
      );
    }
    if (acceptedIndexes.length === 0) return { changed: 0, rejected };
  }

  const selectAccepted = <T>(values: readonly T[]): T[] =>
    acceptedIndexes.map((index) => values[index]);
  const upsertValues = [
    venue,
    symbol,
    interval,
    selectAccepted(times),
    selectAccepted(opens),
    selectAccepted(highs),
    selectAccepted(lows),
    selectAccepted(closes),
    selectAccepted(volumes),
    selectAccepted(sourceProviders),
    adjustmentEpoch ?? null,
  ];
  if (venue === 'stocks' && adjustmentEpoch !== undefined) {
    await db.query(
      `with incoming as materialized (
         select * from unnest($4::bigint[], $5::float8[], $6::float8[], $7::float8[],
           $8::float8[], $9::float8[], $10::text[]) as rows(t, o, h, l, c, v, provider)
       ), originals as materialized (
         select stored.*, incoming.t, incoming.o, incoming.h, incoming.l,
           incoming.c, incoming.v, incoming.provider
         from public.market_candles as stored join incoming on
           stored.time = incoming.t or ($3 in ('1w', '1M') and
             date_trunc(case $3 when '1w' then 'week' else 'month' end,
               timezone('UTC', to_timestamp(stored.time / 1000.0))) =
             date_trunc(case $3 when '1w' then 'week' else 'month' end,
               timezone('UTC', to_timestamp(incoming.t / 1000.0))))
         where stored.venue = $1 and stored.symbol = $2 and stored.interval = $3
           and stored.adjustment_epoch is distinct from $11::bigint
           and row(stored.time, stored.open, stored.high, stored.low, stored.close,
             stored.volume, stored.source_provider) is distinct from
             row(incoming.t, incoming.o, incoming.h, incoming.l, incoming.c,
               incoming.v, incoming.provider)
         for update of stored
       ) insert into public.stock_adjustment_audit (symbol, epoch, interval, signature, replacements)
         select $2, $11, $3,
           (select signature from public.stock_adjustment_state where symbol = $2),
           jsonb_agg(jsonb_build_object(
             'original', jsonb_build_object('time', time, 'open', open, 'high', high,
               'low', low, 'close', close, 'volume', volume, 'sourceProvider', source_provider,
               'adjustmentEpoch', adjustment_epoch),
             'replacement', jsonb_build_object('time', t, 'open', o, 'high', h,
               'low', l, 'close', c, 'volume', v, 'sourceProvider', provider)))
         from originals having count(*) > 0`,
      upsertValues,
    );
  }
  if (interval === '1w' || interval === '1M') {
    const acceptedTimes = acceptedIndexes.map((index) => times[index]);
    await db.query(
      `delete from public.market_candles
        where venue = $1 and symbol = $2 and interval = $3
          and time <> all($4::bigint[])
          and date_trunc($5, timezone('UTC', to_timestamp(time / 1000.0))) in (
            select date_trunc($5, timezone('UTC', to_timestamp(t / 1000.0)))
              from unnest($4::bigint[]) as incoming(t)
          )`,
      [venue, symbol, interval, acceptedTimes, interval === '1w' ? 'week' : 'month'],
    );
  }
  const result = await db.query(upsertSql, upsertValues);
  return { changed: result.rowCount ?? 0, rejected };
};

/**
 * Use only with a client whose caller already opened a transaction. This keeps
 * quarantine restoration and its audit update in the same transaction while
 * sharing the period-key serialization used by ordinary ingest.
 */
export const upsertCandlesInTransactionDetailed = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
): Promise<CandleUpsertResult> => upsertCandlesWithExecutor(db, venue, symbol, interval, candles);

export const upsertCandlesInTransaction = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
): Promise<number> =>
  (await upsertCandlesInTransactionDetailed(db, venue, symbol, interval, candles)).changed;

export const upsertCandlesDetailed = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
  adjustmentEpoch?: number,
): Promise<CandleUpsertResult> => {
  if (candles.length === 0) return { changed: 0, rejected: 0 };
  if (interval !== '1w' && interval !== '1M' && adjustmentEpoch === undefined) {
    return upsertCandlesWithExecutor(db, venue, symbol, interval, candles);
  }

  // A calendar period's key can move: the first poll of a week may see only the
  // forming row, and a later poll adds the settled period-open bar ahead of it.
  // Deleting that stale key and inserting its replacement must be one atomic
  // operation. The transaction prevents a failed insert from losing the old
  // period, while the per-series advisory lock serializes concurrent key moves
  // before the calendar-period unique index checks the replacement.
  const client = await db.connect();
  let discardClient = false;
  try {
    await client.query('begin');
    if (adjustmentEpoch !== undefined) {
      await assertStockAdjustmentEpoch(client, symbol, adjustmentEpoch, true);
    }
    const result = await upsertCandlesWithExecutor(
      client,
      venue,
      symbol,
      interval,
      candles,
      adjustmentEpoch,
    );
    await client.query('commit');
    return result;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      // Preserve the operation's original failure and discard a connection
      // whose transactional state could not be restored.
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
};

export const upsertCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
  adjustmentEpoch?: number,
): Promise<number> =>
  (await upsertCandlesDetailed(db, venue, symbol, interval, candles, adjustmentEpoch)).changed;

export const selectLatestCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  end: number,
  limit: number,
): Promise<Candle[]> => {
  const canonical = canonicalCandlePredicate('candle', interval, '$2');
  const result = await db.query(
    `select candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time <= $4
        and ${canonical}
      order by candle.time desc
      limit $5`,
    [venue, symbol, interval, end, limit],
  );
  return (result.rows as Candle[]).reverse();
};

export interface BestCoveredCandleTime {
  time: number;
  coverage: number;
}

/**
 * Pick the latest-bar timestamp shared by the largest part of a requested
 * universe. This keeps every evaluated symbol on one completed bar without a
 * single stale ticker dragging the whole scan back months.
 */
export const selectBestCoveredCandleTime = async (
  db: Db,
  venue: Venue,
  symbols: readonly string[],
  interval: Interval,
  end: number,
): Promise<BestCoveredCandleTime | null> => {
  if (symbols.length === 0) return null;
  const canonical = canonicalCandlePredicate('candle', interval, 'requested.symbol');
  const result = await db.query(
    `with requested as (
       select symbol
         from unnest($2::text[]) as symbols(symbol)
     ), latest as (
       select candle.time
         from requested
         cross join lateral (
           select candle.time
             from public.market_candles as candle
            where candle.venue = $1 and candle.symbol = requested.symbol
              and candle.interval = $3 and candle.time <= $4
              and ${canonical}
            order by candle.time desc
            limit 1
         ) as candle
     )
     select time, count(*)::int as coverage
       from latest
      group by time
      order by coverage desc, time desc
      limit 1`,
    [venue, symbols, interval, end],
  );
  const row = result.rows[0] as { time?: number; coverage?: number } | undefined;
  return typeof row?.time === 'number' && typeof row.coverage === 'number'
    ? { time: row.time, coverage: row.coverage }
    : null;
};

/** Durable cache identity for every canonical write affecting one venue/interval. */
export const selectMarketCandleRevision = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
): Promise<number> => {
  const result = await db.query(
    `select revision
       from public.market_candle_revisions
      where venue = $1 and interval = $2`,
    [venue, interval],
  );
  const row = result.rows[0] as { revision?: number } | undefined;
  return typeof row?.revision === 'number' && Number.isSafeInteger(row.revision) ? row.revision : 0;
};

export interface MacdScreenCandle {
  time: number;
  high: number;
  low: number;
  close: number;
}

export interface SymbolMacdScreenSeries {
  symbol: string;
  candles: MacdScreenCandle[];
}

/** MACD screening never serializes unused open/volume columns out of Postgres. */
export const selectLatestMacdScreenCandlesForSymbols = async (
  db: Db,
  venue: Venue,
  symbols: readonly string[],
  interval: Interval,
  end: number,
  limit: number,
): Promise<SymbolMacdScreenSeries[]> => {
  if (symbols.length === 0) return [];
  const canonical = canonicalCandlePredicate('candle', interval, 'requested.symbol');
  const result = await db.query(
    `with requested as (
       select symbol, ordinal
         from unnest($2::text[]) with ordinality as symbols(symbol, ordinal)
     )
     select requested.symbol, candle.time, candle.high, candle.low, candle.close
       from requested
       cross join lateral (
         select candle.time, candle.high, candle.low, candle.close
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = requested.symbol
            and candle.interval = $3 and candle.time <= $4
            and ${canonical}
          order by candle.time desc
          limit $5
       ) as candle
      order by requested.ordinal, candle.time asc`,
    [venue, symbols, interval, end, limit],
  );
  const grouped = new Map(symbols.map((symbol) => [symbol, [] as MacdScreenCandle[]]));
  for (const row of result.rows as Array<MacdScreenCandle & { symbol: string }>) {
    grouped.get(row.symbol)?.push({
      time: row.time,
      high: row.high,
      low: row.low,
      close: row.close,
    });
  }
  return symbols.map((symbol) => ({ symbol, candles: grouped.get(symbol) ?? [] }));
};

export interface SymbolCandleSeries {
  symbol: string;
  candles: Candle[];
}

/** Indexed tail reads for a bounded symbol batch, returned in request order. */
export const selectLatestCandlesForSymbols = async (
  db: Db,
  venue: Venue,
  symbols: readonly string[],
  interval: Interval,
  end: number,
  limit: number,
): Promise<SymbolCandleSeries[]> => {
  if (symbols.length === 0) return [];
  const canonical = canonicalCandlePredicate('candle', interval, 'requested.symbol');
  const result = await db.query(
    `with requested as (
       select symbol, ordinal
         from unnest($2::text[]) with ordinality as symbols(symbol, ordinal)
     )
     select requested.symbol, candle.time, candle.open, candle.high, candle.low,
            candle.close, candle.volume
       from requested
       cross join lateral (
         select candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = requested.symbol
            and candle.interval = $3 and candle.time <= $4
            and ${canonical}
          order by candle.time desc
          limit $5
       ) as candle
      order by requested.ordinal, candle.time asc`,
    [venue, symbols, interval, end, limit],
  );
  const grouped = new Map(symbols.map((symbol) => [symbol, [] as Candle[]]));
  for (const row of result.rows as Array<Candle & { symbol: string }>) {
    grouped.get(row.symbol)?.push({
      time: row.time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    });
  }
  return symbols.map((symbol) => ({ symbol, candles: grouped.get(symbol) ?? [] }));
};

export const selectRangeCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<Candle[]> => {
  const canonical = canonicalCandlePredicate('candle', interval, '$2');
  const result = await db.query(
    `select candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time >= $4 and candle.time <= $5
        and ${canonical}
      order by candle.time asc`,
    [venue, symbol, interval, start, end],
  );
  return result.rows as Candle[];
};

/** Latest bounded tail inside an explicit range, returned oldest-first. */
export const selectLatestCandlesInRange = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
  limit: number,
): Promise<Candle[]> => {
  const canonical = canonicalCandlePredicate('candle', interval, '$2');
  const result = await db.query(
    `select time, open, high, low, close, volume
       from (
         select candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
            and candle.time >= $4 and candle.time <= $5
            and ${canonical}
          order by candle.time desc
          limit $6
       ) as latest
      order by time asc`,
    [venue, symbol, interval, start, end, limit],
  );
  return result.rows as Candle[];
};

export interface CandleBounds {
  count: number;
  minTime: number | null;
  maxTime: number | null;
}

export const selectBounds = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<CandleBounds> => {
  const canonical = canonicalCandlePredicate('candle', interval, '$2');
  const result = await db.query(
    `select count(*)::int as count, min(candle.time) as min_time, max(candle.time) as max_time
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time >= $4 and candle.time <= $5
        and ${canonical}`,
    [venue, symbol, interval, start, end],
  );
  const row = result.rows[0] as { count: number; min_time: number | null; max_time: number | null };
  return { count: row.count, minTime: row.min_time, maxTime: row.max_time };
};

/**
 * The cooldown cutoff is computed in SQL rather than as `Date.now() - cooldownMs` here, because
 * `fetched_at` is written by `completeFetchWindowClaim` as `now()`. Subtracting on the app clock
 * would compare two unsynchronised clocks and make the cooldown as wrong as the skew between them.
 */
export const wasWindowFetchedRecently = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  cooldownMs: number,
  adjustmentEpoch?: number,
): Promise<boolean> => {
  const result = await db.query(
    `select 1
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start <= $5 and window_end >= $6
        and ($1 <> 'stocks' or adjustment_epoch is not distinct from $8::bigint)
        and fetched_at > now() - $7::double precision * interval '1 millisecond'
      limit 1`,
    [venue, symbol, interval, provider, start, end, cooldownMs, adjustmentEpoch ?? null],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

/** Atomically claims a provider window for one live-refresh wall-clock bucket. */
export const claimFetchWindow = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  bucketStart: number,
  leaseMs: number,
  adjustmentEpoch?: number,
): Promise<string | null> => {
  const token = randomUUID();
  const result = await db.query(
    `insert into public.market_fetch_windows
       (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at,
        claim_token, claim_bucket_start, claim_expires_at, adjustment_epoch)
     values ($1, $2, $3, $4, $5, $6, 0, to_timestamp(0), $7, $8,
             clock_timestamp() + $9::double precision * interval '1 millisecond', $10::bigint)
     on conflict (venue, symbol, interval, provider, window_start, window_end) do update set
       adjustment_epoch = excluded.adjustment_epoch,
       claim_token = excluded.claim_token,
       claim_bucket_start = excluded.claim_bucket_start,
       claim_expires_at = excluded.claim_expires_at
     where ($1 <> 'stocks' or public.market_fetch_windows.adjustment_epoch is null
       or $10::bigint >= public.market_fetch_windows.adjustment_epoch) and (
       ($1 = 'stocks' and public.market_fetch_windows.adjustment_epoch is distinct from $10::bigint) or (
             public.market_fetch_windows.claim_token is null
             and (
               public.market_fetch_windows.claim_bucket_start is null
               or public.market_fetch_windows.claim_bucket_start < excluded.claim_bucket_start
             )
           )
        or (
             public.market_fetch_windows.claim_token is not null
             and public.market_fetch_windows.claim_expires_at <= clock_timestamp()
             and public.market_fetch_windows.claim_bucket_start <= excluded.claim_bucket_start
           )
     ) returning 1`,
    [
      venue,
      symbol,
      interval,
      provider,
      start,
      end,
      token,
      bucketStart,
      leaseMs,
      adjustmentEpoch ?? null,
    ],
  );
  return result.rowCount !== null && result.rowCount > 0 ? token : null;
};

/** Completes only the claim still owned by this token and retains its bucket identity. */
export const completeFetchWindowClaim = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  claimToken: string,
  bucketStart: number,
  bars: number,
  adjustmentEpoch?: number,
): Promise<boolean> => {
  const result = await db.query(
    `update public.market_fetch_windows
        set bars = $9,
            fetched_at = now(),
            claim_token = null,
            claim_expires_at = null
      where venue = $1 and symbol = $2 and interval = $3 and provider = $4
        and window_start = $5 and window_end = $6
        and ($1 <> 'stocks' or adjustment_epoch is not distinct from $10::bigint)
       and claim_token = $7 and claim_bucket_start = $8
      returning 1`,
    [
      venue,
      symbol,
      interval,
      provider,
      start,
      end,
      claimToken,
      bucketStart,
      bars,
      adjustmentEpoch ?? null,
    ],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

/** Releases only the matching unfinished owner so the same bucket can retry. */
export const releaseFetchWindowClaim = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  claimToken: string,
  bucketStart: number,
): Promise<boolean> => {
  const result = await db.query(
    `update public.market_fetch_windows
        set claim_token = null,
            claim_bucket_start = null,
            claim_expires_at = null
      where venue = $1 and symbol = $2 and interval = $3 and provider = $4
        and window_start = $5 and window_end = $6
        and claim_token = $7 and claim_bucket_start = $8
      returning 1`,
    [venue, symbol, interval, provider, start, end, claimToken, bucketStart],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

export interface FetchWindow {
  start: number;
  end: number;
}

export const findRecentEmptyWindowCoveringEnd = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  end: number,
  cooldownMs: number,
  adjustmentEpoch?: number,
): Promise<FetchWindow | null> => {
  const result = await db.query(
    `select window_start, window_end
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start <= $5 and window_end >= $5
        and ($1 <> 'stocks' or adjustment_epoch is not distinct from $7::bigint)
        and bars = 0
        and fetched_at > now() - $6::double precision * interval '1 millisecond'
      order by window_start asc, fetched_at desc
      limit 1`,
    [venue, symbol, interval, provider, end, cooldownMs, adjustmentEpoch ?? null],
  );
  const row = result.rows[0] as { window_start: number; window_end: number } | undefined;
  return row === undefined ? null : { start: row.window_start, end: row.window_end };
};

export const logFetchWindow = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  bars: number,
  adjustmentEpoch?: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_fetch_windows
       (venue, symbol, interval, provider, window_start, window_end, bars, adjustment_epoch)
     values ($1, $2, $3, $4, $5, $6, $7, $8::bigint)
     on conflict (venue, symbol, interval, provider, window_start, window_end) do update set
       fetched_at = now(), bars = excluded.bars, adjustment_epoch = excluded.adjustment_epoch
     where public.market_fetch_windows.adjustment_epoch is null
        or excluded.adjustment_epoch >= public.market_fetch_windows.adjustment_epoch`,
    [venue, symbol, interval, provider, start, end, bars, adjustmentEpoch ?? null],
  );
};

export interface IngestionState {
  oldestTime: number | null;
  newestTime: number | null;
  tailCursor: number | null;
  tailProvider: FetchProvider | null;
  tailContiguous: boolean;
  unavailableUntil: number | null;
}

export const getIngestionState = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
): Promise<IngestionState> => {
  const result = await db.query(
    `select oldest_time, newest_time, tail_cursor, tail_provider,
            tail_contiguous, unavailable_until
       from public.market_ingestion_state
      where venue = $1 and symbol = $2 and interval = $3
       and ($1 <> 'stocks' or adjustment_epoch = (
         select epoch from public.stock_adjustment_state
         where symbol = $2 and signature is not null and not pending))`,
    [venue, symbol, interval],
  );
  const row = result.rows[0] as
    | {
        oldest_time: number | null;
        newest_time: number | null;
        tail_cursor: number | null;
        tail_provider: 'yahoo' | 'alpaca' | null;
        tail_contiguous: boolean;
        unavailable_until: Date | null;
      }
    | undefined;
  return {
    oldestTime: row?.oldest_time ?? null,
    newestTime: row?.newest_time ?? null,
    tailCursor: row?.tail_cursor ?? null,
    tailProvider: row?.tail_provider ?? null,
    tailContiguous: row?.tail_contiguous ?? true,
    unavailableUntil: row?.unavailable_until?.getTime() ?? null,
  };
};

export const updateIngestionState = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  oldestTime: number,
  newestTime: number,
  coverageStart: number,
  coverageEnd: number,
  adjacencyMs: number,
  adjustmentEpoch?: number,
): Promise<boolean> => {
  const result = await db.query(
    `insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, newest_time, adjustment_epoch)
     values ($1, $2, $3, $4, $5, $9::bigint)
     on conflict (venue, symbol, interval) do update set
       oldest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then excluded.oldest_time else least(
         coalesce(market_ingestion_state.oldest_time, excluded.oldest_time),
         excluded.oldest_time
       ) end,
       newest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then excluded.newest_time else greatest(
         coalesce(market_ingestion_state.newest_time, excluded.newest_time),
         excluded.newest_time
       ) end,
       adjustment_epoch = excluded.adjustment_epoch,
       tail_cursor = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.tail_cursor end,
       tail_provider = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.tail_provider end,
       tail_contiguous = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then true else market_ingestion_state.tail_contiguous end,
       unavailable_until = null,
       updated_at = now()
     where (market_ingestion_state.adjustment_epoch is null or $9::bigint is null
       or excluded.adjustment_epoch >= market_ingestion_state.adjustment_epoch)
       and (market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
       or market_ingestion_state.oldest_time is null
        or market_ingestion_state.newest_time is null
        or (
          $6 <= greatest(
            market_ingestion_state.newest_time,
            case
              when market_ingestion_state.tail_contiguous
                then coalesce(
                  market_ingestion_state.tail_cursor,
                  market_ingestion_state.newest_time
                )
              else market_ingestion_state.newest_time
            end
          ) + $8
          and $7 >= market_ingestion_state.oldest_time - $8
        )
     ) returning 1`,
    [
      venue,
      symbol,
      interval,
      oldestTime,
      newestTime,
      coverageStart,
      coverageEnd,
      adjacencyMs,
      adjustmentEpoch ?? null,
    ],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

export const clearSeriesUnavailable = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  adjustmentEpoch?: number,
): Promise<void> => {
  await db.query(
    `update public.market_ingestion_state
        set unavailable_until = null,
            updated_at = now()
      where venue = $1 and symbol = $2 and interval = $3
        and unavailable_until is not null
       and ($1 <> 'stocks' or adjustment_epoch is not distinct from $4::bigint)`,
    [venue, symbol, interval, adjustmentEpoch ?? null],
  );
};

export const updateTailCursor = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  cursor: number,
  provider: FetchProvider,
  contiguous: boolean,
  adjustmentEpoch?: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_ingestion_state
       (venue, symbol, interval, tail_cursor, tail_provider, tail_contiguous, adjustment_epoch)
     values ($1, $2, $3, $4, $5, $6, $7::bigint)
     on conflict (venue, symbol, interval) do update set
       tail_cursor = excluded.tail_cursor,
       tail_provider = excluded.tail_provider,
       tail_contiguous = excluded.tail_contiguous,
       unavailable_until = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.unavailable_until end,
       adjustment_epoch = excluded.adjustment_epoch,
       oldest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.oldest_time end,
       newest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.newest_time end,
       updated_at = now()
     where market_ingestion_state.adjustment_epoch is null
       or excluded.adjustment_epoch is null
       or excluded.adjustment_epoch >= market_ingestion_state.adjustment_epoch`,
    [venue, symbol, interval, cursor, provider, contiguous, adjustmentEpoch ?? null],
  );
};

export const markSeriesUnavailable = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  unavailableUntil: number,
  adjustmentEpoch?: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_ingestion_state
       (venue, symbol, interval, tail_provider, unavailable_until, adjustment_epoch)
     values ($1, $2, $3, $4, $5, $6::bigint)
     on conflict (venue, symbol, interval) do update set
       tail_provider = excluded.tail_provider,
       unavailable_until = excluded.unavailable_until,
       tail_cursor = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.tail_cursor end,
       tail_contiguous = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then true else market_ingestion_state.tail_contiguous end,
       adjustment_epoch = excluded.adjustment_epoch,
       oldest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.oldest_time end,
       newest_time = case when market_ingestion_state.adjustment_epoch is distinct from excluded.adjustment_epoch
         then null else market_ingestion_state.newest_time end,
       updated_at = now()
     where market_ingestion_state.adjustment_epoch is null
       or excluded.adjustment_epoch is null
       or excluded.adjustment_epoch >= market_ingestion_state.adjustment_epoch`,
    [venue, symbol, interval, provider, new Date(unavailableUntil), adjustmentEpoch ?? null],
  );
};
