import {
  normalizeAutomaticTrendLineOptions,
  parseScannerTrendlineOptions,
  scannerTrendlineOptionsSuffix,
  scannerTrendlineReadyColumn,
  SCANNER_ALGO_VERSION,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  type AutomaticTrendLineOptions,
} from '../../../packages/scanner-core/src/index.ts';

import type { DbQueryExecutor } from './db.ts';
import { snapshotSourceInterval, type SnapshotInterval, type Venue } from './intervals.ts';

/**
 * The Auto Trend Line settings sets the snapshot precomputes.
 *
 * Trend lines are the one snapshot condition with settings, so the snapshot cannot hold every
 * value the filter can ask for the way it holds Supertrend's single one. It holds the sets scans
 * actually name instead: a scan registers what it asked for, the refresh worker computes those
 * sets for every series it touches, and a set nothing has used is dropped. What that buys is the
 * whole point of precomputing at all -- a trend-line filter sees all 12,956 stocks rather than the
 * few hundred a request-path budget can rebuild, and traded-value order stops deciding which
 * stocks a scan is allowed to find.
 */
export interface TrendlineSettingSet {
  /** `scannerTrendlineOptionsSuffix()`: empty for the shipped defaults, `@a:b:c:...` otherwise. */
  signature: string;
  options: AutomaticTrendLineOptions;
}

/**
 * How one settings set is named across the scan boundary. The interval is part of it because the
 * snapshot maintains a set per interval: the same geometry on 1D and on 1W is two rows of work.
 */
export const trendlineSetKey = (
  interval: SnapshotInterval,
  options?: Partial<AutomaticTrendLineOptions>,
): string => `${interval}${scannerTrendlineOptionsSuffix(options)}`;

export interface TrendlineSettingsOptions {
  /** Sets one venue/interval may maintain at once, least recently used evicted first. */
  maxSets: number;
  /** A set nothing has scanned with for this long stops costing the worker anything. */
  idleTtlMs: number;
}

/**
 * Registry reads sit on the worker's drain loop, which claims a batch every few milliseconds when
 * the queue is busy. The set of active settings changes when a person edits a filter, so a short
 * cache turns thousands of identical reads a minute into one without making a registration wait
 * meaningfully longer to take effect.
 */
const CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; sets: TrendlineSettingSet[] }>();

const cacheKey = (venue: Venue, interval: SnapshotInterval): string => `${venue}|${interval}`;

export const clearTrendlineSettingsCache = (): void => {
  cache.clear();
};

/**
 * Rejects a row whose stored settings no longer parse, rather than computing something else.
 *
 * The signature has to be re-derived and compared rather than trusted, because it is what the
 * stored column keys are built from: a row whose `options` drifted from its own signature would
 * otherwise have the worker write one geometry under another one's keys. Registration repairs such
 * a row on its next use, and until then the condition falls back to the per-scan path.
 */
const parseRow = (raw: Record<string, unknown>): TrendlineSettingSet | null => {
  const options = parseScannerTrendlineOptions(raw.options);
  if (options === null) return null;
  const signature = scannerTrendlineOptionsSuffix(options);
  return signature === String(raw.signature ?? '') ? { signature, options } : null;
};

export const loadTrendlineSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: SnapshotInterval,
  { bypassCache = false }: { bypassCache?: boolean } = {},
): Promise<TrendlineSettingSet[]> => {
  const key = cacheKey(venue, interval);
  const cached = cache.get(key);
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.sets;

  const result = await db.query(
    `select signature, options
       from public.scanner_trendline_settings
      where venue = $1 and interval = $2
      order by last_used_at desc`,
    [venue, interval],
  );
  const rows = result.rows as Array<Record<string, unknown>>;
  const sets = rows.map(parseRow).filter((set): set is TrendlineSettingSet => set !== null);
  if (sets.length < rows.length) {
    // Silence here would read downstream as "the snapshot has not caught up yet" forever, which is
    // the one thing the ready marker exists to rule out. Say it instead.
    console.warn(
      `[scanner] ${rows.length - sets.length} trend-line settings row(s) for ${venue}/${interval} ` +
        'do not match their stored signature and were skipped; the next scan naming them repairs them.',
    );
  }
  cache.set(key, { at: Date.now(), sets });
  return sets;
};

/**
 * Queues series still missing a claimed settings set or holding an outdated snapshot.
 *
 * Driven from `scanner_metrics` rather than the candle lake: it already holds exactly one row per
 * series the scanner can answer for, and a series the lake has but the snapshot does not is
 * `enqueueStaleSeries`'s job. A row already waiting keeps its place in the queue rather than being
 * pushed to the back -- it is going to be recomputed regardless, and reordering it would starve
 * the oldest work every time somebody edits a filter.
 *
 * A row a worker is *holding* is the one exception, and the reason the conflict action is not a
 * plain `do nothing`. Its queue entry survives the claim, so `do nothing` would record this sweep's
 * request nowhere, and `completeRefresh` would then delete the row together with it -- leaving
 * exactly the series a worker happened to be mid-way through permanently without the new set's
 * values. Moving `enqueued_at` is what `completeRefresh` matches on, so the request outlives the
 * claim and the series is recomputed once the lease ends.
 */
export const enqueueTrendlineSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: SnapshotInterval,
  signatures: readonly string[],
): Promise<number> => {
  if (signatures.length === 0) return 0;
  const readyColumn = scannerTrendlineReadyColumn(SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
  // A derived `2h` row is rewritten by its `1h` source's job, so the queue gets the source series
  // and the staleness test reads the source's revision. The markers are still the `2h` row's.
  const result = await db.query(
    `insert into public.scanner_refresh_queue as queue (venue, symbol, interval)
     select metrics.venue, metrics.symbol, $5::text from public.scanner_metrics metrics
     left join public.market_series_revisions source
       on source.venue = metrics.venue and source.symbol = metrics.symbol
       and source.interval = $5::text
     where metrics.venue = $1 and metrics.interval = $2
       and (metrics.algo_version <> $4
         or metrics.source_revision < coalesce(source.revision, 0)
         or exists (
           select 1 from unnest($3::text[]) requested(marker)
           where metrics.values ->> requested.marker is distinct from '1'
         ))
     on conflict (venue, symbol, interval) do update set enqueued_at = clock_timestamp()
      where queue.locked_until > now()`,
    [
      venue,
      interval,
      signatures.map((signature) => `${readyColumn}${signature}`),
      SCANNER_ALGO_VERSION,
      snapshotSourceInterval(interval),
    ],
  );
  return result.rowCount ?? 0;
};

export interface TrendlineRegistration {
  /** Signatures the registry still holds afterwards -- the ones the snapshot will carry. */
  active: string[];
}

/**
 * Records that a scan asked for these settings, and reports which survived the cap.
 *
 * Registration no longer decides whether to sweep. It used to, by comparing the registry before
 * and after the insert, and that comparison is only ever right once: it answers "is this row new",
 * when the question that matters is "does the snapshot actually hold this set's values". Those
 * differ whenever a sweep was enqueued but did not finish the interval -- a restart between the
 * two statements, a worker lease swallowing the enqueue, the drain loop's settings cache writing a
 * batch without the new keys. The row existed, so no later scan ever swept again, and the set
 * stayed dark for good. `claimTrendlineSweep` asks the real question instead, from the state of the
 * snapshot the scan just read.
 *
 * `active` matters because one query can name more distinct geometries than the cap allows. A set
 * evicted by its own registration would otherwise be swept for and then reported as forever
 * pending, when the honest answer is that it belongs on the per-scan path.
 */
export const registerTrendlineSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: SnapshotInterval,
  sets: readonly AutomaticTrendLineOptions[],
  options: TrendlineSettingsOptions,
): Promise<TrendlineRegistration> => {
  if (sets.length === 0) return { active: [] };
  for (const set of sets) {
    const normalized = normalizeAutomaticTrendLineOptions(set);
    const signature = scannerTrendlineOptionsSuffix(normalized);
    // `options` is rewritten on conflict so a row that drifted from its signature -- the shipped
    // defaults changing is enough to do it -- becomes readable again instead of staying skipped
    // until the idle prune removes it a week later. The signature is a total function of the
    // settings, so on a healthy row this writes back what is already there.
    //
    // A drift that actually moved the settings also invalidates whatever was computed under this
    // signature's keys: the worker wrote the drifted geometry there. Clearing `swept_at` is what
    // marks those values for recomputation rather than leaving the wrong ones in place.
    await db.query(
      `insert into public.scanner_trendline_settings as stored (venue, interval, signature, options)
       values ($1, $2, $3, $4::jsonb)
       on conflict (venue, interval, signature) do update set
         last_used_at = clock_timestamp(),
         options = excluded.options,
         swept_at = case
           when stored.options is distinct from excluded.options then null
           else stored.swept_at
         end`,
      [venue, interval, signature, JSON.stringify(normalized)],
    );
  }

  // Both bounds in one statement so a set cannot survive the cap by being pruned in between. The
  // sets just touched carry the newest timestamps, so neither clause can evict what this scan is
  // about to read.
  await db.query(
    `delete from public.scanner_trendline_settings as stored
      where stored.venue = $1
        and stored.interval = $2
        and (
          stored.last_used_at < clock_timestamp() - make_interval(secs => $3::double precision)
          or stored.signature not in (
            select signature
              from public.scanner_trendline_settings
             where venue = $1 and interval = $2
             order by last_used_at desc
             limit $4
          )
        )`,
    [venue, interval, options.idleTtlMs / 1_000, Math.max(1, options.maxSets)],
  );
  cache.delete(cacheKey(venue, interval));
  return {
    active: (await loadTrendlineSettingSets(db, venue, interval)).map((entry) => entry.signature),
  };
};

/**
 * Claims the right to sweep one settings set, so exactly one caller does it.
 *
 * Called when a scan has just seen rows that are missing this set's values: either it has never
 * been computed, or a sweep for it was lost. Stamping `swept_at` in the same statement that
 * decides is what keeps concurrent scans -- and the many pages of one scan -- from each enqueueing
 * a full-interval sweep for the same set.
 *
 * `retryMs` is how long a claim suppresses the next one, so it has to exceed a real sweep: the
 * queue drains the whole universe symbol by symbol, and a scan run while that is in progress must
 * see pending rows without concluding the sweep was lost. Too long only delays the repair; too
 * short costs a redundant insert over `scanner_metrics`, which conflicts away to nothing.
 */
export const claimTrendlineSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: SnapshotInterval,
  signatures: readonly string[],
  retryMs: number,
): Promise<string[]> => {
  if (signatures.length === 0) return [];
  const result = await db.query(
    `update public.scanner_trendline_settings
        set swept_at = clock_timestamp()
      where venue = $1
        and interval = $2
        and signature = any($3::text[])
        and (
          swept_at is null
          or swept_at < clock_timestamp() - make_interval(secs => $4::double precision)
        )
      returning signature`,
    [venue, interval, [...signatures], Math.max(0, retryMs) / 1_000],
  );
  return (result.rows as Array<{ signature: string }>).map((row) => String(row.signature));
};

export interface TrendlineSweepCoverage {
  interval: string;
  signature: string;
  /** Null when no sweep has ever been claimed for this set. */
  sweptAt: string | null;
  /** False when the stored `options` no longer derive the signature, so the set names no keys. */
  readable: boolean;
  /** Snapshot rows the set's venue/interval holds. */
  symbols: number;
  /** How many of those do not carry the set's ready marker, so a scan cannot see them. */
  missing: number;
}

/**
 * What each registered settings set has actually reached in the snapshot.
 *
 * The failure this exists to make visible has no error in it. A registry row says the snapshot
 * carries a set; `refine.ts` therefore stops rebuilding it per scan; and if the values are not
 * there, the filter is valid, well-formed, and matches nobody. That has now happened three times
 * for three different reasons -- an unbumped writer version, a condition moved into the snapshot,
 * a sweep lost to a worker lease -- and each time the only evidence was somebody noticing a screen
 * was empty. `missing` is that evidence as a number: zero is the only healthy value for a set
 * whose `sweptAt` is older than one sweep.
 *
 * The marker is built by `scannerTrendlineReadyColumn`, the same function the writer builds it
 * with, rather than by concatenating `ATLOK` here -- a checker that re-derives the rule it is
 * checking can agree with a broken writer.
 */
export const selectTrendlineSweepCoverage = async (
  db: DbQueryExecutor,
  venue: Venue,
): Promise<TrendlineSweepCoverage[]> => {
  const registry = await db.query(
    `select interval, signature, options, swept_at::text as swept_at
       from public.scanner_trendline_settings
      where venue = $1
      order by interval, signature`,
    [venue],
  );
  const rows = registry.rows as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];

  const sets = rows.map((raw) => {
    const set = parseRow(raw);
    return {
      interval: String(raw.interval),
      signature: String(raw.signature ?? ''),
      sweptAt: raw.swept_at === null || raw.swept_at === undefined ? null : String(raw.swept_at),
      readable: set !== null,
      // The snapshot writes these keys without a timeframe suffix -- the row's interval is the
      // timeframe -- which is why every set is read at the default one.
      readyColumn:
        set === null
          ? null
          : scannerTrendlineReadyColumn(SCANNER_DEFAULT_INDICATOR_TIMEFRAME, set.options),
    };
  });
  const readable = sets.filter(
    (set): set is typeof set & { readyColumn: string } => set.readyColumn !== null,
  );
  const counts = new Map<string, { symbols: number; missing: number }>();
  if (readable.length > 0) {
    const result = await db.query(
      `select wanted.interval,
              wanted.ready_column,
              count(*)::int as symbols,
              count(*) filter (where not (metrics.values ? wanted.ready_column))::int as missing
         from unnest($2::text[], $3::text[]) as wanted(interval, ready_column)
         join public.scanner_metrics as metrics
           on metrics.venue = $1 and metrics.interval = wanted.interval
        group by wanted.interval, wanted.ready_column`,
      [venue, readable.map((set) => set.interval), readable.map((set) => set.readyColumn)],
    );
    for (const raw of result.rows as Array<Record<string, unknown>>) {
      counts.set(`${String(raw.interval)}|${String(raw.ready_column)}`, {
        symbols: Number(raw.symbols ?? 0),
        missing: Number(raw.missing ?? 0),
      });
    }
  }

  return sets.map(({ readyColumn, ...set }) => {
    const counted = readyColumn === null ? undefined : counts.get(`${set.interval}|${readyColumn}`);
    return { ...set, symbols: counted?.symbols ?? 0, missing: counted?.missing ?? 0 };
  });
};
