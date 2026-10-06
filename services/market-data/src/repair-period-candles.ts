/**
 * Restate the weekly/monthly periods that migration 023 touched.
 *
 * 023 removes the duplicate rows but deliberately does not merge them: the
 * duplicates mix cumulative same-day restatements with genuinely disjoint days,
 * and picking the wrong arithmetic inflates volume by orders of magnitude (the
 * 440 stored APP rows sum to 234,927,026 against a true ~1.17M). It keeps the
 * provider's period-open row instead and leaves restatement to this script,
 * which refetches each affected period and lets `canonicalizePeriodCandles`
 * rebuild the bar.
 *
 * Two classes of work, both read from the 023 audit table:
 *   - `survivor_is_canonical = false` -- the kept row is itself non-canonical,
 *     so the period has no trustworthy bar and MUST be refetched.
 *   - the rest -- the kept row is the true period open but may predate the
 *     duplicates it outlived, so refetching restates it.
 * Successful groups are marked with `repair_completed_at`; every attempt is
 * marked with `repair_last_attempted_at`. Failed or empty groups remain pending,
 * but attempt ordering rotates bounded reruns past them instead of starving the
 * rest of the queue.
 *
 * Usage: npm --prefix services/market-data run repair-period -- [--limit=N] [--sleep-ms=N] [--dry-run]
 */
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import { createDb, logIdleClientErrors, upsertCandlesDetailed, type Db } from './db.ts';
import { canonicalPeriodOpen, INTERVAL_MS, isInterval, type Interval } from './intervals.ts';
import { fetchStockCandlesForPersistence } from './upstream/stocks.ts';
import { isVenue, venueAllowsNonPositivePrices, type Venue } from './types.ts';

const DEFAULT_LIMIT = 1_000;
const DEFAULT_SLEEP_MS = 250;
const FETCH_TIMEOUT_MS = 12_000;

export interface PeriodRepairKey {
  venue: Venue;
  symbol: string;
  interval: '1w' | '1M';
  periodOpen: number;
  /** True when the row 023 kept is itself non-canonical, so the period has no good bar. */
  survivorIsCanonical: boolean;
}

export interface PeriodRepairDependencies {
  fetch(key: PeriodRepairKey, windowStart: number, windowEnd: number): Promise<boolean>;
  markAttempted(key: PeriodRepairKey): Promise<void>;
  markRepaired(key: PeriodRepairKey): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface PeriodRepairSummary {
  processed: number;
  restated: number;
  empty: number;
  failed: number;
}

interface PeriodRepairCliOptions {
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

export const parsePeriodRepairArgs = (argv: string[]): PeriodRepairCliOptions => {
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
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  return {
    limit: parsePositiveInteger(options.get('limit'), '--limit', DEFAULT_LIMIT, 1),
    sleepMs: parsePositiveInteger(options.get('sleep-ms'), '--sleep-ms', DEFAULT_SLEEP_MS, 0),
    dryRun,
  };
};

/**
 * The refetch window for a period. Weekly periods run a full seven days from the
 * UTC Monday; monthly periods run to the first of the next month, so an
 * irregular calendar month is never truncated to a fixed width.
 */
export const periodRepairWindow = (key: PeriodRepairKey): { start: number; end: number } => {
  if (key.interval === '1w') {
    return { start: key.periodOpen, end: key.periodOpen + INTERVAL_MS['1w'] };
  }
  const date = new Date(key.periodOpen);
  return {
    start: key.periodOpen,
    end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
  };
};

export const selectPeriodRepairKeys = async (db: Db, limit: number): Promise<PeriodRepairKey[]> => {
  const result = await db.query(
    `select venue, symbol, interval, period_open,
            bool_and(survivor_is_canonical) as survivor_is_canonical,
            bool_or(
              repair_completed_at is null and repair_last_attempted_at is null
            ) as has_unattempted_row,
            min(repair_last_attempted_at) filter (
              where repair_completed_at is null
            ) as oldest_pending_attempt
       from public.market_candles_period_dedupe_audit
      group by venue, symbol, interval, period_open
     having bool_or(repair_completed_at is null)
      -- Never-attempted periods lead. Thereafter oldest-attempted leads, so
      -- persistent provider gaps cannot occupy a bounded page forever.
      order by has_unattempted_row desc,
               oldest_pending_attempt asc nulls first,
               bool_and(survivor_is_canonical) asc,
               period_open desc
      limit $1`,
    [limit],
  );

  return result.rows.flatMap((row: Record<string, unknown>) => {
    const venue = String(row.venue);
    const interval = String(row.interval);
    if (!isVenue(venue) || !isInterval(interval)) return [];
    if (interval !== '1w' && interval !== '1M') return [];
    return [
      {
        venue,
        symbol: String(row.symbol),
        interval,
        periodOpen: Number(row.period_open),
        survivorIsCanonical: row.survivor_is_canonical === true,
      },
    ];
  });
};

export const repairPeriodCandles = async (
  keys: readonly PeriodRepairKey[],
  dependencies: PeriodRepairDependencies,
  sleepMs = DEFAULT_SLEEP_MS,
): Promise<PeriodRepairSummary> => {
  const summary: PeriodRepairSummary = { processed: 0, restated: 0, empty: 0, failed: 0 };

  for (const key of keys) {
    summary.processed += 1;
    const window = periodRepairWindow(key);
    try {
      const restated = await dependencies.fetch(key, window.start, window.end);
      if (!restated) {
        await dependencies.markAttempted(key);
        summary.empty += 1;
      } else {
        await dependencies.markRepaired(key);
        summary.restated += 1;
      }
    } catch (error) {
      summary.failed += 1;
      try {
        await dependencies.markAttempted(key);
      } catch (markerError) {
        console.warn(
          `[repair-period] ${key.venue}:${key.symbol} ${key.interval} ` +
            `${new Date(key.periodOpen).toISOString()} could not record the attempt:`,
          markerError instanceof Error ? markerError.message : markerError,
        );
      }
      console.warn(
        `[repair-period] ${key.venue}:${key.symbol} ${key.interval} ` +
          `${new Date(key.periodOpen).toISOString()} failed:`,
        error instanceof Error ? error.message : error,
      );
    }
    if (sleepMs > 0) await dependencies.sleep(sleepMs);
  }

  return summary;
};

const main = async (): Promise<void> => {
  const options = parsePeriodRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);
  try {
    const keys = await selectPeriodRepairKeys(db, options.limit);
    console.log(`[repair-period] ${keys.length} pending period(s) queued.`);
    const needingRefetch = keys.filter((key) => !key.survivorIsCanonical).length;
    if (needingRefetch > 0) {
      console.log(`[repair-period] ${needingRefetch} have no canonical bar and are prioritised.`);
    }
    if (options.dryRun) {
      for (const key of keys) {
        console.log(
          `[repair-period] would restate ${key.venue}:${key.symbol} ${key.interval} ` +
            `${new Date(key.periodOpen).toISOString()}` +
            `${key.survivorIsCanonical ? '' : '  (no canonical bar)'}`,
        );
      }
      return;
    }

    const summary = await repairPeriodCandles(
      keys,
      {
        fetch: async (key, windowStart, windowEnd) => {
          const result = await fetchStockCandlesForPersistence(
            key.symbol,
            key.interval as Interval,
            windowStart,
            windowEnd,
            // A period is one bar; ask for a small margin, not a page.
            8,
            FETCH_TIMEOUT_MS,
            undefined,
            { allowNonPositivePrices: venueAllowsNonPositivePrices(key.venue) },
          );
          // Only bars belonging to this period may be written back.
          const candles = result.candles.filter(
            (candle) => canonicalPeriodOpen(candle.time, key.interval) === key.periodOpen,
          );
          if (candles.length === 0) return false;
          // A byte-identical canonical bar is still a successful repair, but a
          // refused forming-period candidate -- a later key move or a lower-ranked
          // provider -- must remain pending. A poorer same-key snapshot is merged,
          // not refused. The detailed result distinguishes the cases even though
          // each can change zero database rows.
          const upsert = await upsertCandlesDetailed(
            db,
            key.venue,
            key.symbol,
            key.interval,
            candles,
          );
          return upsert.rejected === 0;
        },
        markAttempted: async (key) => {
          const result = await db.query(
            `update public.market_candles_period_dedupe_audit
                set repair_last_attempted_at = clock_timestamp()
              where venue = $1 and symbol = $2 and interval = $3 and period_open = $4`,
            [key.venue, key.symbol, key.interval, key.periodOpen],
          );
          if ((result.rowCount ?? 0) === 0) {
            throw new Error('audit period disappeared before its attempt was recorded');
          }
        },
        markRepaired: async (key) => {
          const result = await db.query(
            `update public.market_candles_period_dedupe_audit
                set repair_last_attempted_at = clock_timestamp(),
                    repair_completed_at = clock_timestamp()
              where venue = $1 and symbol = $2 and interval = $3 and period_open = $4`,
            [key.venue, key.symbol, key.interval, key.periodOpen],
          );
          if ((result.rowCount ?? 0) === 0) {
            throw new Error('audit period disappeared before repair completion was recorded');
          }
        },
        sleep: (ms) => delay(ms),
      },
      options.sleepMs,
    );

    console.log(
      `[repair-period] processed=${summary.processed} restated=${summary.restated} ` +
        `empty=${summary.empty} failed=${summary.failed}`,
    );
    if (summary.failed > 0 || summary.empty > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[repair-period]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
