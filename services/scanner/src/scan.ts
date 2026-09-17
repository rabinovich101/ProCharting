import {
  SCANNER_ALGO_VERSION,
  applyScannerQuery,
  collectScannerIndicatorColumns,
  collectScannerMacdDivergenceRequests,
  collectScannerMultiTimeframeLevelRequests,
  filterScannerRows,
  scannerMultiTimeframeLevelColumn,
  stripScannerLocalFilters,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  collectScannerTrendlineRequests,
  collectScannerVolumeLevelRequests,
  collectScannerVolumeZoneRequests,
  isScannerExtremeField,
  isScannerVolumeLevelField,
  isScannerPrecomputedExtremePeriod,
  scannerExtremePeriodOf,
  requiredTrendlineBars,
  scannerMacdDivergenceColumn,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  scannerSupertrendTimeframes,
  scannerTrendlineColumns,
  scannerTrendlineOptionsSuffix,
  scannerTrendlineReadyColumn,
  scannerVolumeLevelColumns,
  scannerVolumeZoneColumns,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  normalizeAutomaticTrendLineOptions,
  type AutomaticTrendLineOptions,
  type ScannerQuery,
  type ScannerRow,
  type ScannerTrendlineRequest,
  type ScannerVolumeZoneRequest,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/index.ts';

import { selectFundamentalsFreshness, type Db, type DbQueryExecutor } from './db.ts';
import { SCANNER_TIMEFRAME_TO_INTERVAL, type Interval, type Venue } from './intervals.ts';
import { refineScannerRows, type RefineCoverage } from './refine.ts';
import { clearScannerCustomExtremeCache, enrichScannerCustomExtremes } from './price-extremes.ts';
import { loadScannerBaseRows, loadScannerTechnicals } from './rows.ts';
import {
  claimTrendlineSweep,
  enqueueTrendlineSweep,
  registerTrendlineSettingSets,
  trendlineSetKey,
} from './trendline-settings.ts';
import {
  claimVolumeZoneSweep,
  enqueueVolumeZoneSweep,
  registerVolumeZoneSettingSets,
} from './volume-zone-settings.ts';

export class ScanValidationError extends Error {}
export class ScanUnavailableError extends Error {}
export { RefineLimitError } from './refine.ts';
export { ScannerPendingError } from './multi-timeframe-levels.ts';

export interface ScanOptions {
  venue: Venue;
  maintainedIntervals: readonly string[];
  fundamentalsStaleMs: number;
  maxLimit: number;
  /** Ceiling on an unpaginated (`limit: 0`) response. */
  maxRows: number;
  /** Export and MCP scans fail closed rather than returning a plausible-looking partial result. */
  strict?: boolean;
  refineConcurrency: number;
  refineMaxCandidates: number;
  refinePendingAfterMs?: number;
  /** Auto Trend Line settings sets one venue/interval may keep in the snapshot at once. */
  trendlineMaxSets: number;
  /** How long an unused settings set stays in the snapshot before it stops being refreshed. */
  trendlineSettingsTtlMs: number;
  /** How long a claimed trend-line sweep suppresses the next claim for the same settings set. */
  trendlineSweepRetryMs: number;
  /** The widest history a settings set may ask the snapshot for; past it the set stays per-scan. */
  trendlineSnapshotMaxBars: number;
  /** S/R Vol zone geometries one venue may keep in the snapshot at once. */
  volumeZoneMaxSets: number;
  /** How long an unused zone geometry stays in the snapshot before it stops being refreshed. */
  volumeZoneSettingsTtlMs: number;
  /** How long a claimed zone sweep suppresses the next claim for the same geometry. */
  volumeZoneSweepRetryMs: number;
}

export interface ScanCoverage {
  universe: number;
  matched: number;
  asOf: number | null;
  fundamentals: {
    symbols: number;
    ageMs: number | null;
    lastRunStatus: string | null;
  };
  /**
   * How much of the market the per-scan rebuilt conditions saw. `complete: false` means the result
   * set is knowingly partial, so a caller must not present it as the whole answer.
   */
  localSeries: RefineCoverage;
}

export interface ScanResult {
  rows: ScannerRow[];
  total: number;
  offset: number;
  limit: number;
  updatedAt: number;
  warnings: string[];
  coverage: ScanCoverage;
}

interface BaseRowsCacheEntry {
  watermark: string | null;
  rows: ScannerRow[];
  asOf: number | null;
  count: number;
  upgrading: number;
  missing: number;
  rowSetWatermark: string;
  /** The raw metrics stamp this set was read at -- the lower bound of the next delta read. */
  metricsWatermark: string | null;
  /** Which symbols are behind the current algo version, so a delta read can adjust the count. */
  upgradingSymbols: Set<string>;
  loadedAt: number;
}

/**
 * The base row set does not depend on the query, so it is cached whole and re-read only when the
 * snapshot has actually moved. This matters more than it looks: the scanner UI pages a hundred rows
 * at a time and re-runs the entire query for every page, so without this a single scroll through the
 * universe would re-read it more than a hundred times.
 */
const baseRowsCache = new Map<string, BaseRowsCacheEntry>();

/**
 * How long a scan may be answered from rows the snapshot has already moved past.
 *
 * This exists for the algo-version bump. A bump enqueues the whole universe, the snapshot worker
 * then writes `scanner_metrics` continuously, and `readWatermark` therefore reports a new identity
 * on essentially every request -- so the cache above hits nothing for the length of the rebuild and
 * every scan pays a full universe read of ~13k rows. Measured in production on 2026-09-14 that read
 * costs ~4s idle and exceeds the app's 20s client timeout under the rebuild's own write load, which
 * took `/api/scanner` down for half an hour on a release whose contents were correct.
 *
 * Answering from the rows already held is the same trade `scannerCompatibleAlgoVersions` makes for
 * correctness: a row that predates the newest version still answers, it simply lacks what that
 * version had not computed yet. Here it is a few seconds old instead, and the `updatedAt` the
 * response already carries reports exactly how old.
 */
const BASE_ROWS_MAX_STALE_MS = 60_000;

/** One reload at a time per venue; every other scan meanwhile reads the rows it is replacing. */
const inFlightBaseRows = new Map<string, Promise<BaseRowsCacheEntry>>();

interface SnapshotWatermark {
  watermark: string | null;
  /**
   * Everything in the identity except the metrics stamp: the fundamentals refresh and the queue
   * state. These decide *which* rows exist and whether the set is complete, so unlike the metrics
   * stamp they can never be answered from rows read before they moved.
   */
  rowSetWatermark: string;
  metricsWatermark: string | null;
  /** `scanner_metrics` alone, which is what a patched row set must be provably equal to. */
  metricsCount: number;
  count: number;
}

/**
 * Identity of the cached row set and its completeness. It covers both sources of base values:
 * the snapshot supplies price and technicals, the fundamentals table supplies classification and
 * valuation, and a refresh of either one changes what a scan should return. Watching only the
 * snapshot would leave a freshly loaded fundamentals set invisible until a candle happened to move.
 * Queue changes also invalidate the cached count of missing snapshots before any metric is written.
 */
const readWatermark = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: string,
): Promise<SnapshotWatermark> => {
  const result = await db.query(
    `select
       (select count(*)::int from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_count,
       (select max(updated_at)::text from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_watermark,
       (select count(*)::int from public.scanner_fundamentals) as fundamentals_count,
       (select max(fetched_at)::text from public.scanner_fundamentals) as fundamentals_watermark,
       (select count(*)::int from public.scanner_refresh_queue
         where venue = $1 and interval = $2) as refresh_count,
       (select max(enqueued_at)::text from public.scanner_refresh_queue
         where venue = $1 and interval = $2) as refresh_watermark`,
    [venue, interval],
  );
  const row = (result.rows[0] ?? {}) as Record<string, unknown>;
  const stamp = (value: unknown): string => (value === null || value === undefined ? '-' : String(value));
  const rowSetWatermark = [row.fundamentals_watermark, row.refresh_watermark, row.refresh_count]
    .map(stamp)
    .join('|');
  return {
    watermark: [row.metrics_watermark, rowSetWatermark].map(stamp).join('|'),
    rowSetWatermark,
    metricsWatermark:
      row.metrics_watermark === null || row.metrics_watermark === undefined
        ? null
        : String(row.metrics_watermark),
    metricsCount: Number(row.metrics_count ?? 0),
    // Counts are part of the identity because a delete moves the row set without moving either
    // maximum timestamp.
    count: Number(row.metrics_count ?? 0) + Number(row.fundamentals_count ?? 0),
  };
};

/**
 * The entry is stamped with the watermark read *before* the rows, never after. A snapshot that
 * moves during the read therefore leaves the entry looking older than the rows in it, which costs
 * one extra reload later -- the error that is safe. Stamping it afterwards would let rows that
 * missed a write pass as current.
 */
/**
 * Reads only the rows written since the held stamp and patches them into the set already in hand.
 *
 * A rebuild rewrites the universe one batch at a time, and re-reading all ~13k rows for each of
 * those batches is what made the snapshot's own progress expensive enough to time the app out.
 * The delta rides `scanner_metrics_watermark_idx (venue, interval, updated_at desc)`, so a batch
 * costs an index range scan and the JSONB of the rows that actually moved.
 *
 * Returns `null` -- meaning "fall back to the full read" -- whenever the patched set cannot be
 * *proved* equal to the snapshot. That is the whole safety argument, so each case is explicit.
 */
const patchBaseRows = async (
  db: Db,
  venue: Venue,
  cached: BaseRowsCacheEntry,
  current: SnapshotWatermark,
): Promise<BaseRowsCacheEntry | null> => {
  // No boundary to read from.
  if (cached.metricsWatermark === null) return null;
  // A fundamentals refresh or a queue change rewrites what the joined row says without touching
  // `metrics.updated_at`, so those rows would never appear in a delta keyed on it.
  if (cached.rowSetWatermark !== current.rowSetWatermark) return null;
  // A merge only adds or replaces, so it can never shrink the set. A smaller snapshot is a delete
  // and no delta can reconcile it -- caught here so that case costs no query at all.
  if (current.metricsCount < cached.rows.length) return null;
  const delta = await loadScannerBaseRows(db, venue, SCANNER_ALGO_VERSION, cached.metricsWatermark);
  // Nothing newer after all; let the caller re-read rather than restamp on an empty read.
  if (delta.rows.length === 0) return null;

  const merged = new Map(cached.rows.map((row) => [row.symbol, row]));
  for (const row of delta.rows) merged.set(row.symbol, row);
  // A delete never appears in an `updated_at >` read, so the row count is the only thing that can
  // catch one. Disagreement means the held set describes a universe that no longer exists.
  if (merged.size !== current.metricsCount) return null;

  // `upgrading` counts the whole universe, and a delta saw only part of it -- so the set is carried
  // forward and each returned symbol is added or cleared by the version this read found it at.
  const upgradingSymbols = new Set(cached.upgradingSymbols);
  const behind = new Set(delta.upgradingSymbols);
  for (const row of delta.rows) {
    if (behind.has(row.symbol)) upgradingSymbols.add(row.symbol);
    else upgradingSymbols.delete(row.symbol);
  }

  return {
    watermark: current.watermark,
    rowSetWatermark: current.rowSetWatermark,
    metricsWatermark: current.metricsWatermark,
    count: current.count,
    rows: [...merged.values()],
    asOf:
      delta.asOf !== null && (cached.asOf === null || delta.asOf > cached.asOf)
        ? delta.asOf
        : cached.asOf,
    upgrading: upgradingSymbols.size,
    upgradingSymbols,
    // Row-independent in the query: the queue count is the same scalar on a delta and a full read.
    missing: delta.missing,
    loadedAt: Date.now(),
  };
};

const refreshBaseRows = (
  db: Db,
  venue: Venue,
  key: string,
  current: SnapshotWatermark,
  cached?: BaseRowsCacheEntry,
): Promise<BaseRowsCacheEntry> => {
  const existing = inFlightBaseRows.get(key);
  if (existing) return existing;
  const work = (async (): Promise<BaseRowsCacheEntry> => {
    const patched = cached ? await patchBaseRows(db, venue, cached, current) : null;
    if (patched) {
      baseRowsCache.set(key, patched);
      return patched;
    }
    const loaded = await loadScannerBaseRows(db, venue, SCANNER_ALGO_VERSION);
    const entry: BaseRowsCacheEntry = {
      watermark: current.watermark,
      count: current.count,
      rows: loaded.rows,
      asOf: loaded.asOf,
      upgrading: loaded.upgrading,
      upgradingSymbols: new Set(loaded.upgradingSymbols),
      missing: loaded.missing,
      rowSetWatermark: current.rowSetWatermark,
      metricsWatermark: current.metricsWatermark,
      loadedAt: Date.now(),
    };
    baseRowsCache.set(key, entry);
    return entry;
  })();
  inFlightBaseRows.set(key, work);
  // A settled promise must not stay in the slot, or the next stale read can never start a reload.
  // The `catch` also marks `work` handled for the callers that leave it running in the background.
  void work
    .catch(() => {})
    .finally(() => {
      if (inFlightBaseRows.get(key) === work) inFlightBaseRows.delete(key);
    });
  return work;
};

/**
 * `strict` is an export or a complete-series scan: it refuses a set it cannot certify, so it must
 * read the snapshot as it is now. An interactive scan reports the same shortfall as a warning and
 * is the one the rebuild brownout actually hurts, so only it may answer from held rows.
 */
const loadBaseRowsCached = async (
  db: Db,
  venue: Venue,
  strict: boolean,
): Promise<BaseRowsCacheEntry> => {
  const key = `${venue}|${SCANNER_ALGO_VERSION}`;
  const interval = SCANNER_TIMEFRAME_TO_INTERVAL['1D'] ?? '1d';
  const current = await readWatermark(db, venue, interval);
  const cached = baseRowsCache.get(key);
  if (cached && cached.watermark === current.watermark && cached.count === current.count) {
    return cached;
  }
  // Nothing to fall back on -- the first scan after a start has to wait for the read.
  if (!cached) return refreshBaseRows(db, venue, key, current);
  // Only the metrics stamp may be answered from rows read before it moved. A fundamentals refresh,
  // a deletion or a queue change decides which rows exist and whether the set is complete, and
  // reporting those from an older read is the defect the cache identity was widened to prevent.
  const onlyMetricsMoved =
    cached.rowSetWatermark === current.rowSetWatermark && cached.count === current.count;
  if (!strict && onlyMetricsMoved && Date.now() - cached.loadedAt < BASE_ROWS_MAX_STALE_MS) {
    void refreshBaseRows(db, venue, key, current, cached);
    return cached;
  }
  return refreshBaseRows(db, venue, key, current, cached);
};

/** Only for tests and for a deliberate operator reset; a scan never needs to clear its own cache. */
export const clearScannerRowCache = (): void => {
  baseRowsCache.clear();
  inFlightBaseRows.clear();
  clearScannerCustomExtremeCache();
};

const mergeTechnicals = (
  rows: readonly ScannerRow[],
  bySymbol: Record<string, Record<string, number>>,
): ScannerRow[] => {
  if (Object.keys(bySymbol).length === 0) return [...rows];
  return rows.map((row) => {
    const values = bySymbol[row.symbol];
    if (!values) return row;
    return { ...row, technicals: { ...row.technicals, ...values } };
  });
};

/**
 * The Supertrend columns one query needs. An `allTimeframes` filter asks for the direction on every
 * supported timeframe at once, so it expands to one column pair per timeframe rather than one.
 */
const collectPrecomputedSupertrendColumns = (
  fieldFilters: ScannerQuery['fieldFilters'],
): string[] => {
  const columns = new Set<string>();
  for (const filter of fieldFilters ?? []) {
    if (filter.field !== 'supertrend') continue;
    for (const timeframe of scannerSupertrendTimeframes(filter)) {
      columns.add(scannerSupertrendDirectionColumn(timeframe));
      columns.add(scannerSupertrendAgeColumn(timeframe));
    }
  }
  return [...columns];
};

/**
 * The volume-scored S/R columns one query needs: the merged zones, plus the per-tier keys a row
 * written before the zone rework still answers from. They all live in the daily row.
 */
const collectPrecomputedVolumeLevelColumns = (
  fieldFilters: ScannerQuery['fieldFilters'],
  zoneRequests: readonly ScannerVolumeZoneRequest[],
): string[] => {
  const columns = new Set<string>();
  for (const request of collectScannerVolumeLevelRequests(fieldFilters)) {
    for (const column of scannerVolumeLevelColumns(request.timeframe)) columns.add(column);
  }
  // One key family per geometry the scan reads. The shipped geometry's family is the bare keys,
  // which is why a scan naming no geometry asks for exactly what it always asked for.
  for (const request of zoneRequests) {
    for (const column of scannerVolumeZoneColumns(request.options)) columns.add(column);
  }
  return [...columns];
};

/**
 * Registers the zone geometries this scan reads, and returns the ones the snapshot will carry.
 *
 * The shipped geometry is not registered: it is computed for every daily row unconditionally, so
 * it is always served. A dialled geometry has to be in the registry, and unlike a trend-line set
 * there is no per-scan fallback it can drop to -- rebuilding zones from the history a request path
 * can afford answers a different question than the chart does. So a geometry the registry could
 * not keep is dropped from the query and said out loud, rather than screened against keys nothing
 * writes.
 */
const registerScanVolumeZoneSettings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerVolumeZoneRequest[],
  options: Pick<ScanOptions, 'volumeZoneMaxSets' | 'volumeZoneSettingsTtlMs'>,
): Promise<{ served: ScannerVolumeZoneRequest[]; rejected: string[] }> => {
  const dialled = requests.filter(
    (request): request is { options: VolumeZoneOptions } => request.options !== undefined,
  );
  if (dialled.length === 0) return { served: [...requests], rejected: [] };
  const { active } = await registerVolumeZoneSettingSets(
    db,
    venue,
    dialled.map((request) => request.options),
    { maxSets: options.volumeZoneMaxSets, idleTtlMs: options.volumeZoneSettingsTtlMs },
  );
  const served = new Set(active);
  const rejected: string[] = [];
  return {
    served: requests.filter((request) => {
      const signature = scannerVolumeZoneOptionsSuffix(request.options ?? {});
      if (signature === '' || served.has(signature)) return true;
      rejected.push(signature);
      return false;
    }),
    rejected,
  };
};

/**
 * Asks for a full sweep of the zone geometries this scan found values missing for.
 *
 * A geometry nothing has computed yet has to reach every daily series, not only the ones whose
 * candles happen to move next -- on a closed market that difference is the whole universe. The
 * trigger is the snapshot's own state rather than the registry row being new, which is what makes
 * it self-healing: a sweep lost to a restart, to a worker lease, or to the drain loop's settings
 * cache leaves rows without the ready marker, and the next scan that sees them asks again.
 */
const sweepPendingVolumeZoneSettings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerVolumeZoneRequest[],
  retryMs: number,
  pending: { missing: number; candidates: number },
): Promise<void> => {
  const signatures = requests
    .map((request) => scannerVolumeZoneOptionsSuffix(request.options ?? {}))
    .filter((signature) => signature !== '');
  const claimed = await claimVolumeZoneSweep(db, venue, [...new Set(signatures)], retryMs);
  if (claimed.length === 0) return;
  await enqueueVolumeZoneSweep(db, venue);
  // A geometry that appears here again and again is a sweep being lost rather than one filling up,
  // which is the regression this mechanism exists to survive.
  console.warn(
    `[scanner] claimed an S/R Vol zone sweep for ${venue} ${claimed.join(', ')}: ` +
      `${pending.missing} of ${pending.candidates} candidates are missing its values`,
  );
};

/**
 * The Auto Trend Line settings sets this scan can be answered from the snapshot.
 *
 * Two things disqualify a set. An interval the snapshot does not maintain has no row to carry the
 * values, and a lookback wider than the snapshot's bar cap would cost the refresh worker more per
 * symbol than a whole sweep can afford -- 50,000 bars is about 300ms each. Both fall back to the
 * per-scan path, which caps the candidates and says so.
 */
const snapshotTrendlineRequests = (
  fieldFilters: ScannerQuery['fieldFilters'],
  options: Pick<ScanOptions, 'maintainedIntervals' | 'trendlineSnapshotMaxBars'>,
): ScannerTrendlineRequest[] =>
  collectScannerTrendlineRequests(fieldFilters).filter((request) => {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    return (
      interval !== undefined &&
      options.maintainedIntervals.includes(interval) &&
      requiredTrendlineBars([request]) <= options.trendlineSnapshotMaxBars
    );
  });

/**
 * Registers the settings sets this scan reads, and returns the ones the snapshot will carry.
 *
 * The write is on the read path on purpose: a person discovers settings by trying them, and the
 * alternative is asking them to declare a set somewhere before a scan can use it. A set already
 * registered costs one touch, which is also what keeps it ahead of the eviction line. A set the
 * registry could not keep is simply absent from the answer, and its condition stays per-scan.
 */
const registerScanTrendlineSettings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerTrendlineRequest[],
  options: Pick<ScanOptions, 'trendlineMaxSets' | 'trendlineSettingsTtlMs'>,
): Promise<ScannerTrendlineRequest[]> => {
  const byInterval = new Map<Interval, AutomaticTrendLineOptions[]>();
  for (const request of requests) {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    if (interval === undefined) continue;
    const group = byInterval.get(interval) ?? [];
    group.push(normalizeAutomaticTrendLineOptions(request.options ?? {}));
    byInterval.set(interval, group);
  }
  const served = new Set<string>();
  for (const [interval, sets] of byInterval) {
    const { active } = await registerTrendlineSettingSets(db, venue, interval, sets, {
      maxSets: options.trendlineMaxSets,
      idleTtlMs: options.trendlineSettingsTtlMs,
    });
    for (const signature of active) served.add(`${interval}${signature}`);
  }
  return requests.filter((request) => {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    return interval !== undefined && served.has(trendlineSetKey(interval, request.options));
  });
};

/**
 * Asks for a full-interval sweep of the settings sets this scan found values missing for.
 *
 * A set nothing has computed yet has to reach every series, not only the ones whose candles happen
 * to move next -- on a closed market that difference is the whole universe. The trigger is the
 * snapshot's own state rather than the registry row being new, which is what makes it self-healing:
 * a sweep lost to a restart, to a worker lease, or to the drain loop's settings cache leaves rows
 * without the ready marker, and the next scan that sees them asks again. `claimTrendlineSweep`
 * bounds how often that can happen, and the enqueue itself coalesces on the queue's primary key,
 * so a sweep already draining absorbs a repeat at no cost.
 */
const sweepPendingTrendlineSettings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerTrendlineRequest[],
  retryMs: number,
  pending: { missing: number; candidates: number },
): Promise<void> => {
  const byInterval = new Map<Interval, Set<string>>();
  for (const request of requests) {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    if (interval === undefined) continue;
    const signatures = byInterval.get(interval) ?? new Set<string>();
    signatures.add(scannerTrendlineOptionsSuffix(request.options ?? {}));
    byInterval.set(interval, signatures);
  }
  for (const [interval, signatures] of byInterval) {
    const claimed = await claimTrendlineSweep(db, venue, interval, [...signatures], retryMs);
    if (claimed.length === 0) continue;
    await enqueueTrendlineSweep(db, venue, interval);
    // The repair is silent otherwise, and a silent repair teaches nobody anything: a set that
    // appears here again and again is a sweep being lost rather than a set filling up, which is
    // the regression this whole mechanism exists to survive. `/coverage` carries the authoritative
    // figure per set; this is the breadcrumb that says when to go and look.
    console.warn(
      `[scanner] claimed a trend-line sweep for ${venue}/${interval} ` +
        `${claimed.map((signature) => signature || '(defaults)').join(', ')}: ` +
        `${pending.missing} of ${pending.candidates} candidates are missing its values`,
    );
  }
};

/**
 * Runs one scan entirely against local data.
 *
 * Filtering, sorting and pagination are `applyScannerQuery` -- the same function the app has always
 * used. That is deliberate: this service supplies rows in the shape the app already understands
 * instead of re-implementing the filter semantics in SQL, so there is exactly one evaluator in the
 * system and no way for two of them to disagree about what a condition means.
 */
export const runScan = async (
  db: Db,
  query: ScannerQuery,
  options: ScanOptions,
): Promise<ScanResult> => {
  if (!Number.isInteger(query.offset) || query.offset < 0) {
    throw new ScanValidationError('offset must be a non-negative integer.');
  }
  // `limit: 0` asks for every matching row rather than a page. The Next app uses it because a query
  // may also select crypto groups the lake does not hold, and a global sort and page number can only
  // be decided once both sides are in hand.
  const unpaginated = query.limit === 0;
  if (!unpaginated && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > options.maxLimit)) {
    throw new ScanValidationError(`limit must be 0 (every match) or between 1 and ${options.maxLimit}.`);
  }

  const warnings: string[] = [];
  const base = await loadBaseRowsCached(db, options.venue, options.strict === true);
  if (base.rows.length === 0) {
    throw new ScanUnavailableError(
      'The scanner snapshot is empty. The market-data lake has no settled candles for this venue yet.',
    );
  }

  // Completeness belongs to this exact row set. A newer queue count must not mark cached rows
  // complete while the worker is replacing their missing or older-version snapshots.
  if (base.missing > 0) {
    const message = `The scanner is rebuilding: ${base.rows.length} symbols are available and ${base.missing} are awaiting snapshots. Results are incomplete until the refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  if (
    base.upgrading > 0 &&
    query.fieldFilters?.some((filter) =>
      isScannerExtremeField(filter.field) &&
      isScannerPrecomputedExtremePeriod(scannerExtremePeriodOf(filter)),
    )
  ) {
    const message = `Price high/low data is still being calculated for ${base.upgrading} symbols. Results are incomplete until the refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  // Supertrend, the MACD pivot divergence, the volume-scored S/R levels and the Auto Trend Lines
  // live in the snapshot, so they are fetched as ordinary technical columns rather than rebuilt per
  // scan. `collectScannerIndicatorColumns` does not know about them -- they are not indicator
  // fields -- so their columns are added here.
  const trendlineRequests = await registerScanTrendlineSettings(
    db,
    options.venue,
    snapshotTrendlineRequests(query.fieldFilters, options),
    options,
  );
  const zoneSettings = await registerScanVolumeZoneSettings(
    db,
    options.venue,
    collectScannerVolumeZoneRequests(query.fieldFilters),
    options,
  );
  if (zoneSettings.rejected.length > 0) {
    const message =
      `The scanner keeps ${options.volumeZoneMaxSets} S/R Vol settings at a time and is already ` +
      'holding that many, so this filter\'s settings were not applied. Reuse a geometry another ' +
      'screen is already running, or try again once one of them goes unused.';
    // Never answered from a narrower history instead: a zone rebuilt from what a request path can
    // read is a different level set, not a rougher one, so a quiet answer here would disagree with
    // the chart rather than approximate it.
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  const zoneQuery: ScannerQuery = {
    ...query,
    fieldFilters: (query.fieldFilters ?? []).filter((filter) => {
      if (!isScannerVolumeLevelField(filter.field)) return true;
      const signature = scannerVolumeZoneOptionsSuffix(filter.volumeZoneOptions ?? {});
      return !zoneSettings.rejected.includes(signature);
    }),
  };
  const columns = [
    ...collectScannerIndicatorColumns(query.fieldFilters),
    ...collectScannerMacdDivergenceRequests(query.fieldFilters).map((request) =>
      scannerMacdDivergenceColumn('macdDivergence', request.timeframe),
    ),
    ...collectPrecomputedSupertrendColumns(query.fieldFilters),
    ...collectPrecomputedVolumeLevelColumns(zoneQuery.fieldFilters, zoneSettings.served),
    ...trendlineRequests.flatMap((request) => scannerTrendlineColumns(request)),
  ];
  const technicals = await loadScannerTechnicals(
    db,
    options.venue,
    columns,
    SCANNER_ALGO_VERSION,
    options.maintainedIntervals,
  );
  if (technicals.unsupported.length > 0) {
    const message = `The scanner snapshot does not maintain ${technicals.unsupported.join(', ')}. Choose a timeframe the snapshot covers.`;
    // A condition whose values are missing silently matches nothing, which reads as "no results"
    // rather than "not available". Strict callers refuse; interactive ones are told.
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  const freshness = await selectFundamentalsFreshness(db);
  if (freshness.symbols === 0) {
    const message =
      'Fundamental and classification data has never been loaded, so those filters and columns are empty.';
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  } else if (freshness.ageMs !== null && freshness.ageMs > options.fundamentalsStaleMs) {
    const minutes = Math.round(freshness.ageMs / 60_000);
    // Old is disclosed, not refused -- including for exports. Strict mode exists to stop a scan
    // answering a condition it could not evaluate; age is a different thing entirely, and failing a
    // purely technical export because market caps are a quarter of an hour behind would be a
    // refusal with nothing wrong behind it. `coverage.fundamentals.ageMs` carries the exact figure.
    warnings.push(`Fundamental data is ${minutes} minute${minutes === 1 ? '' : 's'} old.`);
  }

  const rows = mergeTechnicals(base.rows, technicals.bySymbol);

  // Default SNR is rebuilt by the daily snapshot job, so thinly traded names and missing native
  // weekly/monthly series receive the same six levels. A rollout must disclose rows awaiting SNR.
  const defaultSnrRequests = collectScannerMultiTimeframeLevelRequests(query.fieldFilters).filter(
    (request) => request.period === Number(SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT),
  );
  // The rows every other condition already keeps. Both the SNR and the trend-line coverage counts
  // are about these, so the pass runs at most once.
  let strippedCandidates: ScannerRow[] | undefined;
  const candidatesWithoutLocalFilters = (): ScannerRow[] =>
    (strippedCandidates ??= filterScannerRows(rows, {
      ...zoneQuery,
      fieldFilters: stripScannerLocalFilters(zoneQuery.fieldFilters),
    }));
  const defaultSnrCandidates =
    defaultSnrRequests.length === 0 ? [] : candidatesWithoutLocalFilters();
  const defaultSnrMissing = defaultSnrCandidates.filter((row) =>
    defaultSnrRequests.some((request) =>
      ['srMultiTimeframeResistanceDistance', 'srMultiTimeframeSupportDistance'].some((field) => {
        const column = scannerMultiTimeframeLevelColumn(
          field as 'srMultiTimeframeResistanceDistance' | 'srMultiTimeframeSupportDistance',
          request.period,
          request.timeframe,
        );
        return !Number.isFinite(row.technicals?.[column]);
      }),
    ),
  ).length;
  const defaultSnrCoverage: RefineCoverage = {
    candidates: defaultSnrCandidates.length,
    evaluated: defaultSnrCandidates.length - defaultSnrMissing,
    complete: defaultSnrMissing === 0,
  };
  if (defaultSnrMissing > 0) {
    const message = `SNR levels are still being calculated for ${defaultSnrMissing} of ${defaultSnrCandidates.length} candidates. Results are incomplete until the snapshot refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  // Trend-line values reach a row through the snapshot, so a row can be waiting for its first
  // computation -- on a newly registered settings set, every row is. The ready marker is what
  // separates that from a stock the geometry searched and found no line on: without it a filling
  // sweep would read as "no matches" instead of "not searched yet".
  const trendlineCandidates = trendlineRequests.length === 0 ? [] : candidatesWithoutLocalFilters();
  const unreadyTrendlineRequests = trendlineRequests.filter((request) =>
    trendlineCandidates.some(
      (row) =>
        !Number.isFinite(
          row.technicals?.[scannerTrendlineReadyColumn(request.timeframe, request.options)],
        ),
    ),
  );
  const trendlinePending = trendlineCandidates.filter((row) =>
    unreadyTrendlineRequests.some(
      (request) =>
        !Number.isFinite(
          row.technicals?.[scannerTrendlineReadyColumn(request.timeframe, request.options)],
        ),
    ),
  ).length;
  // Rows without the marker are the only evidence that a set's sweep has not reached the whole
  // interval, so they are what asks for the next one. This is the self-healing half of the
  // registry: the sweep is claimed from observed state, never from the registry row being new.
  await sweepPendingTrendlineSettings(
    db,
    options.venue,
    unreadyTrendlineRequests,
    options.trendlineSweepRetryMs,
    { missing: trendlinePending, candidates: trendlineCandidates.length },
  );
  const trendlineCoverage: RefineCoverage = {
    candidates: trendlineCandidates.length,
    evaluated: trendlineCandidates.length - trendlinePending,
    complete: trendlinePending === 0,
  };
  if (trendlinePending > 0) {
    const message = `Auto trend lines are being calculated for ${trendlinePending} of ${trendlineCandidates.length} candidates. Results are incomplete until the snapshot refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  // A dialled zone geometry reaches a row only through the snapshot, so a row can be waiting for
  // its first computation -- on a newly registered geometry, every row is. The ready marker is
  // what separates that from a stock the geometry searched and found no zone on. The shipped
  // geometry has no marker and needs none: its keys have been on every row since before this
  // existed, so `scannerVolumeZoneReadyColumn` returns null for it and it is not counted here.
  const zoneReadyColumns = zoneSettings.served
    .map((request) => scannerVolumeZoneReadyColumn(request.options))
    .filter((column): column is string => column !== null);
  // Not `candidatesWithoutLocalFilters()`. That pass keeps the zone filters, because
  // `stripScannerLocalFilters` deliberately keeps every snapshot-answered condition -- and a
  // geometry whose sweep has not run yet answers `undefined` on every row, so the zone filter
  // would drop the entire universe and leave nothing to count. The pending count would then be
  // zero, no sweep would be claimed, and the claim is the only thing that starts one: the geometry
  // would stay dark forever behind an empty table with no warning. The trend-line count reuses the
  // shared pass only because trend-line filters are stripped there.
  const zoneCandidates =
    zoneReadyColumns.length === 0
      ? []
      : filterScannerRows(rows, {
          ...zoneQuery,
          fieldFilters: stripScannerLocalFilters(zoneQuery.fieldFilters).filter(
            (filter) => !isScannerVolumeLevelField(filter.field),
          ),
        });
  const unreadyZoneRequests = zoneSettings.served.filter((request) => {
    const column = scannerVolumeZoneReadyColumn(request.options);
    return (
      column !== null && zoneCandidates.some((row) => !Number.isFinite(row.technicals?.[column]))
    );
  });
  const zonePending = zoneCandidates.filter((row) =>
    zoneReadyColumns.some((column) => !Number.isFinite(row.technicals?.[column])),
  ).length;
  // Rows without the marker are the only evidence that a geometry's sweep has not reached the
  // whole universe, so they are what asks for the next one.
  await sweepPendingVolumeZoneSettings(
    db,
    options.venue,
    unreadyZoneRequests,
    options.volumeZoneSweepRetryMs,
    { missing: zonePending, candidates: zoneCandidates.length },
  );
  const volumeZoneCoverage: RefineCoverage = {
    candidates: zoneCandidates.length,
    evaluated: zoneCandidates.length - zonePending,
    complete: zonePending === 0,
  };
  if (zonePending > 0) {
    const message = `S/R Vol zones are being calculated for these settings on ${zonePending} of ${zoneCandidates.length} candidates. Results are incomplete until the snapshot refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  const extremes = await enrichScannerCustomExtremes(db, rows, zoneQuery, {
    venue: options.venue,
    maintainedIntervals: options.maintainedIntervals,
    concurrency: options.refineConcurrency,
  });
  if (options.strict && !extremes.coverage.complete) {
    throw new ScanUnavailableError(extremes.warnings.join(' '));
  }
  warnings.push(...extremes.warnings);

  // Conditions whose geometry the filter itself parameterizes -- slopes, S/R levels, trend lines,
  // Supertrend age, the MACD pivot divergence -- have no finite set of values to precompute, so
  // they are rebuilt here from the same lake the snapshot is built from.
  const refined = await refineScannerRows(db, extremes.rows, zoneQuery, {
    venue: options.venue,
    maintainedIntervals: options.maintainedIntervals,
    concurrency: options.refineConcurrency,
    complete: options.strict,
    maxCandidates: options.refineMaxCandidates,
    pendingAfterMs: options.refinePendingAfterMs,
    snapshotTrendlineSignatures: trendlineRequests.flatMap((request) => {
      const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
      return interval === undefined ? [] : [trendlineSetKey(interval, request.options)];
    }),
  });
  warnings.push(...refined.warnings);

  const result = applyScannerQuery(
    refined.rows,
    unpaginated ? { ...zoneQuery, offset: 0, limit: Number.MAX_SAFE_INTEGER } : zoneQuery,
  );
  if (unpaginated && result.rows.length > options.maxRows) {
    throw new ScanValidationError(
      `This scan matches ${result.total.toLocaleString('en-US')} rows, above the ${options.maxRows.toLocaleString('en-US')} an unpaginated request may return. Narrow the filters or request a page.`,
    );
  }

  return {
    rows: result.rows,
    total: result.total,
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings,
    coverage: {
      universe: base.rows.length,
      matched: result.total,
      asOf: base.asOf,
      fundamentals: {
        symbols: freshness.symbols,
        ageMs: freshness.ageMs,
        lastRunStatus: freshness.lastRunStatus,
      },
      localSeries: {
        ...(refined.coverage.candidates > 0
          ? refined.coverage
          : trendlineCoverage.candidates > 0
            ? trendlineCoverage
            : volumeZoneCoverage.candidates > 0
              ? volumeZoneCoverage
              : defaultSnrCoverage.candidates > 0
                ? defaultSnrCoverage
                : extremes.coverage),
        complete:
          refined.coverage.complete &&
          extremes.coverage.complete &&
          defaultSnrCoverage.complete &&
          trendlineCoverage.complete &&
          volumeZoneCoverage.complete,
      },
    },
  };
};
