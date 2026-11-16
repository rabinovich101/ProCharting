import {
  collectScannerCustomExtremePeriods,
  filterScannerRows,
  hasScannerExtremeLevels,
  isScannerExtremeField,
  isScannerFieldFilterActive,
  isScannerPrecomputedExtremePeriod,
  matchesScannerFieldFilter,
  SCANNER_FROM_LISTING_KEY,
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
  type DailyExtremeResult,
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
const querySlots = new WeakMap<
  DbQueryExecutor,
  { active: number; waiting: Array<{ remaining: () => number; resume: () => void }> }
>();

/**
 * Runs one batch on the pool's custom-window slots. The batch is picked once it has its slot, so
 * it can leave out windows another read landed meanwhile; an empty batch sends no query. A freed
 * slot goes to the waiting batch whose read has the fewest windows left, and only after the read
 * that freed it has queued its next round, so a short read is not held behind each batch of a
 * long one.
 */
const readCustomExtremeBatch = async (
  db: DbQueryExecutor,
  venue: Venue,
  pickBatch: () => readonly DailyExtremeRequest[],
  remaining: () => number,
): Promise<DailyExtremeResult[]> => {
  const slots = querySlots.get(db) ?? { active: 0, waiting: [] };
  querySlots.set(db, slots);
  if (slots.active < customQueryCapacity(db)) slots.active += 1;
  else await new Promise<void>((resume) => slots.waiting.push({ remaining, resume }));
  try {
    const batch = pickBatch();
    return batch.length === 0 ? [] : await selectDailyExtremeWindows(db, venue, batch);
  } finally {
    setImmediate(() => {
      if (slots.waiting.length === 0) {
        slots.active -= 1;
        return;
      }
      let next = 0;
      for (let index = 1; index < slots.waiting.length; index += 1) {
        if (slots.waiting[index].remaining() < slots.waiting[next].remaining()) next = index;
      }
      slots.waiting.splice(next, 1)[0].resume();
    });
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
 * What the lake answered for one window: its levels; `unreachable` when the series was listed after
 * the window opens; null when the window is missing or incomplete, or when a history-only request
 * found the history reaching it.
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
  /** Each symbol's windows that open before its listing's first bar: never readable. */
  unreachable: Map<string, Set<ScannerExtremePeriod>>;
}
/** One round of a running read: the batches it sends together. */
interface ReadRound {
  state: 'queued' | 'running' | 'landed' | 'failed';
  /** The round's readings, once it lands. */
  entries: WindowEntries;
  error?: unknown;
  /** Scans waiting on the round, each called once when it lands or fails. */
  waiters: Set<() => void>;
}
interface WindowRead {
  /** Windows still pending on the read: not landed, and not taken over by a later read. */
  unlanded: number;
  /** When a scan last wanted all of it: its start, a wide join, a pending answer holding its windows. */
  wantedAt: number;
}
/**
 * A read stops at its next round once no scan waits on it and none has wanted it for this long:
 * the scans behind it stopped polling, and its rounds would only hold the query slot.
 */
const READ_UNWANTED_AFTER_MS = 30_000;
interface ExtremeCache {
  entries: WindowEntries;
  /** Windows a running read has not landed yet, and the round that will land each. */
  pending: Map<string, { read: WindowRead; round: ReadRound }>;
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

/**
 * Holds a scan's windows for the polls after its "being calculated" answer, and marks the reads
 * still landing them as wanted.
 */
const holdForPoll = (db: DbQueryExecutor, keys: readonly string[]): void => {
  const cache = cacheFor(db);
  const now = Date.now();
  const until = now + HELD_FOR_POLL_MAX_AGE_MS;
  for (const key of keys) {
    cache.holds.delete(key);
    cache.holds.set(key, until);
    const pendingWindow = cache.pending.get(key);
    if (pendingWindow) pendingWindow.read.wantedAt = now;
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

const readingOf = (result: DailyExtremeResult): WindowReading => {
  if (result.listedInsideWindow) return 'unreachable';
  // A precomputed window's levels come from the snapshot; the lake was asked only whether the
  // row's history reaches it.
  if (
    isScannerPrecomputedExtremePeriod(result.period) ||
    !result.complete ||
    result.high === null ||
    result.low === null ||
    !Number.isFinite(result.high) ||
    !Number.isFinite(result.low) ||
    result.high <= 0 ||
    result.low <= 0
  ) {
    return null;
  }
  return { high: result.high, low: result.low };
};

const wake = (round: ReadRound): void => {
  const waiters = [...round.waiters];
  round.waiters.clear();
  for (const waiter of waiters) waiter();
};

/**
 * Reads the windows a round of batches at a time. Every round is registered as pending before the
 * read starts; each lands into the cache as it completes and wakes the scans waiting on it. A
 * failure fails the round in flight and every later one, and is logged when no scan waits on them.
 * A read nobody wants any more stops before its next round.
 */
const startWindowRead = (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  requestedConcurrency: number,
  cache: ExtremeCache,
): void => {
  // Bound each database result and the number of simultaneous range reads, never the universe.
  const batchSize = 500;
  const concurrency = Math.max(
    1,
    Math.min(customQueryCapacity(db), Math.floor(requestedConcurrency)),
  );
  const registeredAt = Date.now();
  const read: WindowRead = { unlanded: 0, wantedAt: registeredAt };
  const rounds: Array<{ round: ReadRound; batches: Array<readonly DailyExtremeRequest[]> }> = [];
  for (let offset = 0; offset < requests.length; offset += batchSize * concurrency) {
    const round: ReadRound = { state: 'queued', entries: new Map(), waiters: new Set() };
    const batches: Array<readonly DailyExtremeRequest[]> = [];
    const roundEnd = Math.min(requests.length, offset + batchSize * concurrency);
    for (let start = offset; start < roundEnd; start += batchSize) {
      const batch = requests.slice(start, Math.min(start + batchSize, roundEnd));
      batches.push(batch);
      for (const request of batch) {
        const key = windowKey(venue, request);
        // A window this read takes over no longer counts toward the read that had it.
        const taken = cache.pending.get(key);
        if (taken) taken.read.unlanded -= 1;
        cache.pending.set(key, { read, round });
        read.unlanded += 1;
      }
    }
    rounds.push({ round, batches });
  }
  const release = (key: string, round: ReadRound): void => {
    if (cache.pending.get(key)?.round !== round) return;
    cache.pending.delete(key);
    read.unlanded -= 1;
  };
  const fail = (from: number, reason: unknown): boolean => {
    const failed = rounds.slice(from);
    const waited = failed.some(({ round }) => round.waiters.size > 0);
    for (const { round, batches } of failed) {
      round.state = 'failed';
      round.error = reason;
      for (const batch of batches) {
        for (const request of batch) release(windowKey(venue, request), round);
      }
      wake(round);
    }
    return waited;
  };
  void (async () => {
    for (let index = 0; index < rounds.length; index += 1) {
      const { round, batches } = rounds[index];
      if (
        index > 0 &&
        Date.now() - read.wantedAt > READ_UNWANTED_AFTER_MS &&
        rounds.slice(index).every(({ round: later }) => later.waiters.size === 0)
      ) {
        fail(index, new Error('The custom price-window read stopped: no scan wanted it any more.'));
        return;
      }
      round.state = 'running';
      // Windows another read landed after this one registered are taken as they are.
      const reused: WindowEntries = new Map();
      const pickBatch = (batch: readonly DailyExtremeRequest[]) => () =>
        batch.filter((request) => {
          const key = windowKey(venue, request);
          const landed = cache.entries.get(key);
          if (!landed || landed.readAt < registeredAt) return true;
          reused.set(key, landed);
          return false;
        });
      const settled = await Promise.allSettled(
        batches.map((batch) =>
          readCustomExtremeBatch(db, venue, pickBatch(batch), () => read.unlanded),
        ),
      );
      const readAt = Date.now();
      let failure: { reason: unknown } | undefined;
      settled.forEach((outcome, batchIndex) => {
        if (outcome.status === 'rejected') {
          failure ??= { reason: outcome.reason };
          return;
        }
        const results = new Map(
          outcome.value.map((result) => [JSON.stringify([result.symbol, result.period]), result]),
        );
        for (const request of batches[batchIndex]) {
          const key = windowKey(venue, request);
          let entry = reused.get(key);
          if (!entry) {
            const result = results.get(JSON.stringify([request.symbol, request.period]));
            entry = {
              readAt,
              expiresAt: readAt + SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS,
              reading: result ? readingOf(result) : null,
            };
            cache.entries.delete(key);
            cache.entries.set(key, entry);
          }
          round.entries.set(key, entry);
          release(key, round);
        }
      });
      trimCache(cache);
      if (failure) {
        if (!fail(index, failure.reason)) {
          console.error(
            '[scanner] custom price-window read failed with no scan waiting on it:',
            failure.reason,
          );
        }
        return;
      }
      round.state = 'landed';
      wake(round);
    }
  })();
};

interface WindowLookup {
  /** Settles with the request's readings once the rounds it waits on land. */
  readings: Promise<WindowEntries>;
  /** Stops waiting. The reads run on, and nothing of this request stays reachable from them. */
  abandon: () => void;
  /** Abandons, and settles `readings` with `reason`: the scan's client left. */
  cancel: (reason: unknown) => void;
}

/**
 * Readings are cached per window, keyed by symbol, period and the row's snapshot time, so paging,
 * percentage edits and the polls after a "being calculated" answer reuse them. A request takes what
 * has landed at once. For windows another read has not landed yet it waits on that read's rounds,
 * not on each window, when it needs at least half of what the read has left (the read's own polls,
 * or a scan as wide). A narrower scan waits only for the round in flight and reads the rest itself,
 * one batch behind that round: it never waits for the read's later rounds, and it fails with the
 * read only when that round in flight fails. Timestamp keys invalidate new bars at once; the short
 * TTL also catches same-timestamp candle repairs.
 */
const lookUpWindows = (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  concurrency: number,
): WindowLookup => {
  const found: WindowEntries = new Map();
  const cache = cacheFor(db);
  const now = Date.now();
  const joined = new Map<
    WindowRead,
    Array<{ key: string; round: ReadRound; request: DailyExtremeRequest }>
  >();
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
    const pendingWindow = cache.pending.get(key);
    if (!pendingWindow) {
      missing.push(request);
      continue;
    }
    const windows = joined.get(pendingWindow.read) ?? [];
    windows.push({ key, round: pendingWindow.round, request });
    joined.set(pendingWindow.read, windows);
  }
  const waits: Array<{ key: string; round: ReadRound }> = [];
  for (const [read, windows] of joined) {
    const wide = windows.length * 2 >= read.unlanded;
    if (wide) read.wantedAt = now;
    for (const window of windows) {
      if (wide || window.round.state === 'running') waits.push(window);
      else missing.push(window.request);
    }
  }
  if (missing.length > 0) {
    startWindowRead(db, venue, missing, concurrency, cache);
    for (const request of missing) {
      const key = windowKey(venue, request);
      const pendingWindow = cache.pending.get(key);
      if (pendingWindow) waits.push({ key, round: pendingWindow.round });
    }
  }
  const rounds = new Set(waits.map(({ round }) => round));
  const attached: Array<[ReadRound, () => void]> = [];
  const detach = (): void => {
    for (const [round, waiter] of attached) round.waiters.delete(waiter);
    attached.length = 0;
  };
  let cancelReadings = (_reason: unknown): void => {};
  const readings = new Promise<WindowEntries>((resolve, reject) => {
    cancelReadings = reject;
    const check = (): void => {
      for (const round of rounds) {
        if (round.state === 'failed') {
          detach();
          reject(round.error);
          return;
        }
      }
      for (const round of rounds) if (round.state !== 'landed') return;
      detach();
      for (const { key, round } of waits) {
        const entry = round.entries.get(key);
        if (entry) found.set(key, entry);
      }
      resolve(found);
    };
    for (const round of rounds) {
      if (round.state === 'landed' || round.state === 'failed') continue;
      round.waiters.add(check);
      attached.push([round, check]);
    }
    check();
  });
  // A cancelled lookup's readings may be read by nobody.
  readings.catch(() => undefined);
  return {
    readings,
    abandon: detach,
    cancel: (reason) => {
      detach();
      cancelReadings(reason);
    },
  };
};

/** Scans waiting on custom-window reads still running. */
export const scannerCustomExtremeWaiters = (db: DbQueryExecutor): number => {
  const cache = extremeCaches.get(db);
  if (!cache) return 0;
  let waiters = 0;
  for (const round of new Set([...cache.pending.values()].map(({ round }) => round))) {
    waiters += round.waiters.size;
  }
  return waiters;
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
 * A candidate listed after a window it needs opens can never match, so it leaves the coverage count
 * and is disclosed instead, as the refine pass treats a symbol with no series. The lake's
 * listing-inception marker is what proves the listing that young. A window missing for any other
 * reason stays incomplete, and a strict scan refuses it: stale, absent, not computed yet, or stored
 * from a later date than the listing (or with no marker to tell).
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
  // Rows whose listing predates the lake's first storable candle: All-time levels never arrive.
  const listedBeforeLake = new Set<string>();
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
      // listing is younger than it or the levels are still to come. `All` has no opening instant,
      // so the lake is never asked. A row whose listing predates the lake never gains All-time
      // levels and is disclosed; any other row without them stays incomplete.
      const unread = fixedFilters.filter((filter) => !hasScannerExtremeLevels(row, filter));
      for (const period of new Set(unread.map(scannerExtremePeriodOf))) {
        const opened = scannerExtremeWindowStart(row.asOf, period);
        if (opened === null) {
          if (period === 'All' && row.technicals?.[SCANNER_FROM_LISTING_KEY] === -1) {
            listedBeforeLake.add(row.symbol);
          }
          continue;
        }
        requests.push({ symbol: row.symbol, period, asOf: row.asOf, opened, historyOnly: true });
      }
    }
  }

  const lookup = lookUpWindows(db, options.venue, requests, options.concurrency);
  // Once the scan has answered "being calculated", it holds its windows for the polls and lets go
  // of the reads: they run on into the cache, and a failure nobody waits on is logged there.
  const pendingAnswer = (): ScannerPendingError => {
    lookup.abandon();
    holdForPoll(
      db,
      requests.map((request) => windowKey(options.venue, request)),
    );
    return new ScannerPendingError(
      `Price high/low data (${[...new Set(requests.map(({ period }) => period))].join(', ')}) is being calculated for ${candidates.length} candidates. Retrying shortly.`,
    );
  };
  // A scan whose client left neither waits on nor answers for its reads; settling the lookup also
  // stops the pending answer's timer, so its windows are not held for a poll that never comes.
  const cancel = (): void => lookup.cancel(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  let byWindow: WindowEntries;
  try {
    // The poll after a pending answer is served from the cache, so a request larger than the
    // cache waits for its read instead.
    byWindow = await waitUnlessAborted(
      options.pendingAfterMs === undefined || requests.length > SCANNER_CUSTOM_EXTREME_CACHE_WINDOWS
        ? lookup.readings
        : settleOrPending(lookup.readings, options.pendingAfterMs, pendingAnswer),
      options.signal,
    );
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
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

  for (const symbol of listedBeforeLake) {
    const unreachable = readings.unreachable.get(symbol) ?? new Set();
    unreachable.add('All');
    readings.unreachable.set(symbol, unreachable);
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
    if (count === 0) return [];
    return [
      period === 'All'
        ? `${count} of ${candidates.length} candidates listed before 1970, earlier than the lake stores, so these conditions cannot match them.`
        : `${count} of ${candidates.length} candidates listed after the ${period} window opened, so these conditions cannot match them.`,
    ];
  });
  return {
    rows: enriched,
    warnings,
    disclosures,
    coverage: { candidates: eligible, evaluated, complete },
  };
};
