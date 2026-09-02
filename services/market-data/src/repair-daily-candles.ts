/**
 * Fold the off-phase daily rows Yahoo's live-quote clock left behind.
 *
 * Before `realignYahooDailyLiveQuote` existed, a `1d` response whose forming day was keyed
 * at `regularMarketTime` was persisted under that moving key. Nothing collapsed it: the
 * two-level defence for `1w`/`1M` does not run for daily, `omitYahooIntradayLiveQuote`
 * only covers intraday, and `canonicalCandlePredicate` degrades to `true` because there is
 * no `LEGACY_YAHOO_INTRADAY_INTERVAL_MS['1d']`.
 *
 * Every US symbol sampled in production carried the residue -- `2026-08-24T20:00:00Z`
 * beside a real `2026-08-24T13:30:00Z` on SPY, NVDA, AAPL and nine others; VST also at
 * `2026-08-12T14:16:41Z` and `18:44:04Z`. Charts painted two candles for one day. Ingest
 * no longer mints them, but the stored rows stay until this runs.
 *
 * Two outcomes per off-phase row:
 *   - its day already has a canonical bar: delete the off-phase row. The canonical bar is
 *     the later, settled observation of the same cumulative session (and increasingly an
 *     `alpaca_sip` row), so merging could only regress it. MRNA's junk row carried
 *     18,498,650 shares against the canonical row's 18,570,700.
 *   - its day has no canonical bar at all: the moving key won outright and this row is the
 *     only record of that session. Re-key it, then delete the original.
 *
 * The canonical phase is read from the series rather than assumed, because this table also
 * holds indices, forex, commodities and bonds, whose daily bars do not sit on New York's
 * 13:30Z. See `isForeignPhase` for how a live-quote key is told apart from the one real
 * reason a daily phase moves, a DST switch.
 *
 * Usage: npm --prefix services/market-data run repair-daily -- [--limit=N] [--sleep-ms=N] [--dry-run]
 */
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import { createDb, upsertCandlesInTransactionDetailed, type Db } from './db.ts';
import { INTERVAL_MS } from './intervals.ts';
import { isVenue, type SourcedCandle, type Venue } from './types.ts';

const DAY_MS = INTERVAL_MS['1d'];
const MINUTE_MS = INTERVAL_MS['1m'];
const DEFAULT_LIMIT = 5_000;
const DEFAULT_SLEEP_MS = 25;

export interface DailySeriesKey {
  venue: Venue;
  symbol: string;
}

export interface DailyRepairPlan {
  /** Off-phase keys to remove. Every one is either redundant or superseded by `rekeyed`. */
  deleteTimes: number[];
  /** Sole records of a session, moved onto the series' own phase. */
  rekeyed: SourcedCandle[];
}

export interface DailyRepairDependencies {
  load(key: DailySeriesKey): Promise<SourcedCandle[]>;
  apply(key: DailySeriesKey, plan: DailyRepairPlan): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface DailyRepairSummary {
  series: number;
  repaired: number;
  deleted: number;
  rekeyed: number;
  failed: number;
}

interface DailyRepairCliOptions {
  limit: number;
  sleepMs: number;
  dryRun: boolean;
}

const parsePositiveInteger = (
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
): number => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}.`);
  }
  return parsed;
};

export const parseDailyRepairArgs = (argv: string[]): DailyRepairCliOptions => {
  const options = new Map<string, string>();
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    const match = /^--(limit|sleep-ms)=(.*)$/.exec(arg);
    if (!match) {
      throw new Error(
        `Unknown or malformed option: ${arg}. Expected --limit=N, --sleep-ms=N or --dry-run.`,
      );
    }
    if (options.has(match[1]!)) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1]!, match[2]!);
  }

  return {
    limit: parsePositiveInteger(options.get('limit'), '--limit', DEFAULT_LIMIT, 1),
    sleepMs: parsePositiveInteger(options.get('sleep-ms'), '--sleep-ms', DEFAULT_SLEEP_MS, 0),
    dryRun,
  };
};

/**
 * Whether a row's timestamp phase is foreign to the rows around it.
 *
 * Counting how often a phase appears is not enough: `regularMarketTime` at a market close
 * lands on the same wall clock every time, so APP accrued three separate rows at exactly
 * `20:00:01` and any count threshold would have blessed that as a real phase. Position is
 * what separates them. A genuine phase change is a DST switch, and every row after it keeps
 * the new phase, so the row that starts one always has a successor sharing it. A live-quote
 * key never does -- real bars sit on both sides.
 *
 * The sub-minute clause is a second, independent catch: exchanges open on whole minutes and
 * a trade clock does not, so a row carrying seconds is a quote key even when a neighbouring
 * row happens to share its phase.
 *
 * A row missing either neighbour is always left alone. The newest row in a series can
 * legitimately be the first bar of a new DST regime, and there is nothing after it yet to
 * prove otherwise.
 */
const isForeignPhase = (
  row: SourcedCandle,
  previous: SourcedCandle | undefined,
  next: SourcedCandle | undefined,
): boolean => {
  if (!previous) return false;
  const phase = row.time % DAY_MS;
  const previousDiffers = previous.time % DAY_MS !== phase;
  if (row.time % MINUTE_MS !== 0 && previousDiffers) return true;
  return previousDiffers && next !== undefined && next.time % DAY_MS !== phase;
};

/**
 * Decide what one ascending daily series needs, without touching a database.
 *
 * Returns an empty plan when nothing is foreign, so a clean or too-short series is left
 * exactly as it is.
 */
export const planDailyCandleRepair = (rows: readonly SourcedCandle[]): DailyRepairPlan => {
  const plan: DailyRepairPlan = { deleteTimes: [], rekeyed: [] };
  const foreign = rows.map((row, index) => isForeignPhase(row, rows[index - 1], rows[index + 1]));
  if (!foreign.some(Boolean)) return plan;

  const canonicalRows = rows.filter((_row, index) => !foreign[index]);
  const occupied = new Set(canonicalRows.map((row) => row.time));

  for (const [index, row] of rows.entries()) {
    if (!foreign[index]) continue;

    // The neighbouring canonical row carries the phase in force around this timestamp, so
    // a DST change moves the target with the series instead of against it.
    const neighbour =
      canonicalRows.filter((candidate) => candidate.time <= row.time).at(-1) ?? canonicalRows[0];
    if (!neighbour) continue;
    const phase = neighbour.time % DAY_MS;
    const target = Math.floor((row.time - phase) / DAY_MS) * DAY_MS + phase;

    plan.deleteTimes.push(row.time);
    if (occupied.has(target)) continue;
    occupied.add(target);
    plan.rekeyed.push({ ...row, time: target });
  }

  return plan;
};

export const repairDailyCandles = async (
  keys: readonly DailySeriesKey[],
  dependencies: DailyRepairDependencies,
  sleepMs = DEFAULT_SLEEP_MS,
): Promise<DailyRepairSummary> => {
  const summary: DailyRepairSummary = {
    series: 0,
    repaired: 0,
    deleted: 0,
    rekeyed: 0,
    failed: 0,
  };

  for (const key of keys) {
    summary.series += 1;
    try {
      const plan = planDailyCandleRepair(await dependencies.load(key));
      if (plan.deleteTimes.length > 0) {
        await dependencies.apply(key, plan);
        summary.repaired += 1;
        summary.deleted += plan.deleteTimes.length;
        summary.rekeyed += plan.rekeyed.length;
      }
    } catch (error) {
      summary.failed += 1;
      console.warn(
        `[repair-daily] ${key.venue}:${key.symbol} failed:`,
        error instanceof Error ? error.message : error,
      );
    }
    if (sleepMs > 0) await dependencies.sleep(sleepMs);
  }

  return summary;
};

/**
 * Series holding at least one row whose phase is foreign to its neighbours. The predicate
 * mirrors `isForeignPhase` exactly, so the queue never offers a series with no work.
 */
export const selectDailyRepairKeys = async (db: Db, limit: number): Promise<DailySeriesKey[]> => {
  const result = await db.query(
    `with marked as (
       select venue, symbol, time,
              mod(time, $2::bigint) as phase,
              lag(mod(time, $2::bigint)) over series as previous_phase,
              lead(mod(time, $2::bigint)) over series as next_phase
         from public.market_candles
        where interval = '1d'
       window series as (partition by venue, symbol order by time)
     )
     select venue, symbol
       from marked
      group by venue, symbol
     having bool_or(
              previous_phase is not null
              and previous_phase <> phase
              and (mod(time, $3::bigint) <> 0 or (next_phase is not null and next_phase <> phase))
            )
      order by venue, symbol
      limit $1`,
    [limit, DAY_MS, MINUTE_MS],
  );

  return result.rows.flatMap((row: Record<string, unknown>) => {
    const venue = String(row.venue);
    return isVenue(venue) ? [{ venue, symbol: String(row.symbol) }] : [];
  });
};

const loadDailySeries = async (db: Db, key: DailySeriesKey): Promise<SourcedCandle[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume, source_provider
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = '1d'
      order by time asc`,
    [key.venue, key.symbol],
  );

  return result.rows.map((row: Record<string, unknown>) => ({
    time: Number(row.time),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
    sourceProvider: row.source_provider as SourcedCandle['sourceProvider'],
  }));
};

/**
 * Write the moved rows and drop the originals together. Split across two statements, a
 * failure between them would delete the only record of a session.
 */
const applyDailyRepair = async (
  db: Db,
  key: DailySeriesKey,
  plan: DailyRepairPlan,
): Promise<void> => {
  const client = await db.connect();
  let discardClient = false;
  try {
    await client.query('begin');
    if (plan.rekeyed.length > 0) {
      await upsertCandlesInTransactionDetailed(client, key.venue, key.symbol, '1d', plan.rekeyed);
    }
    await client.query(
      `delete from public.market_candles
        where venue = $1 and symbol = $2 and interval = '1d' and time = any($3::bigint[])`,
      [key.venue, key.symbol, plan.deleteTimes],
    );
    await client.query('commit');
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
};

const main = async () => {
  const options = parseDailyRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 2);
  try {
    const keys = await selectDailyRepairKeys(db, options.limit);
    console.log(`[repair-daily] ${keys.length} series queued.`);

    if (options.dryRun) {
      for (const key of keys) {
        const plan = planDailyCandleRepair(await loadDailySeries(db, key));
        if (plan.deleteTimes.length === 0) continue;
        console.log(
          `[repair-daily] would drop ${plan.deleteTimes.length} and re-key ` +
            `${plan.rekeyed.length} row(s) for ${key.venue}:${key.symbol}: ` +
            plan.deleteTimes.map((time) => new Date(time).toISOString()).join(', '),
        );
      }
      return;
    }

    const summary = await repairDailyCandles(
      keys,
      {
        load: (key) => loadDailySeries(db, key),
        apply: (key, plan) => applyDailyRepair(db, key, plan),
        sleep: (ms) => delay(ms),
      },
      options.sleepMs,
    );

    console.log(
      `[repair-daily] series=${summary.series} repaired=${summary.repaired} ` +
        `deleted=${summary.deleted} rekeyed=${summary.rekeyed} failed=${summary.failed}`,
    );
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[repair-daily]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
