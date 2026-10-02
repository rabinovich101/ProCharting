import { createHash } from 'node:crypto';

import {
  collectScannerCustomExtremePeriods,
  filterScannerRows,
  isScannerExtremeField,
  isScannerFieldFilterActive,
  isScannerPrecomputedExtremePeriod,
  matchesScannerFieldFilter,
  resolveScannerExtremeLevel,
  scannerExtremeColumn,
  scannerExtremePeriodOf,
  scannerExtremeWindowStart,
  stripScannerLocalFilters,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';

import { selectDailyExtremeWindows, type DailyExtremeRequest, type DbQueryExecutor } from './db.ts';
import type { Venue } from './intervals.ts';
import type { RefineCoverage } from './refine.ts';
import { waitUnlessAborted } from './wait-unless-aborted.ts';

interface CustomExtremeOptions {
  venue: Venue;
  maintainedIntervals: readonly string[];
  concurrency: number;
  /** Stops this scan waiting on a read other scans may share; the read itself runs on. */
  signal?: AbortSignal;
}

interface CustomExtremeResult {
  rows: ScannerRow[];
  warnings: string[];
  coverage: RefineCoverage;
}

/** Shared across concurrent scans, leaving the default six-connection pool room for other work. */
const MAX_CUSTOM_QUERIES = 4;
const querySlots = new WeakMap<DbQueryExecutor, { active: number; waiting: Array<() => void> }>();

const readCustomExtremeBatch = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
) => {
  const slots = querySlots.get(db) ?? { active: 0, waiting: [] };
  querySlots.set(db, slots);
  if (slots.active < MAX_CUSTOM_QUERIES) slots.active += 1;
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
const MAX_CACHE_ENTRIES = 8;
const MAX_CACHE_WINDOWS = 100_000;
type ExtremeValues = Map<string, Record<string, number>>;
interface ExtremeCache {
  entries: Map<string, { expiresAt: number; windows: number; values: ExtremeValues }>;
  pending: Map<string, Promise<ExtremeValues>>;
  windows: number;
}
let extremeCaches = new WeakMap<DbQueryExecutor, ExtremeCache>();

/** Clears levels and pending deduplication after an operator/test reset. */
export const clearScannerCustomExtremeCache = (): void => {
  extremeCaches = new WeakMap();
};

const loadCustomExtremeValues = async (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  requestedConcurrency: number,
): Promise<ExtremeValues> => {
  const values: ExtremeValues = new Map();
  // Bound each database result and the number of simultaneous range reads, never the universe.
  const batchSize = 500;
  const concurrency = Math.max(1, Math.min(MAX_CUSTOM_QUERIES, Math.floor(requestedConcurrency)));
  for (let offset = 0; offset < requests.length; offset += batchSize * concurrency) {
    const batches = [];
    for (let worker = 0; worker < concurrency; worker += 1) {
      const start = offset + worker * batchSize;
      const batch = requests.slice(start, start + batchSize);
      if (batch.length > 0) batches.push(readCustomExtremeBatch(db, venue, batch));
    }
    for (const result of await Promise.all(batches)) {
      for (const entry of result) {
        if (
          !entry.complete ||
          entry.high === null ||
          entry.low === null ||
          !Number.isFinite(entry.high) ||
          !Number.isFinite(entry.low) ||
          entry.high <= 0 ||
          entry.low <= 0
        )
          continue;
        const technicals = values.get(entry.symbol) ?? {};
        technicals[scannerExtremeColumn('high', entry.period)] = entry.high;
        technicals[scannerExtremeColumn('low', entry.period)] = entry.low;
        values.set(entry.symbol, technicals);
      }
    }
  }
  return values;
};

/**
 * Paging and percentage changes share levels, including concurrent identical requests. Timestamp
 * keys invalidate new bars immediately; a short TTL also catches same-timestamp candle repairs.
 * Limits bound retained symbol/window pairs, not which candidates the scan can evaluate.
 */
const cachedCustomExtremeValues = (
  db: DbQueryExecutor,
  venue: Venue,
  requests: readonly DailyExtremeRequest[],
  concurrency: number,
): Promise<ExtremeValues> => {
  if (requests.length === 0) return Promise.resolve(new Map());
  const cache = extremeCaches.get(db) ?? { entries: new Map(), pending: new Map(), windows: 0 };
  extremeCaches.set(db, cache);
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        venue,
        requests.map(({ symbol, period, asOf }) => [symbol, period, asOf]).sort(),
      ]),
    )
    .digest('hex');
  const cached = cache.entries.get(key);
  if (cached) {
    cache.entries.delete(key);
    if (cached.expiresAt > Date.now()) {
      cache.entries.set(key, cached);
      return Promise.resolve(cached.values);
    }
    cache.windows -= cached.windows;
  }
  const existing = cache.pending.get(key);
  if (existing) return existing;
  const pending = loadCustomExtremeValues(db, venue, requests, concurrency)
    .then((values) => {
      if (requests.length <= MAX_CACHE_WINDOWS) {
        cache.entries.set(key, {
          values,
          windows: requests.length,
          expiresAt: Date.now() + SCANNER_CUSTOM_EXTREME_CACHE_TTL_MS,
        });
        cache.windows += requests.length;
        while (cache.entries.size > MAX_CACHE_ENTRIES || cache.windows > MAX_CACHE_WINDOWS) {
          const oldest = cache.entries.keys().next().value;
          if (oldest === undefined) break;
          cache.windows -= cache.entries.get(oldest)?.windows ?? 0;
          cache.entries.delete(oldest);
        }
      }
      return values;
    })
    .finally(() => cache.pending.delete(key));
  cache.pending.set(key, pending);
  return pending;
};

/**
 * Checks every requested extreme and resolves custom windows before pagination or any
 * costly technical refinement. SQL returns only aggregated levels, so a thinly traded candidate
 * costs the same as a large cap and is never dropped to meet a history-download cap.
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
    fixedFilters.every(
      (filter) =>
        !isScannerExtremeField(filter.field) ||
        resolveScannerExtremeLevel(row, filter.field, scannerExtremePeriodOf(filter)) ===
          undefined ||
        matchesScannerFieldFilter(row, filter),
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
    }
  }

  const values = await waitUnlessAborted(
    cachedCustomExtremeValues(db, options.venue, requests, options.concurrency),
    options.signal,
  );

  let evaluated = 0;
  const enriched = candidates.map((row) => {
    const technicals = { ...row.technicals };
    for (const period of periods) {
      delete technicals[scannerExtremeColumn('high', period)];
      delete technicals[scannerExtremeColumn('low', period)];
    }
    Object.assign(technicals, values.get(row.symbol));
    const enrichedRow = { ...row, technicals };
    if (
      extremeFilters.every(
        (filter) =>
          !isScannerExtremeField(filter.field) ||
          resolveScannerExtremeLevel(enrichedRow, filter.field, scannerExtremePeriodOf(filter)) !==
            undefined,
      )
    ) {
      evaluated += 1;
    }
    return enrichedRow;
  });
  const complete = evaluated === candidates.length;
  const warnings = complete
    ? []
    : [
        `Price high/low data (${[...new Set(extremeFilters.map(scannerExtremePeriodOf))].join(', ')}) is unavailable for ${candidates.length - evaluated} of ${candidates.length} candidates because the requested daily history is missing or incomplete. Results are incomplete.`,
      ];
  return {
    rows: enriched,
    warnings,
    coverage: { candidates: candidates.length, evaluated, complete },
  };
};
