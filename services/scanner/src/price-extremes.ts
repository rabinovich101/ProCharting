import {
  collectScannerCustomExtremePeriods,
  filterScannerRows,
  hasScannerExtremeLevels,
  isScannerExtremeField,
  isScannerFieldFilterActive,
  isScannerPrecomputedExtremePeriod,
  matchesScannerFieldFilter,
  scannerExtremeColumn,
  scannerExtremePeriodOf,
  scannerExtremeWindowStart,
  stripScannerLocalFilters,
  type ScannerExtremePeriod,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';

import {
  selectDailyExtremeWindows,
  type DailyExtremeRequest,
  type Db,
  type DbQueryExecutor,
} from './db.ts';
import type { Venue } from './intervals.ts';
import { ScannerPendingError } from './multi-timeframe-levels.ts';
import type { RefineCoverage } from './refine.ts';
import { waitUnlessAborted } from './wait-unless-aborted.ts';

interface CustomExtremeOptions {
  venue: Venue;
  maintainedIntervals: readonly string[];
  concurrency: number;
  /** Stops this scan waiting on a read other scans may share; the read itself runs on. */
  signal?: AbortSignal;
  /**
   * After this long the scan answers "being calculated" (`ScannerPendingError`, HTTP 202) and the
   * read runs on into the cache, where the client's next poll finds it. Unset, the scan waits.
   */
  pendingAfterMs?: number;
}

interface CustomExtremeResult {
  rows: ScannerRow[];
  /** Why the result is incomplete. A strict scan refuses with exactly these sentences. */
  warnings: string[];
  /** Candidates that can never read a window, one sentence per window. Said, never refused. */
  disclosures: string[];
  coverage: RefineCoverage;
}

/**
 * The most custom-window queries one pool runs at once, shared by every scan on it. One connection
 * always stays free for the scan's other reads. The VM's API pool has two: a query queued inside
 * pg-pool fails after its 10 s connection timeout, while one waiting here has no timeout.
 */
const MAX_CUSTOM_QUERIES = 4;
const customQueryCapacity = (db: DbQueryExecutor): number => {
  const poolMax = (db as Partial<Pick<Db, 'options'>>).options?.max;
  return typeof poolMax === 'number' && Number.isFinite(poolMax)
    ? Math.max(1, Math.min(MAX_CUSTOM_QUERIES, poolMax - 1))
    : MAX_CUSTOM_QUERIES;
};
const querySlots = new WeakMap<DbQueryExecutor, { active: number; waiting: Array<() => void> }>();

const readCustomExtremeBatch = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
) => {
  const slots = querySlots.get(db) ?? { active: 0, waiting: [] };
  querySlots.set(db, slots);
  if (slots.active < customQueryCapacity(db)) slots.active += 1;
  else await new Promise<void>((resolve) => slots.waiting.push(resolve));
  try {
    return await selectDailyExtremeWindows(db, venue, requests);
  } finally {
    const next = slots.waiting.shift();
    if (next) next();
    else slots.active -= 1;
  }
};

export const SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS = 30_000;
/**
 * Bounds retained windows, not which candidates a scan can evaluate. Four custom periods over the
 * whole stock universe (about 24,500 rows) fit.
 */
export const SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS = 100_000;
/**
 * How long a scan that answered "being calculated" can keep its windows for the polls after it,
 * counted from each window's read: the browser's polling deadline.
 */
const HELD_FOR_POLL_MAX_AGE_MS = 5 * 60_000;
/**
 * What the lake answered for one window: its levels; `unreachable` when the stored daily history
 * starts after the window opens; null when the window is missing or incomplete, or when a
 * history-only request found the history reaching it.
 */
type WindowReading = { high: number; low: number } | 'unreachable' | null;
interface WindowEntry {
  /** When the read that produced the reading landed. */
  readAt: number;
  expiresAt: number;
  reading: WindowReading;
}
type WindowEntries = Map<string, WindowEntry>;
/** What the lake answered for one set of window requests. */
interface WindowReadings {
  /** Each symbol's levels for its complete custom windows, keyed as the rows' technicals are. */
  levels: Map<string, Record<string, number>>;
  /** Each symbol's windows that open before its stored daily history starts: never readable. */
  unreachable: Map<string, Set<ScannerExtremePeriod>>;
}
interface ExtremeCache {
  entries: WindowEntries;
  pending: Map<string, Promise<WindowEntries>>;
}
let extremeCaches = new WeakMap<DbQueryExecutor, ExtremeCache>();

/** Clears levels and pending deduplication after an operator/test reset. */
export const clearScannerCustomExtremeCache = (): void => {
  extremeCaches = new WeakMap();
};

const cacheFor = (db: DbQueryExecutor): ExtremeCache => {
  const cache = extremeCaches.get(db) ?? { entries: new Map(), pending: new Map() };
  extremeCaches.set(db, cache);
  return cache;
};

/** Drops the least recently used windows past the cache's capacity. */
const trimCache = (cache: ExtremeCache): void => {
  while (cache.entries.size > SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS) {
    const oldest = cache.entries.keys().next().value;
    if (oldest === undefined) break;
    cache.entries.delete(oldest);
  }
};

const windowKey = (
  venue: Venue,
  { symbol, period, asOf, historyOnly }: DailyExtremeRequest,
): string => JSON.stringify([venue, symbol, period, asOf, historyOnly === true]);

/**
 * Reads the windows a round of batches at a time and hands each round's readings to `onRound` as
 * it lands, so a later failure loses only the round that failed.
 */
const loadWindowReadings = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  requestedConcurrency: number,
  onRound: (readings: ReadonlyMap<string, WindowReading>) => void,
): Promise<void> => {
  // Bound each database result and the number of simultaneous range reads, never the universe.
  const batchSize = 500;
  const concurrency = Math.max(
    1,
    Math.min(customQueryCapacity(db), Math.floor(requestedConcurrency)),
  );
  for (let offset = 0; offset < requests.length; offset += batchSize * concurrency) {
    const batches: Array<readonly DailyExtremeRequest[]> = [];
    for (let worker = 0; worker < concurrency; worker += 1) {
      const start = offset + worker * batchSize;
      const batch = requests.slice(start, start + batchSize);
      if (batch.length > 0) batches.push(batch);
    }
    const settled = await Promise.allSettled(
      batches.map((batch) => readCustomExtremeBatch(db, venue, batch)),
    );
    const readings = new Map<string, WindowReading>();
    let failure: { reason: unknown } | undefined;
    settled.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        failure ??= { reason: outcome.reason };
        return;
      }
      const batch = batches[index];
      const keys = new Map(
        batch.map((request) => [
          JSON.stringify([request.symbol, request.period]),
          windowKey(venue, request),
        ]),
      );
      for (const request of batch) readings.set(windowKey(venue, request), null);
      for (const entry of outcome.value) {
        const key = keys.get(JSON.stringify([entry.symbol, entry.period]));
        if (key === undefined) continue;
        if (entry.startsInsideWindow) {
          readings.set(key, 'unreachable');
          continue;
        }
        // A precomputed window's levels come from the snapshot; the lake was asked only whether
        // the row's history reaches it.
        if (
          isScannerPrecomputedExtremePeriod(entry.period) ||
          !entry.complete ||
          entry.high === null ||
          entry.low === null ||
          !Number.isFinite(entry.high) ||
          !Number.isFinite(entry.low) ||
          entry.high <= 0 ||
          entry.low <= 0
        )
          continue;
        readings.set(key, { high: entry.high, low: entry.low });
      }
    });
    onRound(readings);
    if (failure) throw failure.reason;
  }
};

/**
 * Readings are cached per window, keyed by symbol, period and the row's snapshot time, so paging,
 * percentage edits and the polls after a "being calculated" answer reuse them. A request reads
 * only the windows it does not hold and joins reads already running for the rest, so a poll whose
 * candidates or snapshot times moved does not start the whole read again. Each round of a read is
 * cached as it lands, so a failed read keeps what it finished, and all of a read's windows stay
 * joinable until it settles: a poll during a long read waits on it instead of re-reading rounds
 * whose TTL ran out meanwhile. Timestamp keys invalidate new bars at once; the short TTL also
 * catches same-timestamp candle repairs.
 */
const cachedWindowReadings = (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  concurrency: number,
): Promise<WindowEntries> => {
  const found: WindowEntries = new Map();
  if (requests.length === 0) return Promise.resolve(found);
  const cache = cacheFor(db);
  const now = Date.now();
  const reads = new Set<Promise<WindowEntries>>();
  const missing: DailyExtremeRequest[] = [];
  for (const request of requests) {
    const key = windowKey(venue, request);
    const cached = cache.entries.get(key);
    if (cached) {
      cache.entries.delete(key);
      if (cached.expiresAt > now) {
        cache.entries.set(key, cached);
        found.set(key, cached);
        continue;
      }
    }
    const running = cache.pending.get(key);
    if (running) reads.add(running);
    else missing.push(request);
  }
  if (missing.length > 0) {
    const missingKeys = missing.map((request) => windowKey(venue, request));
    const landed: WindowEntries = new Map();
    const read: Promise<WindowEntries> = loadWindowReadings(
      db,
      venue,
      missing,
      concurrency,
      (readings) => {
        const readAt = Date.now();
        const expiresAt = readAt + SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS;
        for (const [key, reading] of readings) {
          const entry = { readAt, expiresAt, reading };
          landed.set(key, entry);
          cache.entries.delete(key);
          cache.entries.set(key, entry);
        }
        trimCache(cache);
      },
    )
      .then(() => landed)
      .finally(() => {
        for (const key of missingKeys) {
          if (cache.pending.get(key) === read) cache.pending.delete(key);
        }
      });
    for (const key of missingKeys) cache.pending.set(key, read);
    reads.add(read);
  }
  if (reads.size === 0) return Promise.resolve(found);
  return Promise.all(reads).then((results) => {
    for (const entries of results) {
      for (const [key, entry] of entries) found.set(key, entry);
    }
    return found;
  });
};

/**
 * Keeps a scan's windows together for the poll after its "being calculated" answer, once its reads
 * have settled. They can come from a cache hit and from reads that landed far apart, so without
 * this the TTL of an early part can run out before the poll arrives. No reading is held longer than
 * `HELD_FOR_POLL_MAX_AGE_MS` after its own read, and a newer reading of a window is never replaced
 * by an older one.
 */
const holdWindowsForPoll = (db: DbQueryExecutor, entries: WindowEntries): void => {
  const cache = cacheFor(db);
  const now = Date.now();
  for (const [key, entry] of entries) {
    const current = cache.entries.get(key);
    const held = current && current.readAt > entry.readAt ? current : entry;
    const expiresAt = Math.min(
      now + SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS,
      held.readAt + HELD_FOR_POLL_MAX_AGE_MS,
    );
    if (!current || current.expiresAt < expiresAt) {
      cache.entries.delete(key);
      cache.entries.set(key, { ...held, expiresAt });
    }
  }
  trimCache(cache);
};

/** Settles with `work`, or rejects with `pending()` once `afterMs` passes. `work` runs on. */
const settleOrPending = <T>(
  work: Promise<T>,
  afterMs: number,
  pending: () => Error,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(pending()), afterMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Checks every requested extreme and resolves custom windows before pagination or any
 * costly technical refinement. SQL returns only aggregated levels, so a thinly traded candidate
 * costs the same as a large cap and is never dropped to meet a history-download cap.
 *
 * A candidate whose stored daily history starts after a window it needs opens can never match, so
 * it leaves the coverage count and is disclosed instead, as the refine pass treats a symbol with no
 * series. A window missing for any other reason (stale, absent, or not computed yet) stays
 * incomplete, and a strict scan refuses it.
 */
export const enrichScannerCustomExtremes = async (
  db: DbQueryExecutor,
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  options: CustomExtremeOptions,
): Promise<CustomExtremeResult> => {
  const extremeFilters = (query.fieldFilters ?? []).filter(
    (filter) => isScannerExtremeField(filter.field) && isScannerFieldFilterActive(filter),
  );
  if (extremeFilters.length === 0) {
    return {
      rows: [...rows],
      warnings: [],
      disclosures: [],
      coverage: { candidates: 0, evaluated: 0, complete: true },
    };
  }
  const periods = collectScannerCustomExtremePeriods(extremeFilters);
  const fixedFilters = extremeFilters.filter((filter) =>
    isScannerPrecomputedExtremePeriod(scannerExtremePeriodOf(filter)),
  );
  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(query.fieldFilters).filter(
      (filter) => !isScannerExtremeField(filter.field),
    ),
  }).filter((row) =>
    // A row without the stored levels stays a candidate, so the coverage count below reports it.
    // A Price range chip needs both sides of its window.
    fixedFilters.every(
      (filter) => !hasScannerExtremeLevels(row, filter) || matchesScannerFieldFilter(row, filter),
    ),
  );
  const requests: DailyExtremeRequest[] = [];
  if (options.maintainedIntervals.includes('1d')) {
    for (const row of candidates) {
      if (
        row.venue !== options.venue ||
        (row.assetGroup !== 'stocks' && row.assetGroup !== 'indices')
      ) {
        continue;
      }
      if (row.asOf === undefined || !Number.isSafeInteger(row.asOf)) continue;
      for (const period of periods) {
        const opened = scannerExtremeWindowStart(row.asOf, period);
        if (opened !== null) requests.push({ symbol: row.symbol, period, asOf: row.asOf, opened });
      }
      // A precomputed window the snapshot left without levels: the lake says whether the row's
      // history starts inside it or the levels are still to come. `All` has no opening instant,
      // so a row without it is never asked and stays incomplete.
      const unread = fixedFilters.filter((filter) => !hasScannerExtremeLevels(row, filter));
      for (const period of new Set(unread.map(scannerExtremePeriodOf))) {
        const opened = scannerExtremeWindowStart(row.asOf, period);
        if (opened === null) continue;
        requests.push({ symbol: row.symbol, period, asOf: row.asOf, opened, historyOnly: true });
      }
    }
  }

  const read = cachedWindowReadings(db, options.venue, requests, options.concurrency);
  // Once the scan has answered "being calculated", nobody waits on the read: its failure is logged
  // here, and when it lands its windows are held together for the poll.
  const pendingAnswer = (): ScannerPendingError => {
    void read.then(
      (entries) => holdWindowsForPoll(db, entries),
      (error: unknown) =>
        console.error('[scanner] custom price-window read failed after its pending answer:', error),
    );
    return new ScannerPendingError(
      `Price high/low data (${[...new Set(requests.map(({ period }) => period))].join(', ')}) is being calculated for ${candidates.length} candidates. Retrying shortly.`,
    );
  };
  // The poll after a pending answer is served from the cache, so a request larger than the cache
  // waits for its read instead.
  const byWindow = await waitUnlessAborted(
    options.pendingAfterMs === undefined || requests.length > SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS
      ? read
      : settleOrPending(read, options.pendingAfterMs, pendingAnswer),
    options.signal,
  );
  const readings: WindowReadings = { levels: new Map(), unreachable: new Map() };
  for (const request of requests) {
    const reading = byWindow.get(windowKey(options.venue, request))?.reading;
    if (reading === 'unreachable') {
      const unreachable = readings.unreachable.get(request.symbol) ?? new Set();
      unreachable.add(request.period);
      readings.unreachable.set(request.symbol, unreachable);
    } else if (reading) {
      const technicals = readings.levels.get(request.symbol) ?? {};
      technicals[scannerExtremeColumn('high', request.period)] = reading.high;
      technicals[scannerExtremeColumn('low', request.period)] = reading.low;
      readings.levels.set(request.symbol, technicals);
    }
  }

  const windows = [...new Set(extremeFilters.map(scannerExtremePeriodOf))];
  const unreachableCounts = new Map<ScannerExtremePeriod, number>();
  let unreachableRows = 0;
  let evaluated = 0;
  const enriched = candidates.map((row) => {
    const technicals = { ...row.technicals };
    for (const period of periods) {
      delete technicals[scannerExtremeColumn('high', period)];
      delete technicals[scannerExtremeColumn('low', period)];
    }
    Object.assign(technicals, readings.levels.get(row.symbol));
    const enrichedRow = { ...row, technicals };
    // Chips are ANDed, so one window the row's history cannot reach rules the row out.
    const unreachable = windows.filter((period) =>
      readings.unreachable.get(row.symbol)?.has(period),
    );
    if (unreachable.length > 0) {
      unreachableRows += 1;
      for (const period of unreachable) {
        unreachableCounts.set(period, (unreachableCounts.get(period) ?? 0) + 1);
      }
    } else if (extremeFilters.every((filter) => hasScannerExtremeLevels(enrichedRow, filter))) {
      evaluated += 1;
    }
    return enrichedRow;
  });
  const eligible = candidates.length - unreachableRows;
  const complete = evaluated === eligible;
  const warnings = complete
    ? []
    : [
        `Price high/low data (${windows.join(', ')}) is unavailable for ${eligible - evaluated} of ${eligible} candidates because the requested daily history is missing or incomplete. Results are incomplete.`,
      ];
  const disclosures = windows.flatMap((period) => {
    const count = unreachableCounts.get(period) ?? 0;
    return count === 0
      ? []
      : [
          `The stored daily history of ${count} of ${candidates.length} candidates starts after the ${period} window opens, so these conditions cannot match them.`,
        ];
  });
  return {
    rows: enriched,
    warnings,
    disclosures,
    coverage: { candidates: eligible, evaluated, complete },
  };
};
