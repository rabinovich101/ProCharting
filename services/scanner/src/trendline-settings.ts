import {
  normalizeAutomaticTrendLineOptions,
  parseScannerTrendlineOptions,
  scannerTrendlineOptionsSuffix,
  type AutomaticTrendLineOptions,
} from '../../../packages/scanner-core/src/index.ts';

import type { DbQueryExecutor } from './db.ts';
import type { Interval, Venue } from './intervals.ts';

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
  interval: Interval,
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

const cacheKey = (venue: Venue, interval: Interval): string => `${venue}|${interval}`;

export const clearTrendlineSettingsCache = (): void => {
  cache.clear();
};

/** Rejects a row whose stored settings no longer parse, rather than computing something else. */
const parseRow = (raw: Record<string, unknown>): TrendlineSettingSet | null => {
  const options = parseScannerTrendlineOptions(raw.options);
  if (options === null) return null;
  const signature = scannerTrendlineOptionsSuffix(options);
  return signature === String(raw.signature ?? '') ? { signature, options } : null;
};

export const loadTrendlineSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
): Promise<TrendlineSettingSet[]> => {
  const key = cacheKey(venue, interval);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.sets;

  const result = await db.query(
    `select signature, options
       from public.scanner_trendline_settings
      where venue = $1 and interval = $2
      order by last_used_at desc`,
    [venue, interval],
  );
  const sets = (result.rows as Array<Record<string, unknown>>)
    .map(parseRow)
    .filter((set): set is TrendlineSettingSet => set !== null);
  cache.set(key, { at: Date.now(), sets });
  return sets;
};

/**
 * Re-queues every series of one interval, so a newly registered set is computed for all of them.
 *
 * Driven from `scanner_metrics` rather than the candle lake: it already holds exactly one row per
 * series the scanner can answer for, and a series the lake has but the snapshot does not is
 * `enqueueStaleSeries`'s job. `do nothing` leaves work already waiting in its existing position
 * instead of pushing it to the back of the queue.
 */
export const enqueueTrendlineSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
): Promise<number> => {
  const result = await db.query(
    `insert into public.scanner_refresh_queue (venue, symbol, interval)
     select venue, symbol, interval
       from public.scanner_metrics
      where venue = $1 and interval = $2
     on conflict (venue, symbol, interval) do nothing`,
    [venue, interval],
  );
  return result.rowCount ?? 0;
};

export interface TrendlineRegistration {
  /** Signatures nothing had computed before this call, so their caller has to sweep. */
  registered: string[];
  /** Signatures the registry still holds afterwards -- the ones the snapshot will carry. */
  active: string[];
}

/**
 * Records that a scan asked for these settings, and reports which are new and which survived.
 *
 * A new set has no values anywhere, so its caller sweeps the interval. An already-registered set
 * is only touched, which is what keeps it ahead of the eviction line while anyone is using it.
 *
 * `active` matters because one query can name more distinct geometries than the cap allows. A set
 * evicted by its own registration would otherwise be swept for and then reported as forever
 * pending, when the honest answer is that it belongs on the per-scan path.
 */
export const registerTrendlineSettingSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
  sets: readonly AutomaticTrendLineOptions[],
  options: TrendlineSettingsOptions,
): Promise<TrendlineRegistration> => {
  if (sets.length === 0) return { registered: [], active: [] };
  const registered: string[] = [];
  for (const set of sets) {
    const normalized = normalizeAutomaticTrendLineOptions(set);
    const signature = scannerTrendlineOptionsSuffix(normalized);
    const result = await db.query(
      `insert into public.scanner_trendline_settings (venue, interval, signature, options)
       values ($1, $2, $3, $4::jsonb)
       on conflict (venue, interval, signature) do update set last_used_at = clock_timestamp()
       returning (xmax = 0) as inserted`,
      [venue, interval, signature, JSON.stringify(normalized)],
    );
    if ((result.rows[0] as { inserted?: boolean } | undefined)?.inserted) registered.push(signature);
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
  const active = (await loadTrendlineSettingSets(db, venue, interval)).map(
    (entry) => entry.signature,
  );
  return { registered: registered.filter((signature) => active.includes(signature)), active };
};
