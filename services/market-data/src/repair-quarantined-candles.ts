import { fileURLToPath } from 'node:url';

import { config } from './config.ts';
import {
  createDb,
  logHeldClientErrors,
  logIdleClientErrors,
  upsertCandlesInTransactionDetailed,
  type Db,
} from './db.ts';
import { INTERVAL_MS, isInterval, type Interval } from './intervals.ts';
import {
  fetchStockCandlesWithProvider,
  type StockCandleFetchResult,
  type StockProviderMode,
} from './upstream/stocks.ts';
import {
  isVenue,
  tradingHoursForVenue,
  validateCandle,
  venueAllowsNonPositivePrices,
  type SourcedCandle,
  type Venue,
} from './types.ts';

const DEFAULT_LIMIT = 1_000;
const DEFAULT_SLEEP_MS = 250;
const FETCH_LIMIT = 100;
const MAX_REPAIR_ERROR_LENGTH = 2_000;

export interface QuarantinedCandleKey {
  venue: Venue;
  symbol: string;
  interval: Interval;
  time: number;
}

export interface QuarantineRepairDependencies {
  fetch(
    key: QuarantinedCandleKey,
    windowStart: number,
    windowEnd: number,
  ): Promise<StockCandleFetchResult>;
  restore(
    key: QuarantinedCandleKey,
    candle: SourcedCandle,
    provider: StockProviderMode,
  ): Promise<boolean>;
  markUnresolved(
    key: QuarantinedCandleKey,
    provider: StockProviderMode | null,
    error: string,
  ): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface QuarantineRepairSummary {
  processed: number;
  repaired: number;
  unresolved: number;
  skipped: number;
}

interface RepairCliOptions {
  limit: number;
  sleepMs: number;
}

const parseNonnegativeInteger = (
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

export const parseRepairArgs = (argv: string[]): RepairCliOptions => {
  const options = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--(limit|sleep-ms)=(.*)$/.exec(arg);
    if (!match) {
      throw new Error(`Unknown or malformed option: ${arg}. Expected --limit=N or --sleep-ms=N.`);
    }
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  return {
    limit: parseNonnegativeInteger(options.get('limit'), '--limit', DEFAULT_LIMIT, 1),
    sleepMs: parseNonnegativeInteger(options.get('sleep-ms'), '--sleep-ms', DEFAULT_SLEEP_MS, 0),
  };
};

export const exactRepairWindowEnd = (key: QuarantinedCandleKey): number => {
  const end = key.time + INTERVAL_MS[key.interval];
  if (!Number.isSafeInteger(end) || end <= key.time) {
    throw new Error(
      `Cannot calculate repair window for ${key.venue}:${key.symbol} ${key.interval} at ${String(key.time)}.`,
    );
  }
  return end;
};

const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, MAX_REPAIR_ERROR_LENGTH);

export const repairQuarantinedCandles = async (
  keys: readonly QuarantinedCandleKey[],
  dependencies: QuarantineRepairDependencies,
  sleepMs = DEFAULT_SLEEP_MS,
): Promise<QuarantineRepairSummary> => {
  const summary: QuarantineRepairSummary = {
    processed: 0,
    repaired: 0,
    unresolved: 0,
    skipped: 0,
  };

  for (const key of keys) {
    summary.processed += 1;
    let provider: StockProviderMode | null = null;

    try {
      const result = await dependencies.fetch(key, key.time, exactRepairWindowEnd(key));
      const exactCandle = result.candles.find((candle) => candle.time === key.time);
      provider =
        exactCandle?.sourceProvider === 'alpaca_sip'
          ? 'alpaca'
          : exactCandle?.sourceProvider === 'yahoo'
            ? 'yahoo'
            : result.provider;

      if (exactCandle === undefined) {
        await dependencies.markUnresolved(
          key,
          provider,
          `Provider returned no candle at the exact quarantined timestamp ${String(key.time)}.`,
        );
        summary.unresolved += 1;
      } else {
        const invalidReason = validateCandle(exactCandle, {
          allowNonPositivePrices: venueAllowsNonPositivePrices(key.venue),
        });
        if (invalidReason !== null) {
          await dependencies.markUnresolved(
            key,
            provider,
            `Provider returned an invalid exact candle: ${invalidReason}.`,
          );
          summary.unresolved += 1;
        } else if (await dependencies.restore(key, exactCandle, provider)) {
          summary.repaired += 1;
        } else {
          summary.skipped += 1;
        }
      }
    } catch (error) {
      const message = errorMessage(error);
      await dependencies.markUnresolved(key, provider, message);
      summary.unresolved += 1;
    }

    if (sleepMs > 0 && summary.processed < keys.length) {
      await dependencies.sleep(sleepMs);
    }
  }

  return summary;
};

interface QuarantineRow {
  venue: string;
  symbol: string;
  interval: string;
  time: number;
}

const toQuarantinedCandleKey = (row: QuarantineRow): QuarantinedCandleKey => {
  if (!isVenue(row.venue)) throw new Error(`Quarantine contains invalid venue "${row.venue}".`);
  if (!isInterval(row.interval)) {
    throw new Error(`Quarantine contains invalid interval "${row.interval}".`);
  }
  if (!row.symbol.trim()) throw new Error('Quarantine contains an empty symbol.');
  if (!Number.isSafeInteger(row.time) || row.time <= 0) {
    throw new Error(`Quarantine contains invalid candle time ${String(row.time)}.`);
  }

  return {
    venue: row.venue,
    symbol: row.symbol,
    interval: row.interval,
    time: row.time,
  };
};

/**
 * What a run asks the providers for. A clean-up script ends a row's reason with its source
 * ("off the regular grid, source legacy"), which its undo needs. Those bars went on purpose: no provider
 * has one to put back, and as the oldest rows they would fill every run.
 */
const REPAIRABLE = `repaired_at is null and quarantine_reason not like '%, source %'`;

export const listUnresolvedQuarantinedKeys = async (
  db: Db,
  limit: number,
): Promise<QuarantinedCandleKey[]> => {
  const result = await db.query(
    `select venue, symbol, interval, time
       from public.market_candles_quarantine
      where ${REPAIRABLE}
      order by quarantined_at asc, venue asc, symbol asc, interval asc, time asc
      limit $1`,
    [limit],
  );
  return (result.rows as QuarantineRow[]).map(toQuarantinedCandleKey);
};

export const countUnresolvedQuarantinedKeys = async (db: Db): Promise<number> => {
  const result = await db.query(
    `select count(*)::int as count
       from public.market_candles_quarantine
      where ${REPAIRABLE}`,
  );
  return Number((result.rows[0] as { count?: number } | undefined)?.count ?? 0);
};

export const markQuarantineRepairUnresolved = async (
  db: Db,
  key: QuarantinedCandleKey,
  provider: StockProviderMode | null,
  error: string,
): Promise<void> => {
  await db.query(
    `update public.market_candles_quarantine
        set repair_attempts = repair_attempts + 1,
            last_repair_attempt_at = now(),
            last_repair_provider = $5,
            last_repair_error = $6
      where venue = $1 and symbol = $2 and interval = $3 and time = $4
        and repaired_at is null`,
    [
      key.venue,
      key.symbol,
      key.interval,
      key.time,
      provider,
      error.slice(0, MAX_REPAIR_ERROR_LENGTH),
    ],
  );
};

export const restoreQuarantinedCandle = async (
  db: Db,
  key: QuarantinedCandleKey,
  candle: SourcedCandle,
  provider: StockProviderMode,
): Promise<boolean> => {
  if (candle.time !== key.time) {
    throw new Error(
      `Refusing to restore non-exact candle time ${String(candle.time)} for quarantined key ${String(key.time)}.`,
    );
  }
  const invalidReason = validateCandle(candle, {
    allowNonPositivePrices: venueAllowsNonPositivePrices(key.venue),
  });
  if (invalidReason !== null) {
    throw new Error(`Refusing to restore invalid candle: ${invalidReason}.`);
  }

  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let discardClient = false;
  try {
    await client.query('begin');
    const unresolved = await client.query(
      `select 1
         from public.market_candles_quarantine
        where venue = $1 and symbol = $2 and interval = $3 and time = $4
          and repaired_at is null
        for update`,
      [key.venue, key.symbol, key.interval, key.time],
    );
    if (unresolved.rowCount === 0) {
      await client.query('commit');
      return false;
    }

    const upsert = await upsertCandlesInTransactionDetailed(
      client,
      key.venue,
      key.symbol,
      key.interval,
      [candle],
    );
    if (upsert.rejected > 0) {
      throw new Error('Refusing to mark a regressive forming-period snapshot as repaired.');
    }
    await client.query(
      `update public.market_candles_quarantine
          set repair_attempts = repair_attempts + 1,
              last_repair_attempt_at = now(),
              last_repair_provider = $5,
              last_repair_error = null,
              repaired_at = now()
        where venue = $1 and symbol = $2 and interval = $3 and time = $4`,
      [key.venue, key.symbol, key.interval, key.time, provider],
    );
    await client.query('commit');
    return true;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release(discardClient);
  }
};

const main = async (): Promise<void> => {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');
  const options = parseRepairArgs(process.argv.slice(2));
  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);

  try {
    const keys = await listUnresolvedQuarantinedKeys(db, options.limit);
    console.log(`[quarantine-repair] selected=${keys.length} limit=${options.limit}`);
    const summary = await repairQuarantinedCandles(
      keys,
      {
        fetch: (key, start, end) =>
          fetchStockCandlesWithProvider(
            key.symbol,
            key.interval,
            start,
            end,
            FETCH_LIMIT,
            config.fetchTimeoutMs,
            undefined,
            { allowNonPositivePrices: venueAllowsNonPositivePrices(key.venue) },
            tradingHoursForVenue(key.venue),
          ),
        restore: (key, candle, provider) => restoreQuarantinedCandle(db, key, candle, provider),
        markUnresolved: (key, provider, error) =>
          markQuarantineRepairUnresolved(db, key, provider, error),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      options.sleepMs,
    );
    const remaining = await countUnresolvedQuarantinedKeys(db);
    console.log(
      `[quarantine-repair] processed=${summary.processed} repaired=${summary.repaired} unresolved=${summary.unresolved} skipped=${summary.skipped} remaining=${remaining}`,
    );
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[quarantine-repair] failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
