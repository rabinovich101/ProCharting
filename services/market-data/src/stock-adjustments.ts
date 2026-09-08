import { randomUUID } from 'node:crypto';

import { config } from './config.ts';
import type { Db, DbQueryExecutor } from './db.ts';
import {
  STOCK_ADJUSTMENT_CHECK_INTERVAL_MS,
  StockAdjustmentPendingError,
  type StockAdjustmentState,
  type StockSplit,
} from './stock-adjustment-types.ts';
import { stockSplitSignature } from './stock-splits.ts';
import type { Venue } from './types.ts';
import { fetchStockSplits, type StockCandleFetchResult } from './upstream/stocks.ts';

const LEASE_MS = 60_000;
const METADATA_BUDGET_MS = 3_000;

export interface StockAdjustmentDependencies {
  fetchSplits: typeof fetchStockSplits;
  now(): number;
}

const DEFAULT_DEPENDENCIES: StockAdjustmentDependencies = {
  fetchSplits: fetchStockSplits,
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

/** An established snapshot can remain readable when metadata refresh is unavailable. */
export const readableStockAdjustmentEpoch = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<number | undefined> => {
  const state = await selectState(db, symbol);
  return state?.signature != null && !state.pending ? state.epoch : undefined;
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

/** Publish metadata only; requested ranges acquire the new basis when persisted. */
const publishAdjustmentEpoch = async (
  db: Db,
  symbol: string,
  token: string,
  splits: readonly StockSplit[],
  now: number,
): Promise<number> => {
  const signature = stockSplitSignature(splits);
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('begin');
    const locked = await client.query<StockAdjustmentState & { split_events: StockSplit[] }>(
      `select signature, epoch, pending, split_events from public.stock_adjustment_state
       where symbol = $1 and lease_token = $2 for update`,
      [symbol, token],
    );
    const current = locked.rows[0];
    if (!current) throw new StockAdjustmentPendingError();
    // Preserve newer event evidence reported while this metadata request was in flight.
    if (
      current.pending &&
      current.split_events.some(
        (known) =>
          !splits.some(
            (event) =>
              event.time === known.time &&
              event.numerator === known.numerator &&
              event.denominator === known.denominator,
          ),
      )
    ) {
      throw new StockAdjustmentPendingError(current.epoch);
    }
    const epoch = current.epoch + (current.signature !== signature ? 1 : 0);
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

/** Coalesce short metadata checks without fetching unrelated candle history. */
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
    state?.signature != null &&
    !state.pending &&
    state.checkedAt !== null &&
    dependencies.now() - Number(state.checkedAt) < STOCK_ADJUSTMENT_CHECK_INTERVAL_MS
  ) {
    return state.epoch;
  }
  const token = randomUUID();
  if (!(await claimCheck(db, symbol, token))) {
    throw new StockAdjustmentPendingError(state?.epoch ?? 0);
  }
  try {
    // Bound the complete metadata operation, including provider retries, so an
    // established lake snapshot can return before the gateway request expires.
    const timeoutMs = Math.min(config.fetchTimeoutMs, METADATA_BUDGET_MS);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const metadataSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const splits = await dependencies.fetchSplits(
      symbol,
      timeoutMs,
      dependencies.now(),
      metadataSignal,
    );
    metadataSignal.throwIfAborted();
    signal?.throwIfAborted();
    return await publishAdjustmentEpoch(db, symbol, token, splits, dependencies.now());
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
