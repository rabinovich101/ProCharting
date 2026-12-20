import {
  SCANNER_ALGO_VERSION,
  scannerCompatibleAlgoVersions,
  applyScannerQuery,
  collectScannerIndicatorColumns,
  collectScannerCandlestickColumns,
  collectScannerMacdDivergenceRequests,
  collectScannerMultiTimeframeLevelRequests,
  filterScannerRows,
  hasScannerExtremeLevels,
  matchesScannerFieldFilter,
  scannerMultiTimeframeLevelColumn,
  stripScannerLocalFilters,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  collectScannerProScriptSignalRequests,
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
  type ScannerProScriptSignalRequest,
  collectScannerTrendlineRequests,
  collectScannerVolumeLevelRequests,
  collectScannerVolumeZoneRequests,
  isScannerExtremeField,
  isScannerVolumeLevelField,
  isScannerPrecomputedExtremePeriod,
  overlaySessionBar,
  scannerExtremePeriodOf,
  requiredTrendlineBars,
  scannerMacdDivergenceColumn,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  scannerSupertrendTimeframes,
  scannerCandlestickReadyColumn,
  isScannerFieldFilterActive,
  scannerTrendlineColumns,
  scannerTrendlineOptionsSuffix,
  scannerTrendlineReadyColumn,
  scannerVolumeLevelColumns,
  scannerVolumeZoneColumns,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  scannerVwapReadyColumn,
  scannerVwapWaitColumns,
  isScannerCrossOperator,
  parseScannerVwapOptions,
  resolveScannerIndicatorValue,
  resolveScannerPreviousIndicatorValue,
  normalizeAutomaticTrendLineOptions,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  VWAP_ANCHOR_LABELS,
  type AutomaticTrendLineOptions,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
  type ScannerTrendlineRequest,
  type ScannerVolumeZoneRequest,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/index.ts';

import { config } from './config.ts';
import {
  countPendingTwoHourRows,
  selectFoldingSessionBars,
  selectFundamentalsFreshness,
  type Db,
  type DbQueryExecutor,
  type SessionBarRow,
} from './db.ts';
import {
  SCANNER_TIMEFRAME_TO_INTERVAL,
  isInterval,
  type Interval,
  type SnapshotInterval,
  type Venue,
} from './intervals.ts';
import { refineScannerRows, type RefineCoverage } from './refine.ts';
import { clearScannerCustomExtremeCache, enrichScannerCustomExtremes } from './price-extremes.ts';
import {
  composeScannerRow,
  loadScannerBaseRows,
  loadScannerDirectoryRows,
  loadScannerFundamentalsRows,
  loadScannerMetricsRows,
  loadScannerTechnicals,
  MISSING_SNAPSHOTS_SQL,
  prewarmBaseRowRelations,
  sessionBarOverlayInputsOf,
  type DirectoryBaseRow,
  type FundamentalsBaseRow,
  type MetricsBaseRow,
} from './rows.ts';
import { waitUnlessAborted } from './wait-unless-aborted.ts';
import { buildSupportDistanceDiagnostics } from './support-distance-diagnostics.ts';
import {
  claimProScriptSweep,
  enqueueProScriptSweep,
  registerProScriptSignalSets,
} from './proscript-signals.ts';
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
  /** Internal clock, captured once per scan; never read from the request query. */
  now?: () => number;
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
  /** Published studies one venue/interval may keep in the snapshot at once. */
  proscriptMaxSets: number;
  /** How long an unused study stays in the snapshot before it stops being refreshed. */
  proscriptSettingsTtlMs: number;
  /** How long a claimed study sweep suppresses the next claim for the same study. */
  proscriptSweepRetryMs: number;
  /**
   * Aborts when the caller is gone. The scan then stops before its next query and stops waiting on
   * shared reads, so it gives up its admission slot without cancelling work other scans still need.
   */
  signal?: AbortSignal;
}

export interface ScanCoverage {
  /** Rows the scan answered from: the snapshot without its inactive listings. */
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
  watermark: string;
  membership: string;
  rows: ScannerRow[];
  asOf: number | null;
  upgrading: number;
  missing: number;
  joinedWatermark: string;
  /** The raw metrics stamp this set was read at -- the lower bound of the next delta read. */
  metricsWatermark: string | null;
  /** Which symbols are behind the current algo version, so a delta read can adjust the count. */
  upgradingSymbols: Set<string>;
  /**
   * The last time the snapshot was seen at this entry's identity: the watermark read behind its
   * load, or a later scan's read that matched it. Rows served after the identity moved are at most
   * this old, which is what `BASE_ROWS_MAX_STALE_MS` bounds.
   */
  confirmedAt: number;
  /*
   * The parts the by-source path (`SCANNER_BASE_ROWS_BY_SOURCE`) composed `rows` from. Absent on an
   * entry the single joined read built, which that path then treats as holding no metrics part.
   */
  /** The snapshot part of `rows`, in the same order, keyed by symbol. */
  metricsRows?: Map<string, MetricsBaseRow>;
  /** `metricsWatermark|membership` at the read: equal means the snapshot part is current. */
  metricsIdentity?: string;
  /** The fundamentals and directory stamps the rows were composed at. */
  fundamentalsStamp?: string;
  directoryStamp?: string;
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
 * This exists for the algo-version bump and for the fundamentals refresh. A bump enqueues the whole
 * universe, the snapshot worker then writes `scanner_metrics` continuously, and `readWatermark`
 * therefore reports a new identity on essentially every request -- so the cache above hits nothing
 * for the length of the rebuild and every scan pays a full universe read of ~13k rows. Measured in
 * production on 2026-09-14 that read costs ~4s idle and exceeds the app's 20s client timeout under
 * the rebuild's own write load, which took `/api/scanner` down for half an hour on a release whose
 * contents were correct. During a session the one-minute fundamentals refresh changes about a fifth
 * of the rows (market cap and the price ratios follow price), which moves the identity every minute
 * in the same way; on 2026-10-02 that put a 2.5-7.6s read in front of the first scan after each
 * refresh.
 *
 * Answering from the rows already held is the same trade `scannerCompatibleAlgoVersions` makes for
 * correctness: a row that predates the newest version still answers, it simply lacks what that
 * version had not computed yet. Here it is a few seconds old instead, and the `updatedAt` the
 * response already carries reports exactly how old. The bound runs from `confirmedAt`, the last
 * time a watermark read matched the held rows, not from when they were loaded. Refreshes land about
 * every 65 s, so a bound from the load expired before most of them and put a blocking read in front
 * of the first scan after one, on a scanner in constant use (2 of 6 refreshes in a live check on
 * 2026-10-02). After an idle minute nothing has confirmed the rows recently, and that scan waits.
 */
const BASE_ROWS_MAX_STALE_MS = 60_000;

/** One reload at a time per venue; every other scan meanwhile reads the rows it is replacing. */
const inFlightBaseRows = new Map<string, Promise<BaseRowsCacheEntry>>();

/**
 * How long each pass of the base-row warm-up may run. Past it, the reads go ahead with whatever is
 * cached. On 2026-12-19 the three tables held about 1.2 GB, and after that morning's reboot the
 * busy data disk delivered the 708 MB of `scanner_metrics` alone in 70 s.
 */
const BASE_ROWS_PREWARM_TIMEOUT_MS = 300_000;
/** The warm-up of this process: one, shared by every cold base-row read. It never rejects. */
let baseRowsPrewarm: Promise<void> | null = null;

/**
 * The first scan after a start waits for this (`prewarmBaseRowRelations`) before its identity
 * read. A failure is logged, and the reads then go ahead cold, as they did before the warm-up
 * existed.
 */
const prewarmBaseRowsOnce = (db: DbQueryExecutor): Promise<void> => {
  baseRowsPrewarm ??= (async () => {
    const startedAt = Date.now();
    try {
      const blocks = await prewarmBaseRowRelations(db, BASE_ROWS_PREWARM_TIMEOUT_MS);
      console.log(`[scanner] base-row prewarm: ${blocks} blocks in ${Date.now() - startedAt} ms`);
    } catch (error) {
      console.warn(
        `[scanner] base-row prewarm failed after ${Date.now() - startedAt} ms; reading cold: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  })();
  return baseRowsPrewarm;
};
/** Share the identity read too: a scan burst must not fill the API pool before row-read deduplication. */
const inFlightWatermarks = new Map<string, Promise<SnapshotWatermark>>();

export interface SnapshotWatermark {
  /** The whole identity. A held entry stamped with the same one is current. */
  watermark: string;
  /**
   * The metrics row count and the queued series with no compatible snapshot. These decide *which*
   * rows exist and whether the set is complete, so unlike every stamp below they are never answered
   * from rows read before they moved.
   */
  membership: string;
  /**
   * The tables left-joined onto each metrics row: fundamentals and the symbol directory. They change
   * what a row says without moving `metrics.updated_at`, so a delta keyed on it cannot see them --
   * a patch refuses when they move. They never add or remove a row.
   */
  joinedWatermark: string;
  /** The two halves of `joinedWatermark`, which the by-source path holds and reloads apart. */
  fundamentalsStamp: string;
  directoryStamp: string;
  metricsWatermark: string | null;
  /** `scanner_metrics` alone, which is what a patched row set must be provably equal to. */
  metricsCount: number;
  /** Taken before the query, so the snapshot is known to have been at this identity no earlier. */
  readAt: number;
}

/** The statement's first three columns, which every variant shares. */
const watermarkStatement = (joinedColumns: string): string => `select
       (select count(*)::int from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_count,
       (select max(updated_at)::text from public.scanner_metrics
         where venue = $1 and interval = $2) as metrics_watermark,
       ${MISSING_SNAPSHOTS_SQL} as missing_snapshots,
       ${joinedColumns}`;

/** Two scans of unindexed columns on every call (about 52,000 block reads on 2026-12-08). */
const TABLE_JOINED_COLUMNS = `(select count(*)::int from public.scanner_fundamentals) as fundamentals_count,
       (select max(fetched_at)::text from public.scanner_fundamentals) as fundamentals_watermark,
       (select count(*)::int from public.symbol_directory) as directory_count,
       (select max(fetched_at)::text from public.symbol_directory) as directory_watermark`;

/** Two primary-key reads of the rows migration 061's triggers bump. */
const REVISION_JOINED_COLUMNS = `(select revision::text from public.scanner_source_revisions
         where source = 'scanner_fundamentals') as fundamentals_revision,
       (select revision::text from public.scanner_source_revisions
         where source = 'symbol_directory') as directory_revision`;

interface SourceRevisionSample {
  fundamentalsRevision: string;
  directoryRevision: string;
  tableJoined: string;
}

/** Identity reads since the last shadow read, and that read's sample. Not per venue or interval:
 * the joined tables are global. */
let identityReadsSinceShadow = 0;
let previousShadowSample: SourceRevisionSample | null = null;

const clearSourceRevisionShadow = (): void => {
  identityReadsSinceShadow = 0;
  previousShadowSample = null;
};

const sourceRevisionShadowDue = (): boolean => {
  const every = config.sourceRevisionShadowEvery;
  if (every <= 0) return false;
  identityReadsSinceShadow = (identityReadsSinceShadow + 1) % every;
  return identityReadsSinceShadow === 0;
};

const stampValue = (value: unknown): string =>
  value === null || value === undefined ? '-' : String(value);

/**
 * Compares this shadow read with the previous one. The table stamps moving while both revisions
 * stayed put means a write the triggers did not count, and held rows would be served stale. The
 * reverse (a revision moved, the table stamps did not) is not logged: a revision may move more often
 * than the stamps, never less.
 */
const compareSourceRevisionShadow = (sample: SourceRevisionSample): void => {
  const previous = previousShadowSample;
  previousShadowSample = sample;
  if (previous === null) return;
  if (
    previous.tableJoined !== sample.tableJoined &&
    previous.fundamentalsRevision === sample.fundamentalsRevision &&
    previous.directoryRevision === sample.directoryRevision
  ) {
    console.warn(
      `[scanner] source revision missed a change ${JSON.stringify({ previous, current: sample })}`,
    );
  }
};

/**
 * Identity of the cached row set and its completeness. It covers every source of base values: the
 * snapshot supplies price and technicals, the fundamentals table classification and valuation, and
 * the symbol directory the market of a fund or receipt. A change to any of them changes what a scan
 * should return.
 *
 * The fundamentals and directory part is two revision numbers that migration 061's statement-level
 * triggers bump in the writer's own transaction: on any insert or delete, and on any update that
 * moves a row's `fetched_at`. With `SCANNER_SOURCE_REVISIONS_ENABLED=0` it is the tables'
 * `max(fetched_at)` and `count(*)` again, read with the statement used before the revisions.
 * The fundamentals refresh writes only changed rows, so either form stays put on a refresh that
 * changed nothing. The directory stamp moves on every 6-hourly refresh, changed or not, which costs
 * one full read per refresh. The metrics stamp is safe to patch from only because snapshot
 * upserts run one at a time (`snapshot-worker.ts`), so its order is commit order. The queue
 * contributes its missing-snapshot count rather than `max(enqueued_at)`: the ingestion trigger
 * moves that stamp on every candle write, many times a minute during a session, while the count is
 * the only thing in a base row set the queue decides. Counts sit beside the stamps because a delete
 * moves a set without moving its maximum.
 *
 * Every `SCANNER_SOURCE_REVISION_SHADOW_EVERY`th read with the revisions on also reads the table
 * stamps in the same statement, so both come from one snapshot, and logs
 * `[scanner] source revision missed a change` when the tables moved since the previous shadow read
 * and the revisions did not.
 *
 * Exported for the PostgreSQL suite that proves which writes move it; a scan never calls it directly.
 */
export const readWatermark = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: string,
): Promise<SnapshotWatermark> => {
  const readAt = Date.now();
  const revisions = config.sourceRevisionsEnabled;
  const shadow = revisions && sourceRevisionShadowDue();
  const joinedColumns = !revisions
    ? TABLE_JOINED_COLUMNS
    : shadow
      ? `${REVISION_JOINED_COLUMNS},\n       ${TABLE_JOINED_COLUMNS}`
      : REVISION_JOINED_COLUMNS;
  const result = await db.query(watermarkStatement(joinedColumns), [
    venue,
    interval,
    scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION),
  ]);
  const row = (result.rows[0] ?? {}) as Record<string, unknown>;
  const membership = [row.metrics_count, row.missing_snapshots].map(stampValue).join('|');
  const tableFundamentals = (): string =>
    [row.fundamentals_watermark, row.fundamentals_count].map(stampValue).join('|');
  const tableDirectory = (): string =>
    [row.directory_watermark, row.directory_count].map(stampValue).join('|');
  const tableJoined = (): string => `${tableFundamentals()}|${tableDirectory()}`;
  const fundamentalsRevision = `r${stampValue(row.fundamentals_revision)}`;
  const directoryRevision = `r${stampValue(row.directory_revision)}`;
  if (shadow) {
    compareSourceRevisionShadow({
      fundamentalsRevision,
      directoryRevision,
      tableJoined: tableJoined(),
    });
  }
  const fundamentalsStamp = revisions ? fundamentalsRevision : tableFundamentals();
  const directoryStamp = revisions ? directoryRevision : tableDirectory();
  const joinedWatermark = `${fundamentalsStamp}|${directoryStamp}`;
  return {
    watermark: [stampValue(row.metrics_watermark), membership, joinedWatermark].join('|'),
    membership,
    joinedWatermark,
    fundamentalsStamp,
    directoryStamp,
    metricsWatermark:
      row.metrics_watermark === null || row.metrics_watermark === undefined
        ? null
        : String(row.metrics_watermark),
    metricsCount: Number(row.metrics_count ?? 0),
    readAt,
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
  // A fundamentals or directory change rewrites what the joined row says without touching
  // `metrics.updated_at`, so those rows would never appear in a delta keyed on it.
  if (cached.joinedWatermark !== current.joinedWatermark) return null;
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
    membership: current.membership,
    joinedWatermark: current.joinedWatermark,
    metricsWatermark: current.metricsWatermark,
    rows: [...merged.values()],
    asOf:
      delta.asOf !== null && (cached.asOf === null || delta.asOf > cached.asOf)
        ? delta.asOf
        : cached.asOf,
    upgrading: upgradingSymbols.size,
    upgradingSymbols,
    // Row-independent in the query: the queue count is the same scalar on a delta and a full read,
    // so a patch also carries a missing count that moved.
    missing: delta.missing,
    confirmedAt: current.readAt,
  };
};

/*
 * The by-source path (`SCANNER_BASE_ROWS_BY_SOURCE`, on by default). The joined read above re-reads
 * every snapshot row whenever fundamentals or the directory move, because a delta keyed on
 * `metrics.updated_at` cannot see them. The fundamentals refresh writes some row on nearly every
 * minute of a session, so that was a full read of ~25,000 snapshot documents after most refreshes
 * (1,180 in 3.4 days on 2026-12-08). Here each source is held under its own stamp and the rows are
 * joined in process: a fundamentals move re-reads the fundamentals table, a directory move the
 * directory, and a metrics move is still patched from its delta.
 *
 * Each part is read after the identity read that stamps it, so each is at least as new as its
 * stamp, as for the joined read. The parts can come from reads taken moments apart; no base-row
 * value depends on two tables agreeing at one instant.
 */

/** A source held under the stamp read before its rows, and the one read of it in flight. */
interface SourceCache<T> {
  held: { stamp: string; value: T } | null;
  inFlight: { stamp: string; promise: Promise<T> } | null;
}

/** Shared by both venues: the tables are global. */
const fundamentalsSource: SourceCache<Map<string, FundamentalsBaseRow>> = { held: null, inFlight: null };
const directorySource: SourceCache<Map<string, DirectoryBaseRow>> = { held: null, inFlight: null };
const NO_DIRECTORY_ROWS: ReadonlyMap<string, DirectoryBaseRow> = new Map();

const clearSourceCaches = (): void => {
  for (const cache of [fundamentalsSource, directorySource] as Array<SourceCache<unknown>>) {
    cache.held = null;
    cache.inFlight = null;
  }
};

/**
 * The source at exactly `stamp`, and whether this call read it. A held value or a read in flight
 * is reused only for an equal stamp; a read for another stamp is waited out first, so there is one
 * read of each source at a time. A failed read stores nothing and rejects the caller's refresh.
 */
const loadSource = async <T>(
  cache: SourceCache<T>,
  stamp: string,
  read: () => Promise<T>,
): Promise<{ value: T; read: boolean }> => {
  for (;;) {
    if (cache.held?.stamp === stamp) return { value: cache.held.value, read: false };
    const inFlight = cache.inFlight;
    if (!inFlight) break;
    if (inFlight.stamp === stamp) return { value: await inFlight.promise, read: false };
    await inFlight.promise.catch(() => {});
  }
  const slot = { stamp, promise: read() };
  cache.inFlight = slot;
  try {
    const value = await slot.promise;
    // A reset while this read ran (`clearScannerRowCache`) must not be undone by it.
    if (cache.inFlight === slot) cache.held = { stamp, value };
    return { value, read: true };
  } finally {
    if (cache.inFlight === slot) cache.inFlight = null;
  }
};

const metricsIdentityOf = (watermark: SnapshotWatermark): string =>
  `${watermark.metricsWatermark ?? '-'}|${watermark.membership}`;

interface MetricsPart {
  rows: Map<string, MetricsBaseRow>;
  upgradingSymbols: Set<string>;
  missing: number;
  asOf: number | null;
  /** The rows a patch re-read, or null after a full read. */
  delta: MetricsBaseRow[] | null;
}

/**
 * `patchBaseRows` for the snapshot part, with every refusal kept except the joined-stamp one: the
 * fundamentals and directory are re-joined from their own sources, so their move no longer stops
 * a metrics patch. Works on copies, so the held entry a concurrent scan may be reading is never
 * changed and a failed refresh leaves it whole.
 */
const patchMetricsRows = async (
  db: Db,
  venue: Venue,
  heldRows: Map<string, MetricsBaseRow>,
  cached: BaseRowsCacheEntry,
  current: SnapshotWatermark,
): Promise<MetricsPart | null> => {
  if (cached.metricsWatermark === null) return null;
  if (current.metricsCount < heldRows.size) return null;
  const delta = await loadScannerMetricsRows(db, venue, SCANNER_ALGO_VERSION, cached.metricsWatermark);
  if (delta.rows.length === 0) return null;

  const merged = new Map(heldRows);
  for (const row of delta.rows) merged.set(row.symbol, row);
  if (merged.size !== current.metricsCount) return null;

  const upgradingSymbols = new Set(cached.upgradingSymbols);
  const behind = new Set(delta.upgradingSymbols);
  for (const row of delta.rows) {
    if (behind.has(row.symbol)) upgradingSymbols.add(row.symbol);
    else upgradingSymbols.delete(row.symbol);
  }
  return {
    rows: merged,
    upgradingSymbols,
    missing: delta.missing,
    asOf:
      delta.asOf !== null && (cached.asOf === null || delta.asOf > cached.asOf)
        ? delta.asOf
        : cached.asOf,
    delta: delta.rows,
  };
};

const refreshBaseRowsBySource = async (
  db: Db,
  venue: Venue,
  current: SnapshotWatermark,
  cached?: BaseRowsCacheEntry,
): Promise<{ entry: BaseRowsCacheEntry; fundamentalsRead: boolean }> => {
  const heldRows = cached?.metricsRows;
  const metricsIdentity = metricsIdentityOf(current);
  let metrics: MetricsPart | null = null;
  if (cached && heldRows) {
    metrics =
      cached.metricsIdentity === metricsIdentity
        ? {
            rows: heldRows,
            upgradingSymbols: cached.upgradingSymbols,
            missing: cached.missing,
            asOf: cached.asOf,
            delta: [],
          }
        : await patchMetricsRows(db, venue, heldRows, cached, current);
  }
  if (!metrics) {
    const loaded = await loadScannerMetricsRows(db, venue, SCANNER_ALGO_VERSION);
    metrics = {
      rows: new Map(loaded.rows.map((row) => [row.symbol, row])),
      upgradingSymbols: new Set(loaded.upgradingSymbols),
      missing: loaded.missing,
      asOf: loaded.asOf,
      delta: null,
    };
  }

  // One read after another, so a refresh never holds more than one pool connection.
  const fundamentals = await loadSource(fundamentalsSource, current.fundamentalsStamp, () =>
    loadScannerFundamentalsRows(db),
  );
  const directoryRows =
    venue === 'stocks'
      ? (
          await loadSource(directorySource, current.directoryStamp, () =>
            loadScannerDirectoryRows(db),
          )
        ).value
      : NO_DIRECTORY_ROWS;
  const compose = (row: MetricsBaseRow): ScannerRow =>
    composeScannerRow(
      venue,
      row,
      fundamentals.value.get(row.symbol),
      directoryRows.get(row.symbol),
    );

  // Only the re-read symbols need composing when the other two sources are where the held rows
  // were composed at. Any other case composes every row: a moved fundamentals or directory stamp
  // changes rows the delta never returned.
  let rows: ScannerRow[];
  if (
    cached &&
    heldRows &&
    metrics.delta !== null &&
    cached.fundamentalsStamp === current.fundamentalsStamp &&
    cached.directoryStamp === current.directoryStamp
  ) {
    const bySymbol = new Map(cached.rows.map((row) => [row.symbol, row]));
    for (const row of metrics.delta) bySymbol.set(row.symbol, compose(row));
    rows = [...bySymbol.values()];
  } else {
    rows = [...metrics.rows.values()].map(compose);
  }

  return {
    entry: {
      watermark: current.watermark,
      membership: current.membership,
      rows,
      asOf: metrics.asOf,
      upgrading: metrics.upgradingSymbols.size,
      upgradingSymbols: metrics.upgradingSymbols,
      missing: metrics.missing,
      joinedWatermark: current.joinedWatermark,
      metricsWatermark: current.metricsWatermark,
      confirmedAt: current.readAt,
      metricsRows: metrics.rows,
      metricsIdentity,
      fundamentalsStamp: current.fundamentalsStamp,
      directoryStamp: current.directoryStamp,
    },
    fundamentalsRead: fundamentals.read,
  };
};

/** By-source refreshes that read fundamentals since the last shadow comparison, and that one in flight. */
let fundamentalsReadsSinceShadow = 0;
let baseRowsShadow: Promise<void> | null = null;

const baseRowsShadowDue = (): boolean => {
  const every = config.baseRowsShadowEvery;
  if (every <= 0) return false;
  fundamentalsReadsSinceShadow = (fundamentalsReadsSinceShadow + 1) % every;
  return fundamentalsReadsSinceShadow === 0;
};

/**
 * Runs the joined read and logs how many of its rows differ from the composed `entry`. Started after
 * the refresh has stored and returned the entry, never awaited by a scan, one at a time, and it
 * changes nothing a scan returns. A write landing between the two reads explains a small count; a
 * mapping defect shows as a large one.
 */
const startBaseRowsShadow = (db: Db, venue: Venue, entry: BaseRowsCacheEntry): void => {
  if (baseRowsShadow) return;
  const run = (async (): Promise<void> => {
    const legacy = await loadScannerBaseRows(db, venue, SCANNER_ALGO_VERSION);
    const composed = new Map(entry.rows.map((row) => [row.symbol, row]));
    const joined = new Map(legacy.rows.map((row) => [row.symbol, row]));
    const symbols = new Set([...composed.keys(), ...joined.keys()]);
    const differing: string[] = [];
    for (const symbol of symbols) {
      const left = composed.get(symbol);
      const right = joined.get(symbol);
      if (!left || !right || JSON.stringify(left) !== JSON.stringify(right)) differing.push(symbol);
    }
    console.warn(
      `[scanner] base-row source shadow: ${differing.length} of ${symbols.size} rows differ` +
        (differing.length > 0 ? ` ${JSON.stringify({ venue, symbols: differing.slice(0, 3) })}` : ''),
    );
  })();
  baseRowsShadow = run;
  void run
    .catch((error: unknown) => {
      console.warn(
        `[scanner] base-row source shadow failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      if (baseRowsShadow === run) baseRowsShadow = null;
    });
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
  let shadowDue = false;
  const work = (async (): Promise<BaseRowsCacheEntry> => {
    if (config.baseRowsBySource) {
      const refreshed = await refreshBaseRowsBySource(db, venue, current, cached);
      shadowDue = refreshed.fundamentalsRead && baseRowsShadowDue();
      baseRowsCache.set(key, refreshed.entry);
      return refreshed.entry;
    }
    const patched = cached ? await patchBaseRows(db, venue, cached, current) : null;
    if (patched) {
      baseRowsCache.set(key, patched);
      return patched;
    }
    const loaded = await loadScannerBaseRows(db, venue, SCANNER_ALGO_VERSION);
    const entry: BaseRowsCacheEntry = {
      watermark: current.watermark,
      membership: current.membership,
      rows: loaded.rows,
      asOf: loaded.asOf,
      upgrading: loaded.upgrading,
      upgradingSymbols: new Set(loaded.upgradingSymbols),
      missing: loaded.missing,
      joinedWatermark: current.joinedWatermark,
      metricsWatermark: current.metricsWatermark,
      confirmedAt: current.readAt,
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
  void work.then(
    (entry) => {
      if (shadowDue) startBaseRowsShadow(db, venue, entry);
    },
    () => {},
  );
  return work;
};

/**
 * `strict` is an export or a complete-series scan: it refuses a set it cannot certify, so it must
 * read the snapshot as it is now. An interactive scan reports the same shortfall as a warning and
 * is the one the rebuild brownout actually hurts, so only it may answer from held rows.
 *
 * Exported for the PostgreSQL suite that compares its rows with the joined read; a scan reaches it
 * through `runScan`.
 */
export const loadBaseRowsCached = async (
  db: Db,
  venue: Venue,
  strict: boolean,
  signal?: AbortSignal,
): Promise<BaseRowsCacheEntry> => {
  const key = `${venue}|${SCANNER_ALGO_VERSION}`;
  const interval = SCANNER_TIMEFRAME_TO_INTERVAL['1D'] ?? '1d';
  signal?.throwIfAborted();
  // Nothing held: the first scan after a start, the one every scan waits for. The identity read
  // below reads `scanner_metrics` indexes and heap, so the warm-up goes before it.
  if (!baseRowsCache.has(key)) await waitUnlessAborted(prewarmBaseRowsOnce(db), signal);
  let watermarkRead = inFlightWatermarks.get(key);
  if (!watermarkRead) {
    watermarkRead = readWatermark(db, venue, interval);
    inFlightWatermarks.set(key, watermarkRead);
    const sharedRead = watermarkRead;
    void sharedRead
      .catch(() => {})
      .finally(() => {
        if (inFlightWatermarks.get(key) === sharedRead) inFlightWatermarks.delete(key);
      });
  }
  const current = await waitUnlessAborted(watermarkRead, signal);
  signal?.throwIfAborted();
  const cached = baseRowsCache.get(key);
  if (cached && cached.watermark === current.watermark) {
    cached.confirmedAt = Math.max(cached.confirmedAt, current.readAt);
    return cached;
  }
  // Nothing to fall back on -- the first scan after a start has to wait for the read. That wait is
  // the one an abandoned scan used to sit in for the whole read (254s cold on 2026-10-02) while
  // holding its admission slot, so a caller that leaves stops waiting; the read runs on for the
  // scans still waiting and for the cache.
  if (!cached) return waitUnlessAborted(refreshBaseRows(db, venue, key, current), signal);
  // A moved value -- a metrics write, a fundamentals refresh or prune, a directory refresh -- may be
  // answered from rows read before it moved. A metrics row added or deleted, or a change in what is
  // still awaiting a snapshot, decides which rows exist and whether the set is complete, and
  // reporting those from an older read is the defect the cache identity was widened to prevent.
  const sameMembership = cached.membership === current.membership;
  if (!strict && sameMembership && Date.now() - cached.confirmedAt < BASE_ROWS_MAX_STALE_MS) {
    void refreshBaseRows(db, venue, key, current, cached);
    return cached;
  }
  return waitUnlessAborted(refreshBaseRows(db, venue, key, current, cached), signal);
};

/*
 * The session-bar overlay (`SCANNER_SESSION_BAR_OVERLAY_ENABLED`, on unless `0`). A daily `stocks`
 * row is rebuilt from its session bar by the paced queue, 100 rows a minute, so a pass over the
 * universe takes hours while the bar itself is refetched every minute. Each scan therefore reads the
 * bars that fold (`selectFoldingSessionBars`, the pacer's own predicate) and lays them over the held
 * base rows' quote columns (`overlaySessionBar`) before anything filters, sorts, pages or exports
 * them. Indicators stay on the paced rebuild. The held rows are never changed: the overlaid set is
 * a new array, kept for the pair of held entry and bar read it was made from.
 */

/** How long one read of the folding bars answers scans before a refresh starts. */
const SESSION_BAR_OVERLAY_MAX_AGE_MS = 15_000;
/**
 * How old a held read may be and still answer while its refresh runs. Past this (a refresh keeps
 * failing or hanging) a scan waits for the read, as the first scan after a start does.
 */
const SESSION_BAR_OVERLAY_STALE_LIMIT_MS = 60_000;
/**
 * How long an interactive scan waits for the first bar read after a start. Warm, the read took
 * about 0.8 s on production (2026-12-11). Cold, after the 2026-12-19 reboot, it took 424 s: two
 * `market_candles` index probes per bar on a saturated disk, while every scan waited. Past this
 * wait the scan answers from the stored rows, as after a failed read, and says so. The read runs
 * on and answers the scans after it lands. A strict scan (an export, the MCP) waits for it.
 */
const SESSION_BAR_OVERLAY_FIRST_READ_WAIT_MS = 3_000;
export const SESSION_BAR_OVERLAY_LOADING_WARNING =
  'Session prices are still loading, so some prices, changes and volumes may be out of date.';

interface FoldingBars {
  readAt: number;
  bySymbol: ReadonlyMap<string, SessionBarRow>;
}

let heldFoldingBars: FoldingBars | null = null;
let foldingBarsInFlight: Promise<FoldingBars> | null = null;
let overlaidBaseRows: {
  entry: BaseRowsCacheEntry;
  bars: FoldingBars;
  rows: readonly ScannerRow[];
  asOf: number | null;
} | null = null;

/**
 * Starts one read of the folding bars, or joins the one running. A read that lands replaces the
 * held one; a failed read keeps it and is logged once, however many scans wait on it.
 */
const readFoldingBars = (db: Db, now: number): Promise<FoldingBars> => {
  if (foldingBarsInFlight) return foldingBarsInFlight;
  const readAt = Date.now();
  const read = selectFoldingSessionBars(db, now).then((bars) => {
    const loaded: FoldingBars = { readAt, bySymbol: new Map(bars.map((bar) => [bar.symbol, bar])) };
    if (foldingBarsInFlight === read) heldFoldingBars = loaded;
    return loaded;
  });
  foldingBarsInFlight = read;
  void read
    .catch((error: unknown) => {
      console.warn(
        `[scanner] session-bar overlay read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      if (foldingBarsInFlight === read) foldingBarsInFlight = null;
    });
  return read;
};

/**
 * The folding bars a scan overlays. A read under `SESSION_BAR_OVERLAY_MAX_AGE_MS` old answers as
 * is; an older one under `SESSION_BAR_OVERLAY_STALE_LIMIT_MS` answers at once while one shared
 * refresh runs behind it. With nothing held, or a held read past the limit, the scan waits:
 * `overlaySessionBars` bounds an interactive scan's wait for the first read.
 */
const loadFoldingBars = (db: Db, now: number): Promise<FoldingBars> => {
  const held = heldFoldingBars;
  const age = held ? Date.now() - held.readAt : Infinity;
  if (held && age < SESSION_BAR_OVERLAY_MAX_AGE_MS) return Promise.resolve(held);
  const read = readFoldingBars(db, now);
  return held && age < SESSION_BAR_OVERLAY_STALE_LIMIT_MS ? Promise.resolve(held) : read;
};

/** `work`'s value, or null when it has not settled within `ms`. A rejection within `ms` rejects. */
const waitAtMost = <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

/**
 * The base rows a scan answers from: for `stocks`, the held rows with their folding session bars
 * laid over them, and the newest `asOf` among them. A failed bar read the scan waited on answers
 * from the held rows (`readFoldingBars` logs it), as a scan did before the overlay existed. So does
 * an interactive scan whose wait for the first bar read after a start runs out
 * (`SESSION_BAR_OVERLAY_FIRST_READ_WAIT_MS`); `barsLoading` reports that.
 */
const overlaySessionBars = async (
  db: Db,
  venue: Venue,
  entry: BaseRowsCacheEntry,
  now: number,
  strict: boolean,
  signal?: AbortSignal,
): Promise<{ rows: readonly ScannerRow[]; asOf: number | null; barsLoading: boolean }> => {
  const fromStoredRows = { rows: entry.rows, asOf: entry.asOf, barsLoading: false };
  if (venue !== 'stocks' || !config.sessionBarOverlayEnabled) return fromStoredRows;
  const nothingHeld = heldFoldingBars === null;
  let bars: FoldingBars | null;
  try {
    const read = loadFoldingBars(db, now);
    bars = await waitUnlessAborted(
      nothingHeld && !strict ? waitAtMost(read, SESSION_BAR_OVERLAY_FIRST_READ_WAIT_MS) : read,
      signal,
    );
  } catch {
    signal?.throwIfAborted();
    return fromStoredRows;
  }
  if (bars === null) return { ...fromStoredRows, barsLoading: true };
  const held = overlaidBaseRows;
  if (held && held.entry === entry && held.bars === bars) {
    return { rows: held.rows, asOf: held.asOf, barsLoading: false };
  }
  let asOf: number | null = entry.asOf;
  const rows = entry.rows.map((row) => {
    const bar = bars.bySymbol.get(row.symbol);
    const overlaid = bar ? overlaySessionBar(row, sessionBarOverlayInputsOf(row), bar) : row;
    if (overlaid.asOf !== undefined && (asOf === null || overlaid.asOf > asOf)) asOf = overlaid.asOf;
    return overlaid;
  });
  overlaidBaseRows = { entry, bars, rows, asOf };
  return { rows, asOf, barsLoading: false };
};

/** Only for tests and for a deliberate operator reset; a scan never needs to clear its own cache. */
export const clearScannerRowCache = (): void => {
  heldFoldingBars = null;
  foldingBarsInFlight = null;
  overlaidBaseRows = null;
  baseRowsCache.clear();
  inFlightBaseRows.clear();
  inFlightWatermarks.clear();
  baseRowsPrewarm = null;
  clearSourceRevisionShadow();
  clearSourceCaches();
  fundamentalsReadsSinceShadow = 0;
  baseRowsShadow = null;
  clearScannerCustomExtremeCache();
};

/**
 * How far a row's last bar may trail the snapshot's session before scans stop answering from it.
 *
 * The snapshot keeps a row for every series the lake holds, and every window opens from the row's
 * own last bar, so a delisted stock answered every scan from its final weeks: a take-private
 * pinned to its deal price read as a tight consolidation for years. Two weeks covers the longest
 * scheduled closures abroad (Lunar New Year shuts Shanghai and Taipei for more than a week) and, in
 * the US, a four-day closure plus a week of nightly runs that fail or stop early.
 */
export const SCANNER_INACTIVE_AFTER_MS = 14 * 86_400_000;

/**
 * How many rows sharing one old `as_of` make it a stalled refresh rather than delistings. Listings
 * stop a few to a session: on 2026-11-17 no old `as_of` held more than 40 rows. A stalled refresh
 * leaves thousands on one session, and its catch-up moves them a symbol at a time; without this,
 * once the caught-up rows outnumbered the rest, every listing the run had not reached would leave
 * scans that still read as complete.
 */
export const SCANNER_STALLED_SESSION_MIN_ROWS = 100;

/**
 * The session the snapshot is at: the `as_of` most rows share, the later one on a tie, which is
 * the rule `selectSnapshotCoverage` reports for `/coverage`. Not the newest row: charted series,
 * foreign listings and calendar-day keys run ahead of the bulk, and after a missed nightly run only
 * they advance, so the newest row would retire every stock nobody charts.
 */
const snapshotSessionAsOf = (rowCountByAsOf: ReadonlyMap<number, number>): number | null => {
  let session: number | null = null;
  let sessionRowCount = 0;
  for (const [asOf, count] of rowCountByAsOf) {
    const isLaterTie = count === sessionRowCount && session !== null && asOf > session;
    if (count > sessionRowCount || isLaterTie) {
      session = asOf;
      sessionRowCount = count;
    }
  }
  return session;
};

/**
 * The rows a scan answers from: the snapshot without the listings whose last bar trails its
 * session by more than `SCANNER_INACTIVE_AFTER_MS`, unless `SCANNER_STALLED_SESSION_MIN_ROWS` rows
 * share that bar. A listing that trades again returns with its next snapshot. Filtered per scan
 * rather than in the cached set, because the delta read that patches the cache returns only
 * rewritten rows and a row ages past the cutoff without being rewritten. The session is clamped to
 * the scan's clock, so a future-dated key cannot move the cutoff forward.
 */
const withoutInactiveListings = (
  rows: readonly ScannerRow[],
  scanTime: number,
): readonly ScannerRow[] => {
  const rowCountByAsOf = new Map<number, number>();
  for (const row of rows) {
    if (row.asOf === undefined) continue;
    rowCountByAsOf.set(row.asOf, (rowCountByAsOf.get(row.asOf) ?? 0) + 1);
  }
  const session = snapshotSessionAsOf(rowCountByAsOf);
  if (session === null) return rows;
  const cutoff = Math.min(session, scanTime) - SCANNER_INACTIVE_AFTER_MS;
  return rows.filter(
    (row) =>
      row.asOf === undefined ||
      row.asOf >= cutoff ||
      (rowCountByAsOf.get(row.asOf) ?? 0) >= SCANNER_STALLED_SESSION_MIN_ROWS,
  );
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
 * Whether a query names any two-hour value, which no index has: a condition, or its target, on the
 * two-hour timeframe, or a Supertrend alignment across every timeframe. Candlestick patterns are not
 * among them; their indices notice is their own. Neither is an S/R Vol zone, whose saved timeframe
 * no longer selects anything.
 */
const readsTwoHourValues = (fieldFilters: ScannerQuery['fieldFilters']): boolean =>
  (fieldFilters ?? []).some(
    (filter) =>
      isScannerFieldFilterActive(filter) &&
      filter.field !== 'candlestickPattern' &&
      !isScannerVolumeLevelField(filter.field) &&
      (filter.timeframe === '120' ||
        filter.targetTimeframe === '120' ||
        (filter.field === 'supertrend' && filter.allTimeframes === true)),
  );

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
    // A completed empty zone set must not read as a legacy row with per-tier levels.
    columns.add('SRVZOK');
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
 * Registers the published studies this scan reads, and returns the ones the snapshot will carry.
 *
 * Same read-path write, and for the same reason, as the trend-line settings below: a person picks a
 * study from the library and scans with it, and the alternative is asking them to declare it
 * somewhere first. A study the registry could not keep -- evicted by the per-interval cap, or
 * deleted from the library between the filter being saved and the scan running -- is simply absent
 * from the answer, and its filter then matches nothing rather than matching wrongly.
 */
const registerScanProScriptSignals = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerProScriptSignalRequest[],
  options: Pick<ScanOptions, 'proscriptMaxSets' | 'proscriptSettingsTtlMs' | 'maintainedIntervals'>,
): Promise<ScannerProScriptSignalRequest[]> => {
  const byInterval = new Map<Interval, ScannerProScriptSignalRequest[]>();
  for (const request of requests) {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    // Studies run on stored daily and weekly series only; a derived interval is never registered.
    if (interval === undefined || !isInterval(interval)) continue;
    if (!options.maintainedIntervals.includes(interval)) continue;
    byInterval.set(interval, [...(byInterval.get(interval) ?? []), request]);
  }
  const served = new Set<string>();
  for (const [interval, group] of byInterval) {
    const { active } = await registerProScriptSignalSets(db, venue, interval, group, {
      maxSets: options.proscriptMaxSets,
      idleTtlMs: options.proscriptSettingsTtlMs,
    });
    for (const indicatorId of active) served.add(`${interval}:${indicatorId}`);
  }
  return requests.filter((request) => {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    return interval !== undefined && served.has(`${interval}:${request.indicatorId}`);
  });
};

/**
 * Asks for a full-interval sweep of the studies this scan found values missing for.
 *
 * Word for word the trend-line mechanism below, because it is the same failure being avoided: a
 * study nobody has computed yet has to reach every series rather than the ones whose candles happen
 * to move next, which on a closed market is no series at all.
 */
const sweepPendingProScriptSignals = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerProScriptSignalRequest[],
  retryMs: number,
  pending: { missing: number; candidates: number },
): Promise<void> => {
  const byInterval = new Map<Interval, Set<string>>();
  for (const request of requests) {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    if (interval === undefined || !isInterval(interval)) continue;
    byInterval.set(interval, (byInterval.get(interval) ?? new Set()).add(request.indicatorId));
  }
  for (const [interval, indicatorIds] of byInterval) {
    const claimed = await claimProScriptSweep(db, venue, interval, [...indicatorIds], retryMs);
    if (claimed.length === 0) continue;
    await enqueueProScriptSweep(db, venue, interval);
    console.warn(
      `[scanner] claimed a ProScript signal sweep for ${venue}/${interval} ` +
        `${claimed.join(', ')}: ${pending.missing} of ${pending.candidates} candidates are ` +
        'missing its values',
    );
  }
};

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
  const byInterval = new Map<SnapshotInterval, AutomaticTrendLineOptions[]>();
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
 * bounds how often that can happen. Each retry queues only snapshots still missing those values,
 * so a slow sweep does not recompute its completed symbols every retry window.
 */
const sweepPendingTrendlineSettings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly ScannerTrendlineRequest[],
  retryMs: number,
  pending: { missing: number; candidates: number },
): Promise<void> => {
  const byInterval = new Map<SnapshotInterval, Set<string>>();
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
    await enqueueTrendlineSweep(db, venue, interval, claimed);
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

interface SnapshotConditionCoverage<Request> {
  /** Requests a maintained row is still missing values for, i.e. what asks for the next sweep. */
  unready: Request[];
  /** Rows the snapshot could give a value to: those holding a series at a request's interval. */
  candidates: number;
  /** How many of those are still waiting for one. */
  pending: number;
  /** How many computed rows still lack a value because the lake holds too little history. */
  awaitingHistory: number;
  /** interval -> how many candidates hold no series there at all, so they can never match. */
  unmaintained: Map<SnapshotInterval, { missing: number; total: number }>;
}

/**
 * How far a snapshot-precomputed condition has actually reached, over the rows that can carry it.
 *
 * The distinction this exists for is between two things that look identical in a row: a value not
 * computed *yet*, and a value that can never arrive. An interval the snapshot maintains is still
 * sparse across symbols -- a stock with no native weekly series has no `1w` row -- so counting
 * progress over the daily universe reports most of the market as pending on 1W forever, and the
 * scan tells people to wait for a refresh that has already finished. `symbolsByInterval` is the
 * row set that could actually gain a value, and the counts are taken over that; the rest is
 * disclosed separately as coverage the snapshot does not have.
 *
 * Restricting `unready` the same way matters beyond the wording: it is what the sweep claim is
 * derived from, so an interval whose sparse symbols never get the marker would otherwise re-claim
 * and re-queue a full sweep every retry window, forever, for a set that is already complete.
 */
const snapshotConditionCoverage = <Request extends { timeframe: string }>(
  candidates: readonly ScannerRow[],
  requests: readonly Request[],
  symbolsByInterval: ReadonlyMap<SnapshotInterval, ReadonlySet<string>>,
  isReady: (row: ScannerRow, request: Request) => boolean,
  awaitsHistory: (row: ScannerRow) => boolean = () => false,
): SnapshotConditionCoverage<Request> => {
  const scoped = requests.flatMap((request) => {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    if (interval === undefined) return [];
    // An interval that was never read has no presence set -- and no values either, so every row
    // would look unready. Registration only returns requests on maintained intervals, whose
    // columns are always among the ones read, so this is a guard rather than a reachable path.
    return [{ request, interval, series: symbolsByInterval.get(interval) }];
  });

  const unready: Request[] = [];
  let evaluated = 0;
  let pending = 0;
  let awaitingHistory = 0;
  for (const row of candidates) {
    let maintained = false;
    let waiting = false;
    for (const { request, series } of scoped) {
      if (series !== undefined && !series.has(row.symbol)) continue;
      maintained = true;
      if (isReady(row, request)) continue;
      waiting = true;
      if (!unready.includes(request)) unready.push(request);
    }
    if (!maintained) continue;
    evaluated += 1;
    if (waiting) pending += 1;
    else if (awaitsHistory(row)) awaitingHistory += 1;
  }

  const unmaintained = new Map<SnapshotInterval, { missing: number; total: number }>();
  for (const { interval, series } of scoped) {
    if (series === undefined || unmaintained.has(interval)) continue;
    const missing = candidates.filter((row) => !series.has(row.symbol)).length;
    if (missing > 0) unmaintained.set(interval, { missing, total: candidates.length });
  }

  return { unready, candidates: evaluated, pending, awaitingHistory, unmaintained };
};

/**
 * A computed row whose VWAP value this filter reads is missing because its anchor's period opens
 * at or before the tail's first bar while the lake could still prove or extend that history: the
 * snapshot marks exactly those bars (`scannerVwapWaitKey`). The value waits on the lake, so the row
 * is incomplete rather than one the condition cannot match. A cross also reads the bar before.
 */
const awaitsListingHistory = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const ready = scannerVwapReadyColumn(filter);
  const waits = scannerVwapWaitColumns(filter);
  if (ready === null || waits === null || row.technicals?.[ready] !== 1) return false;
  if (resolveScannerIndicatorValue(row, filter) === undefined && row.technicals?.[waits.current] === 1) {
    return true;
  }
  return (
    isScannerCrossOperator(filter.operator) &&
    resolveScannerPreviousIndicatorValue(row, filter) === undefined &&
    row.technicals?.[waits.previous] === 1
  );
};

/**
 * One warning per VWAP chip that cannot match some rows the snapshot has already computed.
 *
 * Earnings on indices is its own sentence, because no amount of history would answer it. For the
 * rest, the rows counted are ready rows with no value: the timeframe's stored history cannot reach
 * the anchor's period (a Decade on 1-minute bars, a weekly read cut by its limit), or, for Earnings,
 * no release date is known for them. A row that waits on the lake's history
 * (`awaitsListingHistory`) is incomplete instead, and not counted here.
 */
const describeUnreachableVwapFilters = (
  filters: readonly ScannerFieldFilter[],
  candidates: readonly ScannerRow[],
  venue: Venue,
): string[] =>
  filters.flatMap((filter) => {
    const anchor = parseScannerVwapOptions(filter.vwapOptions)?.anchor ?? 'session';
    const timeframe = filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
    if (anchor === 'earnings' && venue === 'indices') {
      return ['VWAP anchored to Earnings is for stocks only; indices have no earnings dates.'];
    }
    const ready = scannerVwapReadyColumn(filter);
    const computed = candidates.filter((row) => ready !== null && row.technicals?.[ready] === 1);
    const unreachable = computed.filter(
      (row) =>
        resolveScannerIndicatorValue(row, filter) === undefined &&
        !awaitsListingHistory(row, filter),
    ).length;
    if (unreachable === 0) return [];
    const reason =
      anchor === 'earnings'
        ? 'no earnings date is known for them, or their stored history does not reach the latest release'
        : `their stored ${timeframe} history does not reach the start of the current ${VWAP_ANCHOR_LABELS[anchor].toLowerCase()}`;
    return [
      `VWAP ${VWAP_ANCHOR_LABELS[anchor]} ${timeframe} has no value for ${unreachable} of ${computed.length} candidates: ${reason}. The condition cannot match them.`,
    ];
  });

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
  const scanTime = options.now?.() ?? Date.now();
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
  const signal = options.signal;
  const base = await loadBaseRowsCached(db, options.venue, options.strict === true, signal);
  if (base.rows.length === 0) {
    throw new ScanUnavailableError(
      'The scanner snapshot is empty. The market-data lake has no settled candles for this venue yet.',
    );
  }
  const overlay = await overlaySessionBars(
    db,
    options.venue,
    base,
    scanTime,
    options.strict === true,
    signal,
  );
  if (overlay.barsLoading) warnings.push(SESSION_BAR_OVERLAY_LOADING_WARNING);
  const activeRows = withoutInactiveListings(overlay.rows, scanTime);

  // Completeness belongs to this exact row set. A newer queue count must not mark cached rows
  // complete while the worker is replacing their missing or older-version snapshots.
  if (base.missing > 0) {
    const message = `The scanner is rebuilding: ${activeRows.length} symbols are available and ${base.missing} are awaiting snapshots. Results are incomplete until the refresh finishes.`;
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
  const proscriptRequests = await registerScanProScriptSignals(
    db,
    options.venue,
    collectScannerProScriptSignalRequests(query.fieldFilters),
    options,
  );
  signal?.throwIfAborted();
  // Anchored VWAPs and their standard deviations are ordinary snapshot keys, but newer than the
  // bare `VWAP`: a row the version rebuild has not reached yet carries none of them. Their marker is
  // read beside them so such a row reads as "not calculated yet" rather than as a non-match.
  const vwapFilters = (query.fieldFilters ?? []).filter(
    (filter) => isScannerFieldFilterActive(filter) && scannerVwapReadyColumn(filter) !== null,
  );
  const vwapRequests = [
    ...new Map(
      vwapFilters.flatMap((filter) => {
        const column = scannerVwapReadyColumn(filter);
        const timeframe = filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
        return column === null ? [] : [[column, { column, timeframe }] as const];
      }),
    ).values(),
  ];
  const columns = [
    ...collectScannerIndicatorColumns(query.fieldFilters),
    ...collectScannerCandlestickColumns(query.fieldFilters),
    ...collectScannerMacdDivergenceRequests(query.fieldFilters).map((request) =>
      scannerMacdDivergenceColumn('macdDivergence', request.timeframe),
    ),
    ...collectPrecomputedSupertrendColumns(query.fieldFilters),
    ...collectPrecomputedVolumeLevelColumns(zoneQuery.fieldFilters, zoneSettings.served),
    ...trendlineRequests.flatMap((request) => scannerTrendlineColumns(request)),
    ...proscriptRequests.flatMap((request) => [
      scannerProScriptReadyColumn(request.indicatorId, request.sourceHash, request.timeframe),
      scannerProScriptSignalColumn('buy', request.indicatorId, request.sourceHash, request.timeframe),
      scannerProScriptSignalColumn('sell', request.indicatorId, request.sourceHash, request.timeframe),
    ]),
    ...vwapRequests.map((request) => request.column),
    ...new Set(
      vwapFilters.flatMap((filter) => {
        const waits = scannerVwapWaitColumns(filter);
        if (waits === null) return [];
        return isScannerCrossOperator(filter.operator) ? [waits.current, waits.previous] : [waits.current];
      }),
    ),
  ];
  const technicals = await loadScannerTechnicals(
    db,
    options.venue,
    columns,
    SCANNER_ALGO_VERSION,
    options.maintainedIntervals,
  );
  signal?.throwIfAborted();
  if (technicals.unsupported.length > 0) {
    const message = `The scanner snapshot does not maintain ${technicals.unsupported.join(', ')}. Choose a timeframe the snapshot covers.`;
    // A condition whose values are missing silently matches nothing, which reads as "no results"
    // rather than "not available". Strict callers refuse; interactive ones are told.
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  // Two-hour values exist only for verified US stocks. Without these checks a 2h condition on an
  // index, or on a `2h` row the refresh has not reached, would match nothing and say nothing.
  if (options.maintainedIntervals.includes('2h')) {
    if (options.venue === 'indices' && readsTwoHourValues(query.fieldFilters)) {
      const message =
        'Session-aligned 2-hour values are unavailable for indices. Choose stocks or another timeframe.';
      if (options.strict) throw new ScanUnavailableError(message);
      warnings.push(message);
    } else if (technicals.symbolsByInterval.has('2h')) {
      // Only a scan that read the `2h` rows waits on them. S/R Breaks and the trend lines refine
      // rebuilds regroup hourly lake bars per scan and are complete without them.
      const pending = await countPendingTwoHourRows(db, options.venue, SCANNER_ALGO_VERSION);
      signal?.throwIfAborted();
      if (pending > 0) {
        const message =
          `2-hour values are still being calculated for ${pending} symbol${pending === 1 ? '' : 's'}. ` +
          'Results are incomplete until the snapshot refresh finishes.';
        if (options.strict) throw new ScanUnavailableError(message);
        warnings.push(message);
      }
    }
  }

  const freshness = await selectFundamentalsFreshness(db);
  signal?.throwIfAborted();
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

  const rows = mergeTechnicals(activeRows, technicals.bySymbol);

  const candlestickFilters = (query.fieldFilters ?? []).filter(
    (filter) => filter.field === 'candlestickPattern' && isScannerFieldFilterActive(filter),
  );
  const hasUnsupportedCandlestickSession =
    options.venue === 'indices' &&
    candlestickFilters.some((filter) => filter.timeframe === '120' || filter.timeframe === '240');
  if (hasUnsupportedCandlestickSession) {
    const message =
      'Session-aligned 2-hour and 4-hour candlestick patterns are unavailable for indices. ' +
      'Choose stocks or another timeframe.';
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  // A pending candle snapshot cannot disqualify a row from another condition's readiness check.
  // Keep narrowing by patterns that have run, so known nonmatches never demand unrelated sweeps.
  const matchesKnownCandlesticks = (row: ScannerRow): boolean =>
    candlestickFilters.every(
      (filter) =>
        row.technicals?.[scannerCandlestickReadyColumn(filter.timeframe)] !== 1 ||
        matchesScannerFieldFilter(row, filter, scanTime),
    );
  // A custom window's levels reach the rows only in `enrichScannerCustomExtremes`, after the
  // coverage passes below. Judged there like any other chip, a 30-day New high or Price range chip
  // would match no row, empty every pass and leave a pending trend-line, ProScript, zone or VWAP
  // sweep unclaimed. So those passes defer extreme chips: a row narrows on one only once it
  // carries the window's levels, as the candlestick pass already does.
  const extremeFilters = (zoneQuery.fieldFilters ?? []).filter(
    (filter) => isScannerExtremeField(filter.field) && isScannerFieldFilterActive(filter),
  );
  const matchesKnownExtremes = (row: ScannerRow): boolean =>
    extremeFilters.every(
      (filter) =>
        !hasScannerExtremeLevels(row, filter) || matchesScannerFieldFilter(row, filter, scanTime),
    );
  const candlestickCoverage: RefineCoverage = {
    candidates: 0, evaluated: 0, complete: !hasUnsupportedCandlestickSession,
  };
  if (candlestickFilters.length > 0) {
    const candidateFilters = stripScannerLocalFilters(zoneQuery.fieldFilters).filter(
      (filter) => filter.field !== 'candlestickPattern',
    );
    const deferredFilters = candidateFilters.filter(
      (filter) =>
        isScannerExtremeField(filter.field) ||
        (isScannerVolumeLevelField(filter.field) &&
          scannerVolumeZoneReadyColumn(filter.volumeZoneOptions) !== null),
    );
    const candidates = filterScannerRows(
      rows,
      {
        ...zoneQuery,
        fieldFilters: candidateFilters.filter((filter) => !deferredFilters.includes(filter)),
      },
      scanTime,
    ).filter((row) =>
      deferredFilters.every((filter) => {
        if (isScannerExtremeField(filter.field)) {
          return (
            !hasScannerExtremeLevels(row, filter) ||
            matchesScannerFieldFilter(row, filter, scanTime)
          );
        }
        const ready = scannerVolumeZoneReadyColumn(filter.volumeZoneOptions);
        return (
          (ready !== null && !Number.isFinite(row.technicals?.[ready])) ||
          matchesScannerFieldFilter(row, filter, scanTime)
        );
      }),
    );
    const missing = candidates.filter((row) =>
      candlestickFilters.some(
        (filter) => row.technicals?.[scannerCandlestickReadyColumn(filter.timeframe)] !== 1,
      ),
    ).length;
    candlestickCoverage.candidates = candidates.length;
    candlestickCoverage.evaluated = candidates.length - missing;
    candlestickCoverage.complete = missing === 0 && !hasUnsupportedCandlestickSession;
    if (missing > 0 && !hasUnsupportedCandlestickSession) {
      const message = `Candlestick pattern data is unavailable for ${missing} of ${candidates.length} candidates on the selected timeframes. Results exclude those symbols and are incomplete.`;
      if (options.strict) throw new ScanUnavailableError(message);
      warnings.push(message);
    }
  }

  // Default SNR is rebuilt by the daily snapshot job, so thinly traded names and missing native
  // weekly/monthly series receive the same six levels. A rollout must disclose rows awaiting SNR.
  const defaultSnrRequests = collectScannerMultiTimeframeLevelRequests(query.fieldFilters).filter(
    (request) => request.period === Number(SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT),
  );
  // The rows every other condition already keeps. The SNR, trend-line and ProScript coverage counts
  // are all about these, so the pass runs at most once.
  //
  // A DIALLED zone geometry is excluded on top of what `stripScannerLocalFilters` removes, and only
  // a dialled one: its keys exist on no row until its own sweep lands, so it answers `undefined`
  // everywhere and would empty this set -- taking every other condition's pending count to zero
  // with it. Those counts are what claim the other sweeps, and a claim is the only thing that
  // starts one, so a single dialled zone chip would otherwise leave a freshly registered trend-line
  // geometry or ProScript study uncomputed and unmentioned until some later scan without that chip
  // happened to ask. The shipped geometry stays in the pass: its keys are on every daily row
  // already, so it narrows honestly, and leaving it means a scan carrying no dialled geometry
  // counts exactly what it counted before adjustable zones existed.
  let strippedCandidates: ScannerRow[] | undefined;
  const candidatesWithoutLocalFilters = (): ScannerRow[] =>
    (strippedCandidates ??= filterScannerRows(
      rows,
      {
        ...zoneQuery,
        fieldFilters: stripScannerLocalFilters(zoneQuery.fieldFilters).filter(
          (filter) =>
            filter.field !== 'candlestickPattern' &&
            !isScannerExtremeField(filter.field) &&
            (!isScannerVolumeLevelField(filter.field) ||
              scannerVolumeZoneReadyColumn(filter.volumeZoneOptions) === null),
        ),
      },
      scanTime,
    ).filter((row) => matchesKnownCandlesticks(row) && matchesKnownExtremes(row)));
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
  const trendline = snapshotConditionCoverage(
    trendlineRequests.length === 0 ? [] : candidatesWithoutLocalFilters(),
    trendlineRequests,
    technicals.symbolsByInterval,
    (row, request) =>
      Number.isFinite(
        row.technicals?.[scannerTrendlineReadyColumn(request.timeframe, request.options)],
      ),
  );
  // Rows without the marker are the only evidence that a set's sweep has not reached the whole
  // interval, so they are what asks for the next one. This is the self-healing half of the
  // registry: the sweep is claimed from observed state, never from the registry row being new.
  await sweepPendingTrendlineSettings(
    db,
    options.venue,
    trendline.unready,
    options.trendlineSweepRetryMs,
    { missing: trendline.pending, candidates: trendline.candidates },
  );
  signal?.throwIfAborted();
  const trendlineCoverage: RefineCoverage = {
    candidates: trendline.candidates,
    evaluated: trendline.candidates - trendline.pending,
    complete: trendline.pending === 0,
  };
  if (trendline.pending > 0) {
    const message = `Auto trend lines are being calculated for ${trendline.pending} of ${trendline.candidates} candidates. Results are incomplete until the snapshot refresh finishes.`;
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
  // Not `candidatesWithoutLocalFilters()`. `stripScannerLocalFilters` keeps the zone filters --
  // it drops only the conditions with no value on the row yet -- and a geometry whose sweep has
  // not run answers `undefined` on every row, so that pass would drop the entire universe and
  // leave nothing to count. The pending count would then be zero, no sweep would be claimed, and
  // the claim is the only thing that starts one: the geometry would stay dark forever behind an
  // empty table with no warning. Trend lines and ProScript signals reuse the shared pass because
  // their fields *are* stripped there; removing the field here is the same rule applied locally.
  //
  // Nor `snapshotConditionCoverage`: that exists to stop a sparse interval reporting a wait that
  // never ends, and it is keyed on a request's `timeframe`. A zone has none -- it is merged from
  // the daily, weekly and monthly aggregations of one daily history and written on the daily row
  // only -- so there is no sparse interval for it to correct, and inventing a timeframe to reach
  // the helper would contradict the one thing this condition's shape rests on.
  const zoneCandidates =
    zoneReadyColumns.length === 0
      ? []
      : filterScannerRows(
          rows,
          {
            ...zoneQuery,
            fieldFilters: stripScannerLocalFilters(zoneQuery.fieldFilters).filter(
              (filter) =>
                filter.field !== 'candlestickPattern' &&
                !isScannerExtremeField(filter.field) &&
                !isScannerVolumeLevelField(filter.field),
            ),
          },
          scanTime,
        ).filter((row) => matchesKnownCandlesticks(row) && matchesKnownExtremes(row));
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
  signal?.throwIfAborted();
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

  // A published study reaches a row the same way a trend line does, so it has the same two states
  // to tell apart: "this study searched here and found nothing" and "nobody has run it here yet".
  // On a study registered a moment ago every row is the second, and the ready marker is the only
  // thing that separates them -- without it a filling sweep reads as a clean "no matches".
  const proscript = snapshotConditionCoverage(
    proscriptRequests.length === 0 ? [] : candidatesWithoutLocalFilters(),
    proscriptRequests,
    technicals.symbolsByInterval,
    (row, request) =>
      row.technicals?.[
        scannerProScriptReadyColumn(request.indicatorId, request.sourceHash, request.timeframe)
      ] === 1,
  );
  await sweepPendingProScriptSignals(
    db,
    options.venue,
    proscript.unready,
    options.proscriptSweepRetryMs,
    { missing: proscript.pending, candidates: proscript.candidates },
  );
  signal?.throwIfAborted();
  const proscriptCoverage: RefineCoverage = {
    candidates: proscript.candidates,
    evaluated: proscript.candidates - proscript.pending,
    complete: proscript.pending === 0,
  };
  if (proscript.pending > 0) {
    const message = `Indicator signals are being calculated for ${proscript.pending} of ${proscript.candidates} candidates. Results are incomplete until the snapshot refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }

  // Not `candidatesWithoutLocalFilters()`, for the reason the zone pass gives: that pass keeps the
  // VWAP chips, and on a row the rebuild has not reached a chip reading a new key answers nothing,
  // so the rows still waiting would be exactly the rows it drops and the wait would read as zero.
  const vwapCandidates =
    vwapRequests.length === 0
      ? []
      : filterScannerRows(
          rows,
          {
            ...zoneQuery,
            fieldFilters: stripScannerLocalFilters(zoneQuery.fieldFilters).filter(
              (filter) =>
                filter.field !== 'candlestickPattern' &&
                !isScannerExtremeField(filter.field) &&
                scannerVwapReadyColumn(filter) === null &&
                (!isScannerVolumeLevelField(filter.field) ||
                  scannerVolumeZoneReadyColumn(filter.volumeZoneOptions) === null),
            ),
          },
          scanTime,
        ).filter((row) => matchesKnownCandlesticks(row) && matchesKnownExtremes(row));
  const vwap = snapshotConditionCoverage(
    vwapCandidates,
    vwapRequests,
    technicals.symbolsByInterval,
    (row, request) => row.technicals?.[request.column] === 1,
    (row) => vwapFilters.some((filter) => awaitsListingHistory(row, filter)),
  );
  const vwapCoverage: RefineCoverage = {
    candidates: vwap.candidates,
    evaluated: vwap.candidates - vwap.pending - vwap.awaitingHistory,
    complete: vwap.pending === 0 && vwap.awaitingHistory === 0,
  };
  if (vwap.pending > 0) {
    const message = `Anchored VWAP values are being calculated for ${vwap.pending} of ${vwap.candidates} candidates. Results are incomplete until the snapshot refresh finishes.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  if (vwap.awaitingHistory > 0) {
    const message = `Anchored VWAP values need daily history the lake does not hold yet for ${vwap.awaitingHistory} of ${vwap.candidates} candidates. Results are incomplete.`;
    if (options.strict) throw new ScanUnavailableError(message);
    warnings.push(message);
  }
  // A computed row can still hold no value: the timeframe's history cannot reach the anchor's
  // period, or no earnings date is known. That is permanent, so it is said once per chip, never
  // refused.
  warnings.push(
    ...new Set(describeUnreachableVwapFilters(vwapFilters, vwapCandidates, options.venue)),
  );

  // Sparsity is permanent, so it is disclosed rather than refused -- the same call the fundamentals
  // age makes. Strict mode exists to stop a scan answering a condition it could not *yet* evaluate;
  // throwing here would fail every weekly export for good, which is the never-ending wait this
  // whole change removes rather than a different flavour of it. Deduped by interval because both
  // conditions count the same candidate rows, so a query naming both would say it twice.
  for (const [interval, { missing, total }] of new Map([
    ...trendline.unmaintained,
    ...proscript.unmaintained,
    ...vwap.unmaintained,
  ])) {
    warnings.push(
      `The scanner snapshot does not maintain a ${interval} series for ${missing} of ${total} ` +
        'candidates, so this condition cannot match them.',
    );
  }

  // The custom-window read and the refinement below share one pending budget, so their waits
  // together stay inside the app's 20 s request timeout.
  const pendingDeadline =
    options.refinePendingAfterMs === undefined ? undefined : Date.now() + options.refinePendingAfterMs;
  const extremes = await enrichScannerCustomExtremes(db, rows, zoneQuery, {
    venue: options.venue,
    maintainedIntervals: options.maintainedIntervals,
    concurrency: options.refineConcurrency,
    signal,
    pendingAfterMs: options.refinePendingAfterMs,
  });
  if (options.strict && !extremes.coverage.complete) {
    throw new ScanUnavailableError(extremes.warnings.join(' '));
  }
  // A window a row's stored history starts inside is permanent, so it is said, never refused.
  warnings.push(...extremes.warnings, ...extremes.disclosures);

  // Conditions whose geometry the filter itself parameterizes -- slopes, S/R levels, trend lines,
  // Supertrend age, the MACD pivot divergence -- have no finite set of values to precompute, so
  // they are rebuilt here from the same lake the snapshot is built from.
  const refined = await refineScannerRows(db, extremes.rows, zoneQuery, {
    venue: options.venue,
    maintainedIntervals: options.maintainedIntervals,
    concurrency: options.refineConcurrency,
    complete: options.strict,
    maxCandidates: options.refineMaxCandidates,
    pendingAfterMs:
      pendingDeadline === undefined ? undefined : Math.max(0, pendingDeadline - Date.now()),
    snapshotTrendlineSignatures: trendlineRequests.flatMap((request) => {
      const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
      return interval === undefined ? [] : [trendlineSetKey(interval, request.options)];
    }),
  });
  warnings.push(...refined.warnings);
  signal?.throwIfAborted();

  const result = applyScannerQuery(
    refined.rows,
    unpaginated ? { ...zoneQuery, offset: 0, limit: Number.MAX_SAFE_INTEGER } : zoneQuery,
    scanTime,
  );
  if (
    collectScannerTrendlineRequests(zoneQuery.fieldFilters).length > 0 ||
    collectScannerVolumeLevelRequests(zoneQuery.fieldFilters).length > 0
  ) {
    // Refinement may drop rows on a support condition before diagnostics can count its missing keys.
    const refinedBySymbol = new Map(refined.rows.map((row) => [row.symbol, row]));
    const diagnosticRows = rows.map((row) => refinedBySymbol.get(row.symbol) ?? row);
    for (const diagnostic of buildSupportDistanceDiagnostics(
      diagnosticRows,
      zoneQuery,
      result.total,
      technicals.symbolsByInterval,
    )) {
      if (diagnostic.missingCount > 0) console.warn(JSON.stringify(diagnostic));
      else console.info(JSON.stringify(diagnostic));
    }
  }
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
      universe: activeRows.length,
      matched: result.total,
      asOf: overlay.asOf,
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
              : proscriptCoverage.candidates > 0
                ? proscriptCoverage
                : defaultSnrCoverage.candidates > 0
                  ? defaultSnrCoverage
                  : candlestickCoverage.candidates > 0
                    ? candlestickCoverage
                    : vwapCoverage.candidates > 0
                      ? vwapCoverage
                      : extremes.coverage),
        complete:
          refined.coverage.complete &&
          extremes.coverage.complete &&
          defaultSnrCoverage.complete &&
          candlestickCoverage.complete &&
          trendlineCoverage.complete &&
          volumeZoneCoverage.complete &&
          proscriptCoverage.complete &&
          vwapCoverage.complete,
      },
    },
  };
};
