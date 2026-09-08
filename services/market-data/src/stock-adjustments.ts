import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import type { Db, DbQueryExecutor } from './db.ts';
import { isInterval } from './intervals.ts';
import {
  applyAdjustmentRepair,
  stageAdjustmentRepair,
  type AdjustmentRepairKey,
  type StagedAdjustmentRepair,
} from './repair-candle-adjustments.ts';
import {
  StockAdjustmentPendingError,
  type StockAdjustmentState,
  type StockSplit,
} from './stock-adjustment-types.ts';
import { stockSplitSignature } from './stock-splits.ts';
import type { SourcedCandle, Venue } from './types.ts';
import {
  fetchStockCandlesForPersistence,
  fetchStockSplits,
  type StockCandleFetchResult,
} from './upstream/stocks.ts';

const CHECK_INTERVAL_MS = 15 * 60_000;
const LEASE_MS = 10 * 60_000;
const MAX_STAGED_ROWS = 250_000;

interface AdjustmentPlan {
  key: AdjustmentRepairKey;
  plan: StagedAdjustmentRepair;
}

export interface StockAdjustmentDependencies {
  fetchSplits: typeof fetchStockSplits;
  fetchCandles: typeof fetchStockCandlesForPersistence;
  now(): number;
}

const DEFAULT_DEPENDENCIES: StockAdjustmentDependencies = {
  fetchSplits: fetchStockSplits,
  fetchCandles: fetchStockCandlesForPersistence,
  now: Date.now,
};

const selectState = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<StockAdjustmentState | null> => {
  const result = await db.query<StockAdjustmentState>(
    `select signature, epoch, extract(epoch from checked_at) * 1000 as "checkedAt", pending
     from public.stock_adjustment_state where symbol = $1`,
    [symbol],
  );
  return result.rows[0] ?? null;
};

const claimCheck = async (db: Db, symbol: string, token: string): Promise<boolean> => {
  const result = await db.query(
    `insert into public.stock_adjustment_state (symbol, lease_token, lease_expires_at)
     values ($1, $2, clock_timestamp() + $3 * interval '1 millisecond')
     on conflict (symbol) do update set lease_token = excluded.lease_token,
       lease_expires_at = excluded.lease_expires_at
     where stock_adjustment_state.lease_token is null
        or stock_adjustment_state.lease_expires_at < clock_timestamp()
     returning symbol`,
    [symbol, token, LEASE_MS],
  );
  return result.rows.length === 1;
};

const renewClaim = async (db: Db, symbol: string, token: string): Promise<void> => {
  const result = await db.query(
    `update public.stock_adjustment_state
     set lease_expires_at = clock_timestamp() + $3 * interval '1 millisecond'
     where symbol = $1 and lease_token = $2 returning symbol`,
    [symbol, token, LEASE_MS],
  );
  if (result.rows.length !== 1) throw new StockAdjustmentPendingError();
};

const hasPreSplitHistory = async (db: Db, symbol: string, splitTime: number): Promise<boolean> => {
  if (splitTime === 0) return false;
  const result = await db.query<{ affected: boolean }>(
    `select exists (select 1 from public.market_candles where venue = 'stocks'
     and symbol = $1 and time < $2) as affected`,
    [symbol, splitTime],
  );
  return result.rows[0]?.affected === true;
};

const loadRepairRows = async (
  db: Db,
  key: AdjustmentRepairKey,
  after: number,
  limit: number,
): Promise<SourcedCandle[]> => {
  const result = await db.query<SourcedCandle>(
    `select time, open, high, low, close, volume, source_provider as "sourceProvider"
     from public.market_candles where venue = 'stocks' and symbol = $1 and interval = $2
       and time > $3 order by time limit $4`,
    [key.symbol, key.interval, after, limit],
  );
  return result.rows;
};

const stageSymbolRepair = async (
  db: Db,
  symbol: string,
  token: string,
  dependencies: StockAdjustmentDependencies,
  signal?: AbortSignal,
): Promise<AdjustmentPlan[]> => {
  const series = await db.query<{ interval: string }>(
    `select distinct interval from public.market_candles
     where venue = 'stocks' and symbol = $1 order by interval`,
    [symbol],
  );
  const plans: AdjustmentPlan[] = [];
  let checked = 0;
  for (const row of series.rows) {
    if (!isInterval(row.interval)) throw new Error('Unsupported stored stock interval.');
    const key = { symbol, interval: row.interval };
    const plan = await stageAdjustmentRepair(
      key,
      {
        load: async (target, after, limit) => {
          signal?.throwIfAborted();
          await renewClaim(db, symbol, token);
          return loadRepairRows(db, target, after, limit);
        },
        fetch: async (target, start, end) => {
          const result = await dependencies.fetchCandles(
            symbol,
            target.interval,
            start,
            end,
            10_000,
            config.fetchTimeoutMs,
            signal,
          );
          if (result.degraded)
            throw new Error('Incomplete provider coverage during stock adjustment.');
          return result.candles;
        },
        audit: async () => {}, // Durable original/replacement audit commits with the replacement below.
        sleep: (ms) => delay(ms, undefined, { signal }),
      },
      MAX_STAGED_ROWS - checked,
    );
    checked += plan.checked;
    if (checked > MAX_STAGED_ROWS || plan.unavailableTimes.length > 0) {
      throw new StockAdjustmentPendingError();
    }
    plans.push({ key, plan });
  }
  return plans;
};

/** Publish every interval and its epoch together; a conflict rolls back the whole symbol. */
const publishRepair = async (
  db: Db,
  symbol: string,
  token: string,
  signature: string,
  plans: readonly AdjustmentPlan[],
  now: number,
  repaired: boolean,
  splits: readonly StockSplit[],
): Promise<number> => {
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('begin');
    const locked = await client.query<{ epoch: number; pending: boolean }>(
      `select epoch, pending from public.stock_adjustment_state
       where symbol = $1 and lease_token = $2 for update`,
      [symbol, token],
    );
    const current = locked.rows[0];
    if (!current) throw new StockAdjustmentPendingError();
    // A candle response may report a new action while this metadata check awaits upstream.
    if (current.pending && !repaired) throw new StockAdjustmentPendingError(current.epoch);
    const epoch = current.epoch + (repaired ? 1 : 0);
    for (const { key, plan } of plans) {
      await client.query(
        `insert into public.stock_adjustment_audit (symbol, epoch, interval, signature, replacements)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [symbol, epoch, key.interval, signature, JSON.stringify(plan.replacements)],
      );
      const applied = await applyAdjustmentRepair(client, key, plan.replacements);
      if (applied.length !== plan.replacements.length) throw new StockAdjustmentPendingError();
    }
    await client.query(
      `update public.stock_adjustment_state set signature = $3, epoch = $4,
       checked_at = to_timestamp($5 / 1000.0), pending = false,
       lease_token = null, lease_expires_at = null, split_events = $6::jsonb
       where symbol = $1 and lease_token = $2`,
      [symbol, token, signature, epoch, now, JSON.stringify(splits)],
    );
    await client.query('commit');
    return epoch;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
};

const checkClaimedSymbol = async (
  db: Db,
  symbol: string,
  token: string,
  dependencies: StockAdjustmentDependencies,
  signal?: AbortSignal,
): Promise<number> => {
  const state = await selectState(db, symbol);
  const now = dependencies.now();
  const splits = await dependencies.fetchSplits(symbol, config.fetchTimeoutMs, now, signal);
  const signature = stockSplitSignature(splits);
  const repaired =
    state?.signature != null
      ? state.signature !== signature || state.pending
      : await hasPreSplitHistory(db, symbol, splits.at(-1)?.time ?? 0);
  if (repaired) {
    await db.query(
      `update public.stock_adjustment_state set pending = true
       where symbol = $1 and lease_token = $2`,
      [symbol, token],
    );
  }
  // A chart timeout must not repeatedly cancel a large repair halfway through staging.
  // Its durable lease and independent deadline let the next request observe completion.
  const repairSignal = repaired ? AbortSignal.timeout(LEASE_MS) : signal;
  const plans = repaired
    ? await stageSymbolRepair(db, symbol, token, dependencies, repairSignal)
    : [];
  if (repaired) {
    const latest = await dependencies.fetchSplits(
      symbol,
      config.fetchTimeoutMs,
      dependencies.now(),
      repairSignal,
    );
    if (stockSplitSignature(latest) !== signature) throw new StockAdjustmentPendingError();
  }
  repairSignal?.throwIfAborted();
  return publishRepair(db, symbol, token, signature, plans, now, repaired, splits);
};

/** Coalesce checks in Postgres; only a changed provider event re-fetches historical candles. */
export const ensureStockAdjustment = async (
  db: Db,
  venue: Venue,
  symbol: string,
  signal?: AbortSignal,
  dependencies: StockAdjustmentDependencies = DEFAULT_DEPENDENCIES,
): Promise<number | undefined> => {
  if (venue !== 'stocks') return undefined;
  signal?.throwIfAborted();
  const state = await selectState(db, symbol);
  if (
    state &&
    !state.pending &&
    state.checkedAt !== null &&
    dependencies.now() - Number(state.checkedAt) < CHECK_INTERVAL_MS
  )
    return state.epoch;
  const token = randomUUID();
  if (!(await claimCheck(db, symbol, token))) {
    throw new StockAdjustmentPendingError(state?.epoch ?? 0);
  }
  try {
    return await checkClaimedSymbol(db, symbol, token, dependencies, signal);
  } catch (error) {
    await db.query(
      `update public.stock_adjustment_state set lease_token = null, lease_expires_at = null
       where symbol = $1 and lease_token = $2`,
      [symbol, token],
    );
    signal?.throwIfAborted();
    console.warn(
      `[market-data] adjustment check failed for ${symbol}:`,
      error instanceof Error ? error.message : String(error),
    );
    throw new StockAdjustmentPendingError(state?.epoch ?? 0);
  }
};

/** A newly observed split bypasses the metadata TTL before any adjusted row is inserted. */
export const verifyFetchedStockAdjustment = async (
  db: Db,
  venue: Venue,
  symbol: string,
  epoch: number | undefined,
  observation: Pick<StockCandleFetchResult, 'splitEvents' | 'splitEventCoverage'>,
  signal?: AbortSignal,
  dependencies: StockAdjustmentDependencies = DEFAULT_DEPENDENCIES,
): Promise<void> => {
  if (venue !== 'stocks' || epoch === undefined) return;
  const { splitEvents: events, splitEventCoverage: coverage } = observation;
  let unknownEvents = false;
  if (events !== undefined) {
    const result = await db.query<{ split_events: StockSplit[]; checkedAt: number | null }>(
      `select split_events, extract(epoch from checked_at) * 1000 as "checkedAt"
       from public.stock_adjustment_state where symbol = $1`,
      [symbol],
    );
    const known = result.rows[0]?.split_events ?? [];
    const checkedAt = result.rows[0]?.checkedAt;
    unknownEvents = events.some(
      (event) =>
        !known.some(
          (stored) =>
            stored.time === event.time &&
            stored.numerator === event.numerator &&
            stored.denominator === event.denominator,
        ),
    );
    if (
      !unknownEvents &&
      checkedAt != null &&
      coverage !== undefined &&
      coverage.start <= Number(checkedAt) &&
      coverage.end > dependencies.now()
    )
      return;
  }
  // An old Yahoo window cannot reveal a new split outside its event range. Also
  // recheck when a slow response crosses the query's exclusive event boundary.
  await db.query(
    `update public.stock_adjustment_state set checked_at = null,
     pending = pending or $3 where symbol = $1 and epoch = $2`,
    [symbol, epoch, unknownEvents],
  );
  const current = await ensureStockAdjustment(db, venue, symbol, signal, dependencies);
  if (current !== epoch) throw new StockAdjustmentPendingError(current ?? epoch);
};
