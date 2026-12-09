import { config } from './config.ts';
import type { DbQueryExecutor } from './db.ts';
import type { Venue } from './intervals.ts';

/** One interval of the snapshot as `/coverage` just read it: the tally's cache identity. */
export interface SnapshotIntervalIdentity {
  symbols: number;
  /** `max(updated_at)::text` of the interval's rows. */
  newestUpdate: string | null;
}
export interface ReadyMarkerCount {
  symbols: number;
  missing: number;
}
export type ReadyMarkerRegistry = 'trendline' | 'proscript' | 'volume-zone';

/** A full recount at least this often bounds any drift the delta rule cannot see. */
export const READY_MARKER_TALLY_MAX_AGE_MS = 6 * 3_600_000;

interface ReadyMarkerTally {
  /** Sorted ready columns joined with '\n'. */
  wanted: string;
  /** `identity.newestUpdate` read BEFORE the rows. */
  stamp: string | null;
  /** `Date.now()` of the last full read. */
  fullCountAt: number;
  /** Symbol -> the wanted columns its `values` carries. */
  ready: Map<string, readonly string[]>;
}

/** Keyed `${registry}|${venue}|${interval}`. */
const tallies = new Map<string, ReadyMarkerTally>();
/** Calls since the last shadow comparison, by the same key. */
const shadowCalls = new Map<string, number>();

export const clearReadyMarkerTallies = (): void => {
  tallies.clear();
  shadowCalls.clear();
};

/** Test hook: the stored tally's symbol map, so a test can corrupt it. */
export const readyMarkerTallyForTest = (
  registry: ReadyMarkerRegistry,
  venue: Venue,
  interval: string,
): Map<string, readonly string[]> | undefined => tallies.get(`${registry}|${venue}|${interval}`)?.ready;

const uniqueSorted = (values: readonly string[]): string[] => [...new Set(values)].sort();

/**
 * The count `/coverage` ran on every call before the tally: one pass over the interval's rows per
 * wanted column, each detoasting the whole `values` document. Kept with its text unchanged, so
 * `pg_stat_statements` still files it under the same queryid: trend lines and ProScript share one
 * statement, zones have their own. It is what the flag-off path and the shadow comparison run.
 */
export const countReadyMarkersBySql = async (
  db: DbQueryExecutor,
  registry: ReadyMarkerRegistry,
  venue: Venue,
  interval: string,
  readyColumns: readonly string[],
): Promise<Map<string, ReadyMarkerCount>> => {
  const wanted = uniqueSorted(readyColumns);
  const counts = new Map<string, ReadyMarkerCount>();
  if (wanted.length === 0) return counts;
  if (registry === 'volume-zone' && interval !== '1d') {
    throw new Error(`S/R Vol zones are counted on the daily rows only, not ${interval}`);
  }
  const result =
    registry === 'volume-zone'
      ? await db.query(
          `select wanted.ready_column,
              count(*)::int as symbols,
              count(*) filter (where not (metrics.values ? wanted.ready_column))::int as missing
         from unnest($2::text[]) as wanted(ready_column)
         join public.scanner_metrics as metrics
           on metrics.venue = $1 and metrics.interval = '1d'
        group by wanted.ready_column`,
          [venue, wanted],
        )
      : await db.query(
          `select wanted.interval,
              wanted.ready_column,
              count(*)::int as symbols,
              count(*) filter (where not (metrics.values ? wanted.ready_column))::int as missing
         from unnest($2::text[], $3::text[]) as wanted(interval, ready_column)
         join public.scanner_metrics as metrics
           on metrics.venue = $1 and metrics.interval = wanted.interval
        group by wanted.interval, wanted.ready_column`,
          [venue, wanted.map(() => interval), wanted],
        );
  for (const raw of result.rows as Array<Record<string, unknown>>) {
    counts.set(String(raw.ready_column), {
      symbols: Number(raw.symbols ?? 0),
      missing: Number(raw.missing ?? 0),
    });
  }
  return counts;
};

/**
 * Which wanted columns each row carries: one detoast per row whatever the number of columns. With
 * `since`, only the rows written at or after it; the bound is inclusive because rows sharing the
 * stamp's microsecond may have committed after the stamp was read.
 */
const readPresentMarkers = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: string,
  wanted: readonly string[],
  since: string | null,
): Promise<Array<[string, readonly string[]]>> => {
  const result = await db.query(
    `select metrics.symbol,
            array(select present.key
                    from jsonb_object_keys(metrics.values) as present(key)
                   where present.key = any($3::text[])) as ready
       from public.scanner_metrics as metrics
      where metrics.venue = $1 and metrics.interval = $2${
        since === null ? '' : '\n        and metrics.updated_at >= $4::timestamptz'
      }`,
    since === null ? [venue, interval, wanted] : [venue, interval, wanted, since],
  );
  return (result.rows as Array<{ symbol: unknown; ready: unknown }>).map((row) => [
    String(row.symbol),
    Array.isArray(row.ready) ? row.ready.map(String) : [],
  ]);
};

const readTally = async (
  db: DbQueryExecutor,
  key: string,
  venue: Venue,
  interval: string,
  wantedColumns: readonly string[],
  identity: SnapshotIntervalIdentity | undefined,
): Promise<Map<string, readonly string[]>> => {
  const wanted = wantedColumns.join('\n');
  const held = tallies.get(key);
  if (
    identity !== undefined &&
    held !== undefined &&
    held.wanted === wanted &&
    Date.now() - held.fullCountAt < READY_MARKER_TALLY_MAX_AGE_MS
  ) {
    if (identity.newestUpdate === held.stamp && identity.symbols === held.ready.size) {
      return held.ready;
    }
    if (held.stamp !== null && identity.symbols >= held.ready.size) {
      const merged = new Map(held.ready);
      for (const [symbol, ready] of await readPresentMarkers(
        db,
        venue,
        interval,
        wantedColumns,
        held.stamp,
      )) {
        merged.set(symbol, ready);
      }
      // A delete hidden by an insert leaves more symbols here than the interval holds.
      if (merged.size === identity.symbols) {
        tallies.set(key, {
          wanted,
          stamp: identity.newestUpdate,
          fullCountAt: held.fullCountAt,
          ready: merged,
        });
        return merged;
      }
    }
  }
  const ready = new Map(await readPresentMarkers(db, venue, interval, wantedColumns, null));
  if (identity !== undefined) {
    tallies.set(key, { wanted, stamp: identity.newestUpdate, fullCountAt: Date.now(), ready });
  }
  return ready;
};

const countFromTally = (
  ready: ReadonlyMap<string, readonly string[]>,
  wantedColumns: readonly string[],
): Map<string, ReadyMarkerCount> => {
  const carriers = new Map<string, number>(wantedColumns.map((column) => [column, 0]));
  for (const present of ready.values()) {
    for (const column of present) {
      const carried = carriers.get(column);
      if (carried !== undefined) carriers.set(column, carried + 1);
    }
  }
  return new Map(
    wantedColumns.map((column) => [
      column,
      { symbols: ready.size, missing: ready.size - (carriers.get(column) ?? 0) },
    ]),
  );
};

const shadowDue = (key: string): boolean => {
  const every = config.readyMarkerTallyShadowEvery;
  if (every <= 0) return false;
  const calls = ((shadowCalls.get(key) ?? 0) + 1) % every;
  shadowCalls.set(key, calls);
  return calls === 0;
};

/**
 * How many of an interval's snapshot rows carry, and miss, each wanted ready marker: the
 * `/coverage` number that shows a sweep gone dark.
 *
 * Between two probes only the rows the worker rewrote changed, so with `identity` (the interval's
 * row count and newest `updated_at`, read before this) the answer comes from a tally held in this
 * process: no statement when the identity has not moved, otherwise the rows written since the
 * tally's stamp. A delete, a changed set of markers or a tally older than
 * `READY_MARKER_TALLY_MAX_AGE_MS` reads the interval in full. Without `identity` every call reads
 * in full and nothing is kept. Every write to `values` goes through `upsertSnapshotRows`, which
 * moves `updated_at`, and those upserts are serialized, so `updated_at` order is commit order.
 */
export const countReadyMarkers = async (
  db: DbQueryExecutor,
  registry: ReadyMarkerRegistry,
  venue: Venue,
  interval: string,
  readyColumns: readonly string[],
  identity?: SnapshotIntervalIdentity,
): Promise<Map<string, ReadyMarkerCount>> => {
  if (!config.readyMarkerTallyEnabled) {
    return countReadyMarkersBySql(db, registry, venue, interval, readyColumns);
  }
  const wantedColumns = uniqueSorted(readyColumns);
  if (wantedColumns.length === 0) return new Map();
  const key = `${registry}|${venue}|${interval}`;
  const counted = countFromTally(
    await readTally(db, key, venue, interval, wantedColumns, identity),
    wantedColumns,
  );
  if (!shadowDue(key)) return counted;

  const bySql = await countReadyMarkersBySql(db, registry, venue, interval, wantedColumns);
  const agrees = wantedColumns.every((column) => {
    const tallied = counted.get(column);
    const statement = bySql.get(column) ?? { symbols: 0, missing: 0 };
    return tallied?.symbols === statement.symbols && tallied.missing === statement.missing;
  });
  if (agrees) return counted;
  console.warn(
    `[scanner] ready-marker tally mismatch ${JSON.stringify({
      registry,
      venue,
      interval,
      tally: Object.fromEntries(counted),
      sql: Object.fromEntries(bySql),
    })}`,
  );
  tallies.delete(key);
  return bySql;
};
