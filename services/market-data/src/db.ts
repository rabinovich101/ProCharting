import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  validateCandle,
  venueAllowsNonPositivePrices,
  type Candle,
  type SourcedCandle,
  type Venue,
} from './types.ts';
import { canonicalPeriodOpen, type Interval } from './intervals.ts';
import {
  BASIS_TOLERANCE,
  findTrustedDailyBasis,
  isClearlyNearer,
  isSamePriceBasis,
  isSpinOffFactor,
  isSplitFactor,
  isTradedSession,
} from './upstream/sip-basis.ts';

const { Pool } = pg;
const DAY_MS = 86_400_000;

// int8 (time columns) comes back as a string by default; epoch-millisecond
// values fit safely in a JS number.
pg.types.setTypeParser(20, (value: string) => Number(value));

export type Db = pg.Pool;
export type DbQueryExecutor = Pick<Db, 'query'>;
export type FetchProvider = 'yahoo' | 'alpaca';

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
  const intervalMs = LEGACY_YAHOO_INTRADAY_INTERVAL_MS[interval];
  if (intervalMs === undefined) return 'true';

  const isFlatZeroVolume = (alias: string): string =>
    `${alias}.volume = 0 and ${alias}.open = ${alias}.high and ` +
    `${alias}.open = ${alias}.low and ${alias}.open = ${alias}.close`;

  const realReferenceWhere = (alias: string): string => `${alias}.venue = $1
           and ${alias}.symbol = ${symbolSql}
           and ${alias}.interval = $3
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

  return `not (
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

/**
 * pg-pool re-emits an idle client's error on the pool after discarding that client. Without a
 * listener Node throws it and the process exits (57P01 at 05:00:04 UTC on 2026-10-06). The error
 * carries the client, so log its fields rather than the object. data-quality, which shares
 * `createDb`, attaches its own listener.
 */
export const logIdleClientErrors = (db: Db): void => {
  db.on('error', (error: Error & { code?: string }) => {
    console.error('[market-data] idle database client failed:', error.code ?? error.name, error.message);
  });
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
    console.error('[market-data] held database client failed:', error.code ?? error.name, error.message);
  };
  client.on('error', onError);
  return () => {
    client.off('error', onError);
  };
};

export const healthCheck = async (db: Db): Promise<boolean> => {
  try {
    // Validate the deployed schema, not only the TCP connection. A service
    // without the latest migrations must fail readiness instead of accepting
    // durable jobs that its worker cannot claim.
    await db.query(
      `select run.engine_version, run.strategy_language, run.strategy_source,
              run.lowered_strategy_source, run.start_time, run.end_before,
              target.ordinal, result.status, trade.trade_ordinal, trade.trade,
              fetch_window.claim_token, fetch_window.claim_bucket_start,
              fetch_window.claim_expires_at, candle.source_provider,
              candle_revision.revision, candle_revision.updated_at,
              series_revision.changed_from, breadth_universe.pending_hash,
              breadth_universe.history_changes_built, breadth_session.above_close,
              breadth_lease.locked_until
         from public.strategy_backtest_runs as run
         cross join public.strategy_backtest_targets as target
         cross join public.strategy_backtest_results as result
         cross join public.strategy_backtest_trades as trade
         cross join public.market_candles as candle
         cross join public.market_candle_revisions as candle_revision
         cross join public.market_fetch_windows as fetch_window
         cross join public.market_ingestion_state as ingestion
         cross join public.market_series_revisions as series_revision
         cross join public.market_breadth_universes as breadth_universe
         cross join public.market_breadth_sessions as breadth_session
         cross join public.market_breadth_leases as breadth_lease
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
       ) as candle_revision_triggers_ready,
       (
         select count(*) = 3
           from pg_catalog.pg_trigger
          where tgrelid = 'public.market_candles'::regclass
            and tgname in (
              'market_series_revision_insert',
              'market_series_revision_update',
              'market_series_revision_delete'
            )
            and tgfoid = 'public.record_market_series_revision'::regproc
            and tgenabled <> 'D'
            and not tgisinternal
       ) as series_revision_triggers_ready,
       -- The breadth worker only learns of candle changes from the marks this body writes.
       position(
         'changed_from' in
         pg_catalog.pg_get_functiondef('public.record_market_series_revision'::regproc)
       ) > 0 as breadth_marks_ready`,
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
          series_revision_triggers_ready?: boolean;
          breadth_marks_ready?: boolean;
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
      capabilityRow.candle_revision_triggers_ready === true &&
      capabilityRow.series_revision_triggers_ready === true &&
      capabilityRow.breadth_marks_ready === true
    );
  } catch {
    return false;
  }
};

export interface CandleUpsertResult {
  changed: number;
  rejected: number;
  /** Times of the prices among the rejected ones that the stored series contradicts, when any. */
  heldBackTimes?: ReadonlySet<number>;
}

/**
 * The time before which a batch's unproven prices lower the stored ones as a spin-off does, without
 * a witness; 0 when they do not.
 *
 * Such a step proves nothing by itself: Alpaca's prices run on smoothly past any spin-off it
 * applies (upstream/sip-basis.ts). Yahoo is the witness, against it in two cases: its own price is
 * still the stored one, or it has cut the history before the step and the days it still has did not
 * move (SKYD's, had it left its exchange). Of a stock Yahoo quotes without any history, as it does
 * warrants, Alpaca's word is the only one.
 */
const findSpinOffEnd = (candles: readonly SourcedCandle[], stored: readonly Candle[]): number => {
  const storedCloses = new Map(stored.map(({ time, close }) => [time, close]));
  const isAgreed = ({ time, close }: Candle): boolean =>
    isSamePriceBasis(storedCloses.get(time) ?? 0, close);
  const traded = candles.filter(isTradedSession).sort((left, right) => right.time - left.time);
  const newest = traded[0];
  const newestChanged = traded.find((candle) => storedCloses.has(candle.time) && !isAgreed(candle));
  // The batch reaches the newest sessions, and Yahoo proves one of them at most: its last quote.
  const newestTime = Math.max(...candles.map(({ time }) => time));
  const isQuotedOnly =
    stored.filter(({ time }) => time > newestTime).length < 2 &&
    traded.slice(0, 2).some((candle) => candle.isUnproven);
  const isUnwitnessed = (candle: SourcedCandle): boolean => {
    if (!candle.isDisputed) return candle === newestChanged && candle !== newest && !isQuotedOnly;
    // Where Yahoo has left the stored price too, a later event moved both.
    const { time, yahooClose } = candle;
    return yahooClose === undefined || isSamePriceBasis(storedCloses.get(time) ?? 0, yahooClose);
  };
  // The newest session of both can be stored from its running bar, and close far lower.
  const isRunningBar = (candle: SourcedCandle): boolean =>
    candle === newest && candle.time === stored.at(-1)?.time;
  const spinOff = candles.filter(
    (candle) =>
      candle.isUnproven &&
      !isRunningBar(candle) &&
      isSpinOffFactor(Math.log(candle.close / (storedCloses.get(candle.time) ?? candle.close))) &&
      isUnwitnessed(candle),
  );
  if (spinOff.length === 0) return 0;
  // Up to the next stored day SIP agrees with: the lake can lack the last ones before the fall.
  const lastTime = Math.max(...spinOff.map(({ time }) => time));
  const later = candles.filter((candle) => candle.time > lastTime && isAgreed(candle));
  return Math.min(Infinity, ...later.map(({ time }) => time));
};

/**
 * The unproven candles of a batch that would put the stored series on two price bases.
 *
 * With no second provider to ask, the stored series is the second witness. Once a split has moved
 * the rows above, the stored ones still on the old price jump by its factor and SIP's do not: SIP's
 * replace them. A split only Alpaca applied jumps in SIP's rows, and the stored ones stay. A price
 * on its stored row's basis always passes.
 *
 * The batch's newest session counts as moved if it is proven. An unproven one the lake lacks proves
 * nothing: Alpaca restates a stock the evening before a split, that session included, so SIP
 * continues itself whether the split is real or not. Where the stored days disagree, it waits until
 * it is proven, or until another session follows it on a stock Yahoo says nothing about.
 */
const findHeldBackCandles = (
  candles: readonly SourcedCandle[],
  stored: readonly Candle[],
): SourcedCandle[] => {
  const newestStored = stored.at(-1);
  // An empty series has no basis yet, and takes what there is.
  if (!newestStored) return [];
  const batchTimes = new Set(candles.map(({ time }) => time));
  const storedCloses = new Map(stored.map(({ time, close }) => [time, close]));
  const traded = candles.filter(isTradedSession).sort((left, right) => right.time - left.time);
  const later = traded.filter((candle) => candle.time > newestStored.time);
  const isNewestSettled =
    !traded[0]?.isUnproven || (later.length > 1 && !later.some(({ yahooClose }) => yahooClose));
  const moved = isNewestSettled ? traded.slice(0, 1) : [];
  // The series as this batch would leave it, against the series as it is stored.
  const { sipFrom } = findTrustedDailyBasis(
    [...candles, ...stored.filter((row) => !batchTimes.has(row.time))],
    [...stored.filter((row) => row.time !== moved[0]?.time), ...moved],
    true,
  );
  const heldBackBefore = Math.max(sipFrom, findSpinOffEnd(candles, stored));
  return candles.filter(
    ({ time, close, isUnproven }) =>
      isUnproven && time < heldBackBefore && !isSamePriceBasis(storedCloses.get(time) ?? 0, close),
  );
};

/** Whether the upsert leaves a stored row as it is: Yahoo's does not replace a SIP one. */
const isOutranked = (candle: SourcedCandle, stored: SourcedCandle | undefined): boolean =>
  candle.sourceProvider === 'yahoo' && stored?.sourceProvider === 'alpaca_sip';

/**
 * The Yahoo rows of a batch that would break a stored series that runs on smoothly without them.
 *
 * Nothing but Yahoo has a stock's days from before SIP's, and it restates them for a split that did
 * not happen as well: BFLR's from before 2021-12-28 came a hundred times higher on 2026-12-18. The
 * stored rows are the second witness. After a real split the newer ones have moved first, and those
 * left on the old price are the ones that jump. Below a split's factor the witness can err: a thin
 * stock moves as far between two of its trades (AKRBF, ARAFF in March 2020). Yahoo's word stands.
 *
 * A stored Yahoo row among the batch's `servedTimes` that it does not carry is no witness: Yahoo
 * has dropped it, and it keeps its old price (ACCH). The audit also asks Yahoo's own prices before
 * it leaves rows out (`hasInventedYahooSplit`).
 */
const findBreakingYahooRows = (
  candles: readonly SourcedCandle[],
  storedRows: readonly SourcedCandle[],
  servedTimes: ReadonlySet<number>,
): SourcedCandle[] => {
  const newestTime = Math.max(...servedTimes);
  const stored = storedRows.filter(
    ({ time, sourceProvider }) =>
      time > newestTime || servedTimes.has(time) || sourceProvider === 'alpaca_sip',
  );
  const storedByTime = new Map(stored.map((row) => [row.time, row]));
  const written = candles.filter((candle) => !isOutranked(candle, storedByTime.get(candle.time)));
  const writtenTimes = new Set(written.map(({ time }) => time));
  // The stored rows come first: one or two of them can clear the first series, never the second.
  const { sipFrom: storedFrom, yahooFrom: writtenFrom } = findTrustedDailyBasis(
    stored,
    [...written, ...stored.filter((row) => !writtenTimes.has(row.time))],
    true,
  );
  // Without a newer stored row, or where the step to it is not clear, Yahoo's word stands.
  if (storedFrom >= writtenFrom) return [];
  const breaking = written.filter(
    ({ time, close, sourceProvider }) =>
      sourceProvider === 'yahoo' &&
      time < writtenFrom &&
      !isSamePriceBasis(storedByTime.get(time)?.close ?? 0, close),
  );
  const isSplit = breaking.some(({ time, close }) =>
    isSplitFactor(Math.log(close / (storedByTime.get(time)?.close ?? close))),
  );
  return isSplit ? breaking : [];
};

/** Stored days read past a daily batch, so the step from its newest row to the next one shows. */
const BATCH_TAIL_MS = 14 * DAY_MS;

const selectHeldBackDays = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  candles: readonly SourcedCandle[],
  isYahooConfirmed: boolean,
): Promise<Candle[]> => {
  const times = candles.map(({ time }) => time);
  const end = Math.max(...times) + BATCH_TAIL_MS;
  const stored = await selectRangeSourcedCandles(db, venue, symbol, '1d', Math.min(...times), end);
  const unproven = findHeldBackCandles(candles, stored);
  if (isYahooConfirmed) return unproven;
  const others = candles.filter((candle) => !unproven.includes(candle));
  return [...unproven, ...findBreakingYahooRows(others, stored, new Set(times))];
};

/**
 * Whether an unproven bar of a stock Yahoo does not hold is off the lake's own days, which
 * `selectHeldBackDays` judged, or off the stored bar where the lake has no days.
 */
const isOffLakeDays = (
  bar: Candle,
  stored: Candle | undefined,
  days: readonly Candle[],
): boolean => {
  const open = (days.at(0) ?? stored)?.open;
  const close = (days.at(-1) ?? stored)?.close;
  return (
    open !== undefined &&
    close !== undefined &&
    !(isSamePriceBasis(open, bar.open) && isSamePriceBasis(close, bar.close))
  );
};

/**
 * Whether a bar opens on another price than the stored one, without its close, and the period
 * before it does not bear that out. A split or a fall inside a period leaves its open on the price
 * of the days before (VRME's September 2026, SKYD's October), and so does a split Yahoo invents
 * (BFLR's December). A bar that moved as a whole is judged by its close.
 */
const hasUnsupportedOpen = (
  bar: SourcedCandle,
  stored: SourcedCandle | undefined,
  closeBefore: number | undefined,
): boolean => {
  if (!stored || isOutranked(bar, stored) || isSamePriceBasis(stored.open, bar.open)) return false;
  if (bar.isDisputed) {
    return (
      isSamePriceBasis(stored.close, bar.close) &&
      !(closeBefore && isClearlyNearer(bar.open, stored.open, closeBefore))
    );
  }
  return (
    bar.sourceProvider === 'yahoo' &&
    isSplitFactor(Math.log(bar.open / stored.open)) &&
    !isSamePriceBasis(bar.open / stored.open, bar.close / stored.close) &&
    closeBefore !== undefined &&
    isClearlyNearer(stored.open, bar.open, closeBefore)
  );
};

/**
 * The weeks or months of a batch that the stored series contradicts.
 *
 * Unproven ones follow the lake's own days where Yahoo does not hold the stock. Where Yahoo
 * contradicts SIP, the lake's days can be the contested ones themselves: FIEE's SIP days of
 * 2020-2023 are another instrument's, beside right weeks. Those, and Yahoo's own bars, are judged
 * by the stored bars as days are by the stored days, by their closes first: a split can come inside
 * a period.
 */
const selectHeldBackPeriods = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: '1w' | '1M',
  candles: readonly SourcedCandle[],
  isYahooConfirmed: boolean,
): Promise<Candle[]> => {
  const periodOf = ({ time }: Candle): number => canonicalPeriodOpen(time, interval);
  const byPeriod = (candle: SourcedCandle): SourcedCandle => ({
    ...candle,
    time: periodOf(candle),
  });
  const byClose = (candle: SourcedCandle): SourcedCandle => ({ ...candle, open: candle.close });
  /** The stored rows from `leadMs` before the first period of `rows` to the end of the last. */
  const selectStored = (
    storedInterval: Interval,
    rows: readonly Candle[],
    leadMs = 0,
  ): Promise<SourcedCandle[]> => {
    const times = rows.map(({ time }) => time);
    const start = canonicalPeriodOpen(Math.min(...times), interval) - leadMs;
    const end = Math.max(...times) + 31 * DAY_MS;
    return selectRangeSourcedCandles(db, venue, symbol, storedInterval, start, end);
  };
  const bars = candles.map(byPeriod);
  const stored = (await selectStored(interval, candles, 31 * DAY_MS)).map(byPeriod);
  const storedBars = new Map(stored.map((bar) => [bar.time, bar]));
  const followers = candles.filter((candle) => candle.isUnproven && !candle.isDisputed);
  const days = new Map<number, SourcedCandle[]>();
  for (const day of followers.length > 0 ? await selectStored('1d', followers) : []) {
    days.set(periodOf(day), [...(days.get(periodOf(day)) ?? []), day]);
  }
  const contested = findHeldBackCandles(bars.map(byClose), stored.map(byClose));
  const heldBack = new Set([
    ...contested.filter((bar) => bar.isDisputed).map(({ time }) => time),
    ...followers
      .filter((candle) => {
        const period = periodOf(candle);
        return isOffLakeDays(candle, storedBars.get(period), days.get(period) ?? []);
      })
      .map(periodOf),
  ]);
  const isKept = ({ time }: Candle): boolean => !heldBack.has(time);
  if (!isYahooConfirmed) {
    const others = bars.filter(isKept).map(byClose);
    const periods = new Set(bars.map(({ time }) => time));
    const breaking = findBreakingYahooRows(others, stored.map(byClose), periods);
    for (const { time } of breaking) heldBack.add(time);
  }
  // The series as this batch leaves it, to judge the opens by the period before.
  const left = new Map(storedBars);
  for (const bar of bars.filter(isKept)) {
    if (!isOutranked(bar, storedBars.get(bar.time))) left.set(bar.time, bar);
  }
  const periods = [...left.keys()].sort((before, after) => before - after);
  for (const bar of bars.filter((kept) => isKept(kept) && (kept.isDisputed || !isYahooConfirmed))) {
    const closeBefore = left.get(periods[periods.indexOf(bar.time) - 1] ?? 0)?.close;
    if (hasUnsupportedOpen(bar, storedBars.get(bar.time), closeBefore)) heldBack.add(bar.time);
  }
  return candles.filter((candle) => heldBack.has(periodOf(candle)));
};

/**
 * Times of a batch's prices that stay out of the lake: SIP's unproven ones (upstream/sip-basis.ts)
 * and a stock's Yahoo ones, where the stored series contradicts them. Every writer comes through
 * here, so a fetch made while Yahoo was unreadable cannot undo what the audit repaired from Yahoo's
 * rows. Intraday bars ask it about their days (intraday-level.ts).
 */
export const selectHeldBackTimes = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
  isYahooConfirmed: boolean,
): Promise<ReadonlySet<number>> => {
  const isPeriod = interval === '1w' || interval === '1M';
  const isJudged = ({ isUnproven, sourceProvider }: SourcedCandle): boolean =>
    isUnproven === true ||
    (sourceProvider === 'yahoo' && venue === 'stocks' && (isPeriod || interval === '1d'));
  if (!candles.some(isJudged)) return new Set();
  const heldBack = isPeriod
    ? await selectHeldBackPeriods(db, venue, symbol, interval, candles, isYahooConfirmed)
    : await selectHeldBackDays(db, venue, symbol, candles, isYahooConfirmed);
  return new Set(heldBack.map(({ time }) => time));
};

/**
 * The lock on a series of weeks or months, held until the transaction ends. A writer takes it before
 * it touches a row: one that comes to it second can deadlock with one that took it first.
 */
export const lockPeriodSeries = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: '1w' | '1M',
): Promise<void> => {
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    JSON.stringify([venue, symbol, interval]),
  ]);
};

const upsertCandlesWithExecutor = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  incoming: readonly SourcedCandle[],
  isYahooConfirmed = false,
): Promise<CandleUpsertResult> => {
  if (interval === '1w' || interval === '1M') {
    await lockPeriodSeries(db, venue, symbol, interval);
  }
  const heldBackTimes = await selectHeldBackTimes(
    db,
    venue,
    symbol,
    interval,
    incoming,
    isYahooConfirmed,
  );
  if (heldBackTimes.size === 0) return writeCandles(db, venue, symbol, interval, incoming);
  const { changed, rejected } = await writeCandles(
    db,
    venue,
    symbol,
    interval,
    incoming.filter((candle) => !heldBackTimes.has(candle.time)),
  );
  return { changed, rejected: rejected + heldBackTimes.size, heldBackTimes };
};

/**
 * Cuts the stored forming week or month of a stock back to the provider's bar and the lake's days where it
 * reaches past both by more than a rounding, and returns how many rows changed. The upsert after it finds
 * nothing left to merge.
 *
 * The upsert keeps the wider range, because an answer can lack sessions an earlier one had. A split inside
 * the period restates the answer and the days, but not that range: FLD's December kept a low of 0.15 beside
 * days of 3.75 and more (1:25 on 2026-12-23), as 114 other stocks did that month, and a volume ten times
 * too large.
 *
 * The days only bear the stored prices out, they add none: until they are rewritten they can be the ones on
 * the old price. A day without a trade bears out nothing. Alpaca repeats a stock's last exchange price after
 * it left (2.35 for OMH, beside trades of 0.06 to 0.24).
 *
 * A session that neither the answer nor the days hold is cut as well, until an answer holds it again.
 */
const trimOutdatedForming = async (
  db: DbQueryExecutor,
  symbol: string,
  interval: '1w' | '1M',
  candles: readonly SourcedCandle[],
): Promise<number> => {
  const bar = candles.reduce((latest, candle) => (candle.time > latest.time ? candle : latest));
  if (bar.sourceProvider !== 'yahoo') return 0;
  const result = await db.query(
    `with wide as (
       select time, date_trunc($9, timezone('UTC', to_timestamp(time / 1000.0))) as opened
         from public.market_candles
        where venue = 'stocks' and symbol = $1 and interval = $2 and time = $3
          and source_provider = 'yahoo'
          and date_trunc($9, timezone('UTC', to_timestamp(time / 1000.0)))
            = date_trunc($9, timezone('UTC', statement_timestamp()))
          and (high > $5::float8 * $10::float8 or low < $6::float8 / $10::float8)
     ), seen as (
       select wide.time, greatest(max(day.high), $5::float8) as high,
              least(min(day.low), $6::float8) as low,
              greatest(sum(day.volume), $8::float8) as volume
         from wide
         join public.market_candles as day
           on day.venue = 'stocks' and day.symbol = $1 and day.interval = '1d'
          and day.time >= (extract(epoch from wide.opened) * 1000)::bigint
          and (day.volume > 0 or day.high > day.low)
        group by wide.time
     )
     update public.market_candles as stored
        set open = $4::float8, close = $7::float8,
            high = greatest($5::float8, least(stored.high, seen.high)),
            low = least($6::float8, greatest(stored.low, seen.low)),
            volume = greatest($8::float8, least(stored.volume, seen.volume))
       from seen
      where stored.venue = 'stocks' and stored.symbol = $1 and stored.interval = $2
        and stored.time = seen.time
        and (stored.high > seen.high * $10::float8 or stored.low < seen.low / $10::float8)`,
    [
      symbol,
      interval,
      bar.time,
      bar.open,
      bar.high,
      bar.low,
      bar.close,
      bar.volume,
      interval === '1w' ? 'week' : 'month',
      Math.exp(BASIS_TOLERANCE),
    ],
  );
  return result.rowCount ?? 0;
};

/** Writes a judged batch. For weeks and months the caller holds the series lock. */
const writeCandles = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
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
  // writers. A lower-quality whole row can never downgrade a stored SIP row.
  //
  // `forming` is the calendar period a 1w/1M bar is still accumulating. Inside it
  // the extremes are merged rather than replaced, so a Monday-only partition -- the
  // regression commit 76d0250 was written for -- cannot narrow a richer stored bar.
  // The protection is now per field instead of discarding the whole candle. A stock's bar
  // has been cut back before (`trimOutdatedForming`) to what the answer or the lake's days
  // bear out.
  //
  // Open and close always take the provider's latest word. Nothing available here
  // orders two snapshots of a forming period reliably: volume looks like a clock
  // because it only grows, but `canonicalizePeriodCandles` sums partitions across
  // days, so one double-counted response inflates it permanently and every honest
  // refresh afterwards looks poorer. Gating close on that reproduced exactly the
  // latch this change removes (verified: close pinned at a stale value for the rest
  // of the period). A poorer partition now regresses close for one relay poll and
  // the next one restores it; the merge never regresses extremes and volume at the same
  // key. A candle keyed earlier than the stored row replaces it outright through the
  // stale-key delete below, because ON CONFLICT only merges an exact key.
  //
  // A settled period is replaced outright, so a withdrawn print can still be
  // corrected out of stored history.
  //
  // An exchange east of UTC keys its period at its own midnight, the last UTC day
  // of the previous UTC period (Sunday 23:00 UTC for London under BST), so for
  // those venues the key plus one day names the UTC period the exchange period
  // overlaps. The just-settled exchange period therefore stays forming for the
  // hours between its own rollover and the UTC one. The US-only stocks venue has
  // no such anchors -- a thin symbol's quote-time key can fall on a month's last
  // day and must not make the next month look forming.
  const forming = `$3 in ('1w','1M')
       and excluded.source_provider = 'yahoo' and existing.source_provider = 'yahoo'
       and (
         date_trunc(case when $3 = '1w' then 'week' else 'month' end,
             timezone('UTC', statement_timestamp()))
           = date_trunc(case when $3 = '1w' then 'week' else 'month' end,
             timezone('UTC', to_timestamp(excluded.time / 1000.0)))
         or ($1 <> 'stocks'
           and date_trunc(case when $3 = '1w' then 'week' else 'month' end,
                 timezone('UTC', statement_timestamp()))
             = date_trunc(case when $3 = '1w' then 'week' else 'month' end,
                 timezone('UTC', to_timestamp(excluded.time / 1000.0)) + interval '1 day'))
       )`;
  const mergedHigh = `case when ${forming} then greatest(existing.high, excluded.high)
                   else excluded.high end`;
  const mergedLow = `case when ${forming} then least(existing.low, excluded.low)
                  else excluded.low end`;
  // Yahoo restates a US stock's intraday row with its prices intact and its volume
  // zeroed: for NYSE and NYSE Arca listings, the minute fifteen minutes back, all session,
  // and every Yahoo bucket containing it (observed 2026-09-28: VST 09:30 V228662 -> V0,
  // 5m 09:30 V310882 -> V72921). Its own later rows restore the volume, and SIP (a higher
  // rank) still replaces the whole row once it settles, so only the same-source
  // restatement keeps the larger volume. An extended-hours series holds the same regular-
  // session rows (its pre- and post-market rows always arrive with volume 0, so the rule
  // is inert there).
  const intradayStockRestatement = `$1 in ('stocks', 'stocks_extended')
       and $3 not in ('1d','1w','1M')
       and excluded.source_provider = 'yahoo' and existing.source_provider = 'yahoo'`;
  const mergedVolume = `case when (${forming}) or (${intradayStockRestatement})
                       then greatest(existing.volume, excluded.volume)
                     else excluded.volume end`;
  // A settled SIP daily row is only ever narrowed by the extreme check in upstream/stocks.ts: a
  // refused print is clamped and the bar's open, close and volume stay SIP's. The same bar
  // fetched while that check could not run (Yahoo down, or missing the session) must not widen
  // it back -- that is how SPY 2026-02-02's 69.005 low would return over the repaired row.
  const unclampedSipDaily = `$3 = '1d'
       and excluded.source_provider = 'alpaca_sip' and existing.source_provider = 'alpaca_sip'
       and excluded.open = existing.open and excluded.close = existing.close
       and excluded.volume = existing.volume
       and excluded.low <= existing.low and excluded.high >= existing.high`;
  const upsertSql = `insert into public.market_candles as existing
       (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
     select $1, $2, $3, t, o, h, l, c, v, source_provider
       from unnest(
         $4::bigint[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
         $9::float8[], $10::text[]
       ) as rows(t, o, h, l, c, v, source_provider)
     on conflict (venue, symbol, interval, time) do update set
       open = excluded.open,
       high = ${mergedHigh},
       low = ${mergedLow},
       close = excluded.close,
       volume = ${mergedVolume},
       source_provider = excluded.source_provider
     where case excluded.source_provider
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
           end
       -- Compare against what the SET list would write, not the raw candle: a
       -- poorer forming snapshot merges back to the stored values, and an UPDATE
       -- that writes identical values still fires every revision trigger.
       and row(
             existing.open, existing.high, existing.low, existing.close,
             existing.volume, existing.source_provider
           ) is distinct from row(
             excluded.open, ${mergedHigh}, ${mergedLow}, excluded.close,
             ${mergedVolume}, excluded.source_provider
           )
       and not (${unclampedSipDaily})`;
  let acceptedIndexes = times.map((_, index) => index);
  let rejected = 0;
  let trimmed = 0;
  if (interval === '1w' || interval === '1M') {
    // A provider response can temporarily contain less of the forming period
    // than an earlier response. Classify every candidate while the series lock
    // is held and before deleting a moved key: ON CONFLICT only sees an exact
    // primary key and therefore cannot protect a richer differently-keyed row.
    //
    // Only the *key move* is rejected here. Field-level richness is preserved by
    // merging inside the upsert instead, because rejecting the whole candle on a
    // single regressive field latched the forming bar for the rest of the period:
    // Yahoo restates a forming week's open (observed 2026-09-22, META 1w:
    // 680.380004882812 -> 680.2999877929688), the old `incoming.o <> stored.open`
    // clause read that correction as a regression, and every later refresh was
    // dropped. The stored bar kept a Monday-morning close of 724.33 while the
    // live quote was 742.10 and its own daily bars had already reached 757.27 --
    // a weekly high below the daily highs inside that same week. The auditor
    // could not repair it either: it writes through this function, so its repair
    // was rejected too and the job sat on `unresolved` until the period rolled.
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
             and stored.interval in ('1w', '1M')
             -- Stored side: identical to market_candles_calendar_period_unique's expression (024).
             and date_trunc(
                   case when stored.interval = '1w' then 'week' else 'month' end,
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
                 and incoming.t > stored.time
               )
             )
        )`,
      [venue, symbol, interval, times, opens, highs, lows, closes, volumes, sourceProviders],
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

    const acceptedTimes = acceptedIndexes.map((index) => times[index]);
    // An exchange east of UTC keys each period at its own midnight, which is the
    // last UTC day of the previous UTC period (Sunday 23:00 UTC for London under
    // BST). Its live row used to be stored alone in the next UTC period at the
    // quote time, where the period match cannot see it, and the forming-period
    // key rule then refused every later poll. When such an anchor is written, the
    // rest of that next UTC period belongs to the same exchange period, so a row
    // there is a stale live-quote row -- except on the period's last UTC day,
    // which holds the following exchange period's anchor. The US-only stocks venue
    // has no eastern anchors; a thin symbol keyed at its last trade on a month's
    // last day would otherwise delete the next month's row.
    const followingRanges = acceptedIndexes
      .filter((index) => venue !== 'stocks' && sourceProviders[index] === 'yahoo')
      .map((index) => times[index])
      .filter(
        (time) =>
          canonicalPeriodOpen(time + DAY_MS, interval) !== canonicalPeriodOpen(time, interval),
      )
      .map((time) => {
        const start = canonicalPeriodOpen(time + DAY_MS, interval);
        const opened = new Date(start);
        const end =
          interval === '1w'
            ? start + 7 * DAY_MS
            : Date.UTC(opened.getUTCFullYear(), opened.getUTCMonth() + 1, 1);
        return { start, end: end - DAY_MS };
      });
    await db.query(
      `delete from public.market_candles
        where venue = $1 and symbol = $2 and interval = $3
          and time <> all($4::bigint[])
          and (
            date_trunc($5, timezone('UTC', to_timestamp(time / 1000.0))) in (
              select date_trunc($5, timezone('UTC', to_timestamp(t / 1000.0)))
                from unnest($4::bigint[]) as incoming(t)
            )
            or (
              source_provider in ('external', 'legacy', 'yahoo')
              and exists (
                select 1
                  from unnest($6::bigint[], $7::bigint[]) as following(start_time, end_time)
                 where time >= following.start_time and time < following.end_time
              )
            )
          )`,
      [
        venue,
        symbol,
        interval,
        acceptedTimes,
        interval === '1w' ? 'week' : 'month',
        followingRanges.map((range) => range.start),
        followingRanges.map((range) => range.end),
      ],
    );
    if (venue === 'stocks') {
      const accepted = acceptedIndexes.map((index) => candles[index]);
      trimmed = await trimOutdatedForming(db, symbol, interval, accepted);
    }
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
  ];
  const result = await db.query(upsertSql, upsertValues);
  return { changed: trimmed + (result.rowCount ?? 0), rejected };
};

/**
 * Use only with a client whose caller already opened a transaction. This keeps
 * quarantine restoration and its audit update in the same transaction while
 * sharing the period-key serialization used by ordinary ingest.
 *
 * `isYahooConfirmed`: Yahoo's own prices bear its rows out, and they need no stored witness.
 */
export const upsertCandlesInTransactionDetailed = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
  isYahooConfirmed = false,
): Promise<CandleUpsertResult> =>
  upsertCandlesWithExecutor(db, venue, symbol, interval, candles, isYahooConfirmed);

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
): Promise<CandleUpsertResult> => {
  if (candles.length === 0) return { changed: 0, rejected: 0 };
  if (interval !== '1w' && interval !== '1M') {
    return upsertCandlesWithExecutor(db, venue, symbol, interval, candles);
  }

  // A calendar period's key can move: the first poll of a week may see only the
  // forming row, and a later poll adds the settled period-open bar ahead of it.
  // Deleting that stale key and inserting its replacement must be one atomic
  // operation. The transaction prevents a failed insert from losing the old
  // period, while the per-series advisory lock serializes concurrent key moves
  // before the calendar-period unique index checks the replacement.
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let discardClient = false;
  try {
    await client.query('begin');
    const result = await upsertCandlesWithExecutor(client, venue, symbol, interval, candles);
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
    stopLoggingClientErrors();
    client.release(discardClient);
  }
};

export const upsertCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly SourcedCandle[],
): Promise<number> => (await upsertCandlesDetailed(db, venue, symbol, interval, candles)).changed;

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

const selectRangeRows = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
  withSourceProvider: boolean,
): Promise<unknown[]> => {
  const canonical = canonicalCandlePredicate('candle', interval, '$2');
  const columns =
    'candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume' +
    (withSourceProvider ? ', candle.source_provider as "sourceProvider"' : '');
  // The bounds are scalar subqueries on purpose. A range that starts after the table's last
  // ANALYZE is estimated at 1 row on both market_candles_pk and
  // market_candles_venue_interval_time_idx; the planner then takes the second and filters on
  // symbol (10,718 buffers instead of 10 on production). A subquery bound is unknown at plan time,
  // so the range gets the default estimate and plans on the primary key. Removing the wrapper
  // brings the misplan back (tests/candle-read-plans-postgres.test.mts).
  const result = await db.query(
    `select ${columns}
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time >= (select $4::bigint) and candle.time <= (select $5::bigint)
        and ${canonical}
      order by candle.time asc`,
    [venue, symbol, interval, start, end],
  );
  return result.rows;
};

export const selectRangeCandles = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<Candle[]> =>
  (await selectRangeRows(db, venue, symbol, interval, start, end, false)) as Candle[];

/** `selectRangeCandles` with each row's provenance, for checks that follow the upsert's rules. */
export const selectRangeSourcedCandles = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<SourcedCandle[]> =>
  (await selectRangeRows(db, venue, symbol, interval, start, end, true)) as SourcedCandle[];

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
  // Subquery bounds keep this on the primary key; see selectRangeRows.
  const result = await db.query(
    `select time, open, high, low, close, volume
       from (
         select candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
            and candle.time >= (select $4::bigint) and candle.time <= (select $5::bigint)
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
  // Subquery bounds keep this on the primary key; see selectRangeRows.
  const result = await db.query(
    `select count(*)::int as count, min(candle.time) as min_time, max(candle.time) as max_time
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time >= (select $4::bigint) and candle.time <= (select $5::bigint)
        and ${canonical}`,
    [venue, symbol, interval, start, end],
  );
  const row = result.rows[0] as { count: number; min_time: number | null; max_time: number | null };
  return { count: row.count, minTime: row.min_time, maxTime: row.max_time };
};

/** Whether the series stores a candle after `time`: a page that ends there is not its tail. */
export const hasCandleAfter = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  time: number,
): Promise<boolean> => {
  // A subquery bound keeps this on the primary key; see selectRangeRows.
  const result = await db.query(
    `select 1
       from public.market_candles as candle
      where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
        and candle.time > (select $4::bigint)
      limit 1`,
    [venue, symbol, interval, time],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

/**
 * Stored candle times of a series: for each `share` (0 to 1), the newest traded candle at or before
 * that fraction of the span from the series' first one to `before`. A candle without a trade repeats
 * an older price, or was never one: FGL holds 1,068 from before its listing. A share that lands on
 * a candle another share already took adds nothing. Empty when the series stores no traded candle
 * before `before`.
 *
 * Each pick is a one-sided bound with a limit on the primary key. Its bound depends on the
 * series' first candle, so the planner cannot weigh it against the (venue, interval, time) index.
 */
export const selectCandleTimesAtSpanShares = async (
  db: DbQueryExecutor,
  venue: Venue,
  symbol: string,
  interval: Interval,
  before: number,
  shares: readonly number[],
): Promise<number[]> => {
  const result = await db.query<{ time: number | string }>(
    `select distinct picked.time
       from (
         select candle.time
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
            and (candle.volume > 0 or candle.high > candle.low)
          order by candle.time limit 1
       ) as first_candle
       cross join unnest($5::float8[]) as share
       cross join lateral (
         select candle.time
           from public.market_candles as candle
          where candle.venue = $1 and candle.symbol = $2 and candle.interval = $3
            and (candle.volume > 0 or candle.high > candle.low)
            and candle.time
                <= first_candle.time + (($4::bigint - first_candle.time) * share)::bigint
          order by candle.time desc limit 1
       ) as picked
      where first_candle.time < $4::bigint
      order by picked.time`,
    [venue, symbol, interval, before, shares],
  );
  return result.rows.map((row) => Number(row.time));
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
): Promise<boolean> => {
  const result = await db.query(
    `select 1
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start <= $5 and window_end >= $6
        and fetched_at > now() - $7::double precision * interval '1 millisecond'
      limit 1`,
    [venue, symbol, interval, provider, start, end, cooldownMs],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

/**
 * Like `wasWindowFetchedRecently`, but only a completion that obtained at least one bar
 * counts. The plain variant selects with no `bars` predicate, so a replica that completed
 * the bucket with zero rows -- the empty-chart outage itself -- would read as recently
 * fetched and mask the outage. This is the shared receipt a deferred tail refresh reads:
 * has *anyone* obtained a row for this series lately, whichever replica held the claim.
 */
export const wasWindowFetchedRecentlyWithBars = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
  withinMs: number,
): Promise<boolean> => {
  const result = await db.query(
    `select 1
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start <= $5 and window_end >= $6
        and bars > 0
        and fetched_at > now() - $7::double precision * interval '1 millisecond'
      limit 1`,
    [venue, symbol, interval, provider, start, end, withinMs],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

/**
 * Is this window's live claim still held by an owner that has not finished?
 *
 * Judged on the database clock with the same lease test `claimFetchWindow` applies, so the
 * two cannot disagree about whether an owner is still alive. An expired lease reads as
 * released: that owner is gone and will never complete it.
 */
export const isFetchWindowClaimHeld = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  start: number,
  end: number,
): Promise<boolean> => {
  const result = await db.query(
    `select 1
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start = $5 and window_end = $6
        and claim_token is not null
        and claim_expires_at > clock_timestamp()
      limit 1`,
    [venue, symbol, interval, provider, start, end],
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
): Promise<string | null> => {
  const token = randomUUID();
  const result = await db.query(
    `insert into public.market_fetch_windows
       (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at,
        claim_token, claim_bucket_start, claim_expires_at)
     values ($1, $2, $3, $4, $5, $6, 0, to_timestamp(0), $7, $8,
             clock_timestamp() + $9::double precision * interval '1 millisecond')
     on conflict (venue, symbol, interval, provider, window_start, window_end) do update set
       claim_token = excluded.claim_token,
       claim_bucket_start = excluded.claim_bucket_start,
       claim_expires_at = excluded.claim_expires_at
     where (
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
     returning 1`,
    [venue, symbol, interval, provider, start, end, token, bucketStart, leaseMs],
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
): Promise<boolean> => {
  const result = await db.query(
    `update public.market_fetch_windows
        set bars = $9,
            fetched_at = now(),
            claim_token = null,
            claim_expires_at = null
      where venue = $1 and symbol = $2 and interval = $3 and provider = $4
        and window_start = $5 and window_end = $6
        and claim_token = $7 and claim_bucket_start = $8
      returning 1`,
    [venue, symbol, interval, provider, start, end, claimToken, bucketStart, bars],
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
): Promise<FetchWindow | null> => {
  const result = await db.query(
    `select window_start, window_end
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and provider = $4
        and window_start <= $5 and window_end >= $5
        and bars = 0
        and fetched_at > now() - $6::double precision * interval '1 millisecond'
      order by window_start asc, fetched_at desc
      limit 1`,
    [venue, symbol, interval, provider, end, cooldownMs],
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
): Promise<void> => {
  await db.query(
    `insert into public.market_fetch_windows
       (venue, symbol, interval, provider, window_start, window_end, bars)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (venue, symbol, interval, provider, window_start, window_end) do update set
       fetched_at = now(),
       bars = excluded.bars`,
    [venue, symbol, interval, provider, start, end, bars],
  );
};

/**
 * Deletes receipts past retention for their kind and returns the count. Every reader bounds
 * `fetched_at`: 10 s and 30 s for live identities, `FETCH_WINDOW_COOLDOWN_MS` (1 h) for a row with
 * bars, and 30 days (`EMPTY_HISTORY_CACHE_MS` in backfill.ts) for an empty one, so `retentionDays`
 * must stay at 1 or more and `emptyRetentionDays` above 30. A row holding a claim is kept. A pruned
 * identity row is recreated by the next claim or receipt.
 *
 * Deletes by `ctid`: a claim or receipt that updates a selected row first gives it a new `ctid`,
 * so the delete skips that row instead of removing the fresh version.
 */
export const pruneFetchWindows = async (
  db: Db,
  retentionDays: number,
  emptyRetentionDays: number,
  limit: number,
): Promise<number> => {
  const result = await db.query(
    `delete from public.market_fetch_windows
      where ctid = any(array(
        select ctid from public.market_fetch_windows
         where claim_token is null
           and fetched_at < now() - $1::double precision * interval '1 day'
           and (bars > 0 or fetched_at < now() - $2::double precision * interval '1 day')
         limit $3))`,
    [retentionDays, emptyRetentionDays, limit],
  );
  return result.rowCount ?? 0;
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
      where venue = $1 and symbol = $2 and interval = $3`,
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
): Promise<boolean> => {
  const result = await db.query(
    `insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, newest_time)
     values ($1, $2, $3, $4, $5)
     on conflict (venue, symbol, interval) do update set
       oldest_time = least(
         coalesce(market_ingestion_state.oldest_time, excluded.oldest_time),
         excluded.oldest_time
       ),
       newest_time = greatest(
         coalesce(market_ingestion_state.newest_time, excluded.newest_time),
         excluded.newest_time
       ),
       unavailable_until = null,
       updated_at = now()
     where market_ingestion_state.oldest_time is null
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
     returning 1`,
    [venue, symbol, interval, oldestTime, newestTime, coverageStart, coverageEnd, adjacencyMs],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

export const clearSeriesUnavailable = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
): Promise<void> => {
  await db.query(
    `update public.market_ingestion_state
        set unavailable_until = null,
            updated_at = now()
      where venue = $1 and symbol = $2 and interval = $3
        and unavailable_until is not null`,
    [venue, symbol, interval],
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
): Promise<void> => {
  await db.query(
    `insert into public.market_ingestion_state
       (venue, symbol, interval, tail_cursor, tail_provider, tail_contiguous)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (venue, symbol, interval) do update set
       tail_cursor = excluded.tail_cursor,
       tail_provider = excluded.tail_provider,
       tail_contiguous = excluded.tail_contiguous,
       updated_at = now()`,
    [venue, symbol, interval, cursor, provider, contiguous],
  );
};

export const markSeriesUnavailable = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  provider: FetchProvider,
  unavailableUntil: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_ingestion_state
       (venue, symbol, interval, tail_provider, unavailable_until)
     values ($1, $2, $3, $4, $5)
     on conflict (venue, symbol, interval) do update set
       tail_provider = excluded.tail_provider,
       unavailable_until = excluded.unavailable_until,
       updated_at = now()`,
    [venue, symbol, interval, provider, new Date(unavailableUntil)],
  );
};

/**
 * Records Yahoo's `meta.firstTradeDate` on a series that already has an ingestion state row, after
 * the candles of the response that carried it. The row is rewritten only when the value changed, so
 * the nightly sweep and the tail audit do not touch every row on every pass.
 */
export const updateFirstTradeTime = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  firstTradeTime: number,
): Promise<void> => {
  await db.query(
    `update public.market_ingestion_state
        set first_trade_time = $4,
            updated_at = now()
      where venue = $1 and symbol = $2 and interval = $3
        and first_trade_time is distinct from $4`,
    [venue, symbol, interval, firstTradeTime],
  );
};

/**
 * Marks a series' first stored candle as the provider's first bar. Data-quality history mode calls
 * it when a whole window proved empty, at the provider and in storage, right below the window it
 * verified on its previous step, with the candle that window vouched for (`firstTime`: the
 * provider's first priced bar there, nothing stored before it). The marker is written only while
 * that candle is still the series' first stored one: a stored cluster below the empty window, or a
 * row stored after the walk passed its dates, leaves it unwritten.
 */
export const markHistoryStartVerified = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  firstTime: number,
): Promise<void> => {
  await db.query(
    `update public.market_ingestion_state as state
        set history_start_time = first_candle.time,
            history_start_verified_at = now(),
            updated_at = now()
       from (select time from public.market_candles
              where venue = $1 and symbol = $2 and interval = $3
              order by time
              limit 1) as first_candle
      where state.venue = $1 and state.symbol = $2 and state.interval = $3
        and first_candle.time = $4`,
    [venue, symbol, interval, firstTime],
  );
};
