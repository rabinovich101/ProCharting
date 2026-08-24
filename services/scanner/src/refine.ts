import {
  collectScannerLevelRequests,
  collectScannerMacdDivergenceRequests,
  collectScannerSlopeRequests,
  collectScannerSupertrendRequests,
  collectScannerTrendlineRequests,
  collectScannerVolumeLevelRequests,
  filterScannerRows,
  requiredDailyBars,
  requiredLevelBars,
  requiredMacdPivotDivergenceBars,
  requiredSupertrendBars,
  requiredTrendlineBars,
  requiredVolumeLevelBars,
  scannerLevelValues,
  scannerMacdPivotDivergenceValues,
  scannerSlopeValues,
  scannerSupertrendValues,
  scannerTrendlineValues,
  scannerVolumeLevelValues,
  stripScannerLocalFilters,
  type Candle,
  type ScannerIndicatorTimeframe,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';

import { selectCandleTails, type DbQueryExecutor } from './db.ts';
import { SCANNER_TIMEFRAME_TO_INTERVAL, type Interval, type Venue } from './intervals.ts';

/**
 * The conditions that cannot be precomputed into the snapshot, because their geometry is
 * parameterized by the filter itself: an average against its own past N bars, pivot and
 * volume-scored support/resistance, automatic trend lines, Supertrend age, and the MACD pivot
 * divergence. There is no finite set of values to store, so they are rebuilt per scan from candle
 * history.
 *
 * They used to be rebuilt in the Next app from a direct Alpaca request per scan. Reading the lake
 * instead removes the last third-party call from the scan path and means these conditions see the
 * same candles the chart draws, rather than a second provider's view of the same bars.
 */

export class RefineLimitError extends Error {}

/** Symbols one interactive scan waits for. Beyond this the scan is served without the condition. */
const MAX_INTERACTIVE_SYMBOLS = 600;
/** A complete export must stay bounded before it starts any history work. */
const MAX_COMPLETE_SYMBOLS = 2_000;
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.]{0,9}$/;
const VALUE_CACHE_MAX_ENTRIES = 20_000;

/**
 * Computed values keyed by the exact series they came from. These geometries are deterministic
 * functions of the candles and the request, and the candles only move at a candle close, so a
 * repeated scan -- or the next page of the same scan -- recomputes nothing.
 */
const valueCache = new Map<string, Record<string, number>>();

const readValueCache = (key: string): Record<string, number> | undefined => {
  const cached = valueCache.get(key);
  if (!cached) return undefined;
  valueCache.delete(key);
  valueCache.set(key, cached);
  return cached;
};

const writeValueCache = (key: string, values: Record<string, number>) => {
  valueCache.set(key, values);
  while (valueCache.size > VALUE_CACHE_MAX_ENTRIES) {
    const oldest = valueCache.keys().next().value;
    if (oldest === undefined) break;
    valueCache.delete(oldest);
  }
};

export const clearScannerRefineCache = () => valueCache.clear();

const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

export interface RefineOptions {
  venue: Venue;
  maintainedIntervals: readonly string[];
  concurrency: number;
  complete?: boolean;
}

export interface RefineResult {
  rows: ScannerRow[];
  warnings: string[];
}

/**
 * Attaches every locally rebuilt value a query needs to the rows that can carry it.
 *
 * Only the rows the rest of the query already keeps are resolved, most-traded first, so the cost
 * follows what the scan is about to show rather than the size of the market. Work is grouped by
 * timeframe because a series is only comparable with itself: a one-hour pivot must never read a
 * daily bar.
 */
export const refineScannerRows = async (
  db: DbQueryExecutor,
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  options: RefineOptions,
): Promise<RefineResult> => {
  const slopeRequests = collectScannerSlopeRequests(query.fieldFilters);
  const macdRequests = collectScannerMacdDivergenceRequests(query.fieldFilters);
  const levelRequests = collectScannerLevelRequests(query.fieldFilters);
  const volumeLevelRequests = collectScannerVolumeLevelRequests(query.fieldFilters);
  const trendlineRequests = collectScannerTrendlineRequests(query.fieldFilters);
  const supertrendRequests = collectScannerSupertrendRequests(query.fieldFilters);
  if (
    slopeRequests.length === 0 &&
    macdRequests.length === 0 &&
    levelRequests.length === 0 &&
    volumeLevelRequests.length === 0 &&
    trendlineRequests.length === 0 &&
    supertrendRequests.length === 0
  ) {
    return { rows: [...rows], warnings: [] };
  }

  // Narrowing by everything except these conditions first is what keeps the history read
  // proportional to the answer rather than to the universe.
  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(query.fieldFilters),
  })
    .filter((row) => row.assetGroup === 'stocks' && SYMBOL_PATTERN.test(row.symbol))
    .sort((left, right) => right.quoteVolume - left.quoteVolume);
  if (candidates.length === 0) return { rows: [], warnings: [] };

  const bars = new Map<ScannerIndicatorTimeframe, number>();
  const need = (timeframe: ScannerIndicatorTimeframe, count: number) => {
    bars.set(timeframe, Math.max(bars.get(timeframe) ?? 0, count));
  };
  // Slopes are defined on daily closes alone, which is why they carry no timeframe of their own.
  if (slopeRequests.length > 0) need('1D', requiredDailyBars(slopeRequests));
  for (const request of macdRequests) need(request.timeframe, requiredMacdPivotDivergenceBars([request]));
  for (const request of levelRequests) need(request.timeframe, requiredLevelBars([request]));
  for (const request of volumeLevelRequests) need(request.timeframe, requiredVolumeLevelBars([request]));
  for (const request of trendlineRequests) need(request.timeframe, requiredTrendlineBars([request]));
  for (const request of supertrendRequests) need(request.timeframe, requiredSupertrendBars([request]));

  const warnings: string[] = [];
  const unmaintained: string[] = [];
  const timeframes = new Map<ScannerIndicatorTimeframe, { interval: Interval; bars: number }>();
  for (const [timeframe, count] of bars) {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[timeframe];
    if (!interval || !options.maintainedIntervals.includes(interval)) {
      unmaintained.push(timeframe);
      continue;
    }
    timeframes.set(timeframe, { interval, bars: count });
  }
  if (unmaintained.length > 0) {
    const message = `The candle lake does not cover the ${unmaintained.join(', ')} timeframe, so those conditions cannot be evaluated.`;
    if (options.complete) throw new RefineLimitError(message);
    warnings.push(message);
    return { rows: [], warnings };
  }

  if (options.complete && candidates.length > MAX_COMPLETE_SYMBOLS) {
    throw new RefineLimitError(
      `This technical scan has ${candidates.length.toLocaleString('en-US')} historical-series candidates. Narrow the other filters to ${MAX_COMPLETE_SYMBOLS.toLocaleString('en-US')} stocks or fewer before exporting.`,
    );
  }

  const resolved = options.complete
    ? candidates
    : candidates.slice(0, MAX_INTERACTIVE_SYMBOLS);
  if (!options.complete && candidates.length > resolved.length) {
    warnings.push(
      `These conditions were evaluated on the ${resolved.length.toLocaleString('en-US')} most-traded candidates. Narrow the other filters to cover the rest.`,
    );
  }
  const symbols = resolved.map((row) => row.symbol);

  const series = new Map<ScannerIndicatorTimeframe, Map<string, Candle[]>>();
  for (const [timeframe, spec] of timeframes) {
    const loaded = new Map<string, Candle[]>();
    for (const batch of chunksOf(chunksOf(symbols, 100), options.concurrency)) {
      const results = await Promise.all(
        batch.map((chunk) => selectCandleTails(db, options.venue, chunk, spec.interval, spec.bars)),
      );
      for (const result of results) {
        for (const entry of result) loaded.set(entry.symbol, entry.candles);
      }
    }
    series.set(timeframe, loaded);
  }

  const output = resolved.flatMap((row): ScannerRow[] => {
    const values: Record<string, number> = {};
    for (const [timeframe] of timeframes) {
      const candles = series.get(timeframe)?.get(row.symbol);
      // A row has to carry every series its filters read, or a condition would silently pass on a
      // timeframe that never loaded.
      if (!candles || candles.length === 0) return [];
      const stamp = `${row.symbol}|${timeframe}|${candles.length}|${candles.at(-1)?.time ?? 0}`;

      const compute = (signature: string, work: () => Record<string, number>) => {
        const key = `${stamp}|${signature}`;
        const cached = readValueCache(key);
        if (cached) {
          Object.assign(values, cached);
          return;
        }
        const computed = work();
        writeValueCache(key, computed);
        Object.assign(values, computed);
      };

      if (timeframe === '1D') {
        for (const request of slopeRequests) {
          compute(`slope:${request.field}:${request.length}:${request.lookback}`, () =>
            scannerSlopeValues(
              candles.map((candle) => candle.close),
              request,
            ),
          );
        }
      }
      for (const request of levelRequests) {
        if (request.timeframe !== timeframe) continue;
        compute(`level:${request.leftBars}:${request.rightBars}`, () =>
          scannerLevelValues(
            candles.map((candle) => candle.high),
            candles.map((candle) => candle.low),
            request,
          ),
        );
      }
      for (const request of volumeLevelRequests) {
        if (request.timeframe !== timeframe) continue;
        compute('volumeLevel', () => scannerVolumeLevelValues(candles, request));
      }
      for (const request of trendlineRequests) {
        if (request.timeframe !== timeframe) continue;
        compute('trendline', () => scannerTrendlineValues(candles, request));
      }
      for (const request of supertrendRequests) {
        if (request.timeframe !== timeframe) continue;
        compute('supertrend', () => scannerSupertrendValues(candles, request));
      }
      for (const request of macdRequests) {
        if (request.timeframe !== timeframe) continue;
        compute('macdPivot', () => scannerMacdPivotDivergenceValues(candles, request));
      }
    }
    return [{ ...row, technicals: { ...row.technicals, ...values } }];
  });

  return { rows: output, warnings };
};
