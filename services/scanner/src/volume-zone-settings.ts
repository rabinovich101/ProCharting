import {
  normalizeVolumeZoneOptions,
  parseScannerVolumeZoneOptions,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/index.ts';

import type { DbQueryExecutor } from './db.ts';
import type { Venue } from './intervals.ts';

/**
 * The S/R Vol zone geometries the snapshot precomputes.
 *
 * The shipped geometry is not in here. It is computed for every daily row unconditionally and its
 * values live under the bare `SRVZS`/`SRVZR` keys, which is what keeps every row, saved scan and
 * saved sort written before adjustable zones answering exactly as it did. A registry row is a
 * geometry somebody dialled, and it costs one more pass of the zone engine per series.
 *
 * Unlike the trend-line registry there is no interval: a zone is merged from the daily, weekly and
 * monthly aggregations of one daily history, so it has no timeframe of its own, and its values are
 * written on the daily row only.
 */
export interface VolumeZoneSettingSet {
  /** `scannerVolumeZoneOptionsSuffix()`: `@pivot:maxZones:minStrength:bars:fib:merge`, never ''. */
  signature: string;
  options: VolumeZoneOptions;
}

export interface VolumeZoneSettingsOptions {
  /** Geometries one venue may maintain at once, least recently used evicted first. */
  maxSets: number;
  /** A geometry nothing has scanned with for this long stops costing the worker anything. */
  idleTtlMs: number;
}

/**
 * Registry reads sit on the worker's drain loop, which claims a batch every few milliseconds when
 * the queue is busy. A short cache turns thousands of identical reads a minute into one without
 * making a registration wait meaningfully longer to take effect.
 */
const CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; sets: VolumeZoneSettingSet[] }>();

export const clearVolumeZoneSettingsCache = (): void => {
  cache.clear();
};

/**
 * Rejects a row whose stored settings no longer parse, rather than computing something else.
 *
 * The signature has to be re-derived and compared rather than trusted, because it is what the
 * stored column keys are built from: a row whose `options` drifted from its own signature would
 * otherwise have the worker write one geometry under another one's keys.
 */
const parseRow = (raw: Record<string, unknown>): VolumeZoneSettingSet | null => {
  const options = parseScannerVolumeZoneOptions(raw.options);
  if (options === null) return null;
  const signature = scannerVolumeZoneOptionsSuffix(options);
  // An empty signature would name the shipped geometry's bare keys, which this registry must never
  // claim: the worker writes those unconditionally and they carry no ready marker.
  if (signature === '') return null;
  return signature === String(raw.signature ?? '') ? { signature, options } : null;
};

export const loadVolumeZoneSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  { bypassCache = false }: { bypassCache?: boolean } = {},
): Promise<VolumeZoneSettingSet[]> => {
  const cached = cache.get(venue);
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.sets;

  const result = await db.query(
    `select signature, options
       from public.scanner_volume_zone_settings
      where venue = $1
      order by last_used_at desc`,
    [venue],
  );
  const rows = result.rows as Array<Record<string, unknown>>;
  const sets = rows.map(parseRow).filter((set): set is VolumeZoneSettingSet => set !== null);
  if (sets.length < rows.length) {
    // Silence here would read downstream as "the snapshot has not caught up yet" forever, which is
    // the one thing the ready marker exists to rule out. Say it instead.
    console.warn(
      `[scanner] ${rows.length - sets.length} S/R Vol zone settings row(s) for ${venue} do not ` +
        'match their stored signature and were skipped; the next scan naming them repairs them.',
    );
  }
  cache.set(venue, { at: Date.now(), sets });
  return sets;
};

/**
 * Re-queues every daily series, so a newly registered geometry is computed for all of them.
 *
 * Driven from `scanner_metrics` rather than the candle lake: it already holds exactly one row per
 * series the scanner can answer for. A row already waiting keeps its place in the queue rather
 * than being pushed to the back -- it is going to be recomputed regardless, and reordering it
 * would starve the oldest work every time somebody edits a filter.
 *
 * A row a worker is *holding* is the one exception, and the reason the conflict action is not a
 * plain `do nothing`. Its queue entry survives the claim, so `do nothing` would record this
 * sweep's request nowhere, and `completeRefresh` would then delete the row together with it --
 * leaving exactly the series a worker happened to be mid-way through permanently without the new
 * geometry's values.
 */
export const enqueueVolumeZoneSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
): Promise<number> => {
  const result = await db.query(
    `insert into public.scanner_refresh_queue as queue (venue, symbol, interval)
     select venue, symbol, interval
       from public.scanner_metrics
      where venue = $1 and interval = '1d'
     on conflict (venue, symbol, interval) do update set enqueued_at = clock_timestamp()
      where queue.locked_until > now()`,
    [venue],
  );
  return result.rowCount ?? 0;
};

export interface VolumeZoneRegistration {
  /** Signatures the registry still holds afterwards -- the ones the snapshot will carry. */
  active: string[];
}

/**
 * Records that a scan asked for these geometries, and reports which survived the cap.
 *
 * `active` matters because one query can name more distinct geometries than the cap allows, and a
 * zone filter has nowhere else to go: there is no per-scan fallback that could answer it from a
 * shallower history without disagreeing with the chart. A geometry the registry could not keep is
 * reported to the caller so the scan can say the condition was not applied, rather than applying
 * it against keys nothing writes and returning an empty table.
 */
export const registerVolumeZoneSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  sets: readonly VolumeZoneOptions[],
  options: VolumeZoneSettingsOptions,
): Promise<VolumeZoneRegistration> => {
  if (sets.length === 0) return { active: [] };
  for (const set of sets) {
    const normalized = normalizeVolumeZoneOptions(set);
    const signature = scannerVolumeZoneOptionsSuffix(normalized);
    if (signature === '') continue;
    // `options` is rewritten on conflict so a row that drifted from its signature -- the shipped
    // defaults changing is enough to do it -- becomes readable again instead of staying skipped
    // until the idle prune removes it a week later. A drift that actually moved the settings also
    // invalidates whatever was computed under this signature's keys, so `swept_at` is cleared.
    await db.query(
      `insert into public.scanner_volume_zone_settings as stored (venue, signature, options)
       values ($1, $2, $3::jsonb)
       on conflict (venue, signature) do update set
         last_used_at = clock_timestamp(),
         options = excluded.options,
         swept_at = case
           when stored.options is distinct from excluded.options then null
           else stored.swept_at
         end`,
      [venue, signature, JSON.stringify(normalized)],
    );
  }

  // Both bounds in one statement so a geometry cannot survive the cap by being pruned in between.
  // The ones just touched carry the newest timestamps, so neither clause can evict what this scan
  // is about to read.
  await db.query(
    `delete from public.scanner_volume_zone_settings as stored
      where stored.venue = $1
        and (
          stored.last_used_at < clock_timestamp() - make_interval(secs => $2::double precision)
          or stored.signature not in (
            select signature
              from public.scanner_volume_zone_settings
             where venue = $1
             order by last_used_at desc
             limit $3
          )
        )`,
    [venue, options.idleTtlMs / 1_000, Math.max(1, options.maxSets)],
  );
  cache.delete(venue);
  return { active: (await loadVolumeZoneSettingSets(db, venue)).map((entry) => entry.signature) };
};

/**
 * Claims the right to sweep one geometry, so exactly one caller does it.
 *
 * Called when a scan has just seen rows that are missing this geometry's values: either it has
 * never been computed, or a sweep for it was lost. Stamping `swept_at` in the same statement that
 * decides is what keeps concurrent scans -- and the many pages of one scan -- from each enqueueing
 * a full sweep for the same geometry.
 *
 * `retryMs` is how long a claim suppresses the next one, so it has to exceed a real sweep: the
 * queue drains the whole universe symbol by symbol, and a scan run while that is in progress must
 * see pending rows without concluding the sweep was lost.
 */
export const claimVolumeZoneSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  signatures: readonly string[],
  retryMs: number,
): Promise<string[]> => {
  if (signatures.length === 0) return [];
  const result = await db.query(
    `update public.scanner_volume_zone_settings
        set swept_at = clock_timestamp()
      where venue = $1
        and signature = any($2::text[])
        and (
          swept_at is null
          or swept_at < clock_timestamp() - make_interval(secs => $3::double precision)
        )
      returning signature`,
    [venue, [...signatures], Math.max(0, retryMs) / 1_000],
  );
  return (result.rows as Array<{ signature: string }>).map((row) => String(row.signature));
};

export interface VolumeZoneSweepCoverage {
  signature: string;
  /** Null when no sweep has ever been claimed for this geometry. */
  sweptAt: string | null;
  /** False when the stored `options` no longer derive the signature, so it names no keys. */
  readable: boolean;
  /** Daily snapshot rows the venue holds. */
  symbols: number;
  /** How many of those do not carry the geometry's ready marker, so a scan cannot see them. */
  missing: number;
}

/**
 * What each registered geometry has actually reached in the snapshot.
 *
 * The failure this exists to make visible has no error in it. A registry row says the snapshot
 * carries a geometry; the scan therefore stops reporting itself pending; and if the values are not
 * there, the filter is valid, well-formed, and matches nobody. `missing` is the evidence as a
 * number: zero is the only healthy value for a geometry whose `sweptAt` is older than one sweep.
 *
 * The marker is built by `scannerVolumeZoneReadyColumn`, the same function the writer builds it
 * with, rather than by concatenating `SRVZOK` here -- a checker that re-derives the rule it is
 * checking can agree with a broken writer.
 */
export const selectVolumeZoneSweepCoverage = async (
  db: DbQueryExecutor,
  venue: Venue,
): Promise<VolumeZoneSweepCoverage[]> => {
  const registry = await db.query(
    `select signature, options, swept_at::text as swept_at
       from public.scanner_volume_zone_settings
      where venue = $1
      order by signature`,
    [venue],
  );
  const rows = registry.rows as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];

  const sets = rows.map((raw) => {
    const set = parseRow(raw);
    return {
      signature: String(raw.signature ?? ''),
      sweptAt: raw.swept_at === null || raw.swept_at === undefined ? null : String(raw.swept_at),
      readable: set !== null,
      readyColumn: set === null ? null : scannerVolumeZoneReadyColumn(set.options),
    };
  });
  const readable = sets.filter(
    (set): set is typeof set & { readyColumn: string } => set.readyColumn !== null,
  );
  const counts = new Map<string, { symbols: number; missing: number }>();
  if (readable.length > 0) {
    const result = await db.query(
      `select wanted.ready_column,
              count(*)::int as symbols,
              count(*) filter (where not (metrics.values ? wanted.ready_column))::int as missing
         from unnest($2::text[]) as wanted(ready_column)
         join public.scanner_metrics as metrics
           on metrics.venue = $1 and metrics.interval = '1d'
        group by wanted.ready_column`,
      [venue, readable.map((set) => set.readyColumn)],
    );
    for (const raw of result.rows as Array<Record<string, unknown>>) {
      counts.set(String(raw.ready_column), {
        symbols: Number(raw.symbols ?? 0),
        missing: Number(raw.missing ?? 0),
      });
    }
  }

  return sets.map(({ readyColumn, ...set }) => {
    const counted = readyColumn === null ? undefined : counts.get(readyColumn);
    return { ...set, symbols: counted?.symbols ?? 0, missing: counted?.missing ?? 0 };
  });
};
