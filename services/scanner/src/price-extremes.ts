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
 * How long a scan that answered "being calculated" holds its windows for the polls after it: from
 * its latest pending answer, and never past this long after a window's own read. It is the
 * browser's polling deadline.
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
  /** Windows a running read has not landed yet; each settles when its own round lands. */
  pending: Map<string, Promise<WindowEntry>>;
  /** Windows a scan answered "being calculated" for, and until when its polls may come. */
  holds: Map<string, number>;
}
let extremeCaches = new WeakMap<DbQueryExecutor, ExtremeCache>();

/** Clears levels and pending deduplication after an operator/test reset. */
export const clearScannerCustomExtremeCache = (): void => {
  extremeCaches = new WeakMap();
};

const cacheFor = (db: DbQueryExecutor): ExtremeCache => {
  const cache = extremeCaches.get(db) ?? { entries: new Map(), pending: new Map(), holds: new Map() };
  extremeCaches.set(db, cache);
  return cache;
};

/**
 * A reading is served while its TTL lasts, or, for a window a pending scan holds, until five
 * minutes after its read. The hold keeps a scan's windows from ageing out while other parts of it
 * are still read, so neither its polls nor a narrower scan read them again meanwhile.
 */
const isServable = (cache: ExtremeCache, key: string, entry: WindowEntry, now: number): boolean =>
  now < entry.expiresAt ||
  (now < (cache.holds.get(key) ?? 0) && now < entry.readAt + HELD_FOR_POLL_MAX_AGE_MS);

/** Holds a scan's windows for the polls after its "being calculated" answer. */
const holdForPoll = (db: DbQueryExecutor, keys: readonly string[]): void => {
  const cache = cacheFor(db);
  const until = Date.now() + HELD_FOR_POLL_MAX_AGE_MS;
  for (const key of keys) {
    cache.holds.delete(key);
    cache.holds.set(key, until);
  }
  while (cache.holds.size > SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS) {
    const oldest = cache.holds.keys().next().value;
    if (oldest === undefined) break;
    cache.holds.delete(oldest);
  }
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
 * percentage edits and the polls after a "being calculated" answer reuse them. Every window a read
 * starts settles on its own when its round lands, so a request takes what has landed at once, waits
 * only for the windows it still needs, and reads only those no read holds or is reading; a read's
 * failure fails only the windows it had not landed. Timestamp keys invalidate new bars at once; the
 * short TTL also catches same-timestamp candle repairs.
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
  const waits: Array<Promise<unknown>> = [];
  const missing: DailyExtremeRequest[] = [];
  for (const request of requests) {
    const key = windowKey(venue, request);
    const cached = cache.entries.get(key);
    if (cached) {
      cache.entries.delete(key);
      if (isServable(cache, key, cached, now)) {
        cache.entries.set(key, cached);
        found.set(key, cached);
        continue;
      }
    }
    const landing = cache.pending.get(key);
    if (landing) waits.push(landing.then((entry) => found.set(key, entry)));
    else missing.push(request);
  }
  if (missing.length > 0) {
    const unlanded = new Map<
      string,
      { landing: Promise<WindowEntry>; land: (entry: WindowEntry) => void; fail: (reason: unknown) => void }
    >();
    for (const request of missing) {
      const key = windowKey(venue, request);
      let land = (_entry: WindowEntry): void => {};
      let fail = (_reason: unknown): void => {};
      const landing = new Promise<WindowEntry>((resolve, reject) => {
        land = resolve;
        fail = reject;
      });
      // A window no request waits on any more must not surface as an unhandled rejection.
      landing.catch(() => undefined);
      unlanded.set(key, { landing, land, fail });
      cache.pending.set(key, landing);
      waits.push(landing.then((entry) => found.set(key, entry)));
    }
    const settle = (key: string) => {
      const window = unlanded.get(key);
      if (!window) return undefined;
      unlanded.delete(key);
      if (cache.pending.get(key) === window.landing) cache.pending.delete(key);
      return window;
    };
    void loadWindowReadings(db, venue, missing, concurrency, (readings) => {
      const readAt = Date.now();
      for (const [key, reading] of readings) {
        const entry = { readAt, expiresAt: readAt + SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS, reading };
        cache.entries.delete(key);
        cache.entries.set(key, entry);
        settle(key)?.land(entry);
      }
      trimCache(cache);
    }).catch((error: unknown) => {
      for (const key of [...unlanded.keys()]) settle(key)?.fail(error);
    });
  }
  if (waits.length === 0) return Promise.resolve(found);
  return Promise.all(waits).then(() => found);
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
  // Once the scan has answered "being calculated", its windows are held for the polls, and nobody
  // waits on its read: a failure is logged here.
  const pendingAnswer = (): ScannerPendingError => {
    holdForPoll(
      db,
      requests.map((request) => windowKey(options.venue, request)),
    );
    void read.catch((error: unknown) =>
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
