import {
  MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
  MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
  MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS,
  canonicalTwoHourCandleGroups,
  isMacdFourBarDivergenceCandleFresh,
  latestMacdFourBarDivergenceValue,
  type MacdFourBarCandle,
} from '../../../packages/proscript/src/macd-four-bar-divergence.ts';
import {
  selectLatestMacdScreenCandlesForSymbols,
  selectMarketCandleRevision,
  type Db,
  type MacdScreenCandle,
  type SymbolMacdScreenSeries,
} from './db.ts';
import { settledCandleBatchEndTime } from './candle-batch-settlement.ts';
import type { Interval } from './intervals.ts';
import type { BacktestUniverseCatalog } from './universe.ts';

export const MACD_DIVERGENCE_SCREEN_SCHEMA_VERSION = 1;
export const MACD_DIVERGENCE_SCREEN_TIMEFRAMES = [
  '1',
  '5',
  '15',
  '30',
  '60',
  '120',
  '240',
  '1D',
  '1W',
  '1M',
] as const;
export type MacdDivergenceScreenTimeframe = (typeof MACD_DIVERGENCE_SCREEN_TIMEFRAMES)[number];

const SOURCE_INTERVALS: Record<MacdDivergenceScreenTimeframe, Interval> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '120': '1h',
  '240': '4h',
  '1D': '1d',
  '1W': '1w',
  '1M': '1M',
};

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_DB_CONCURRENCY = 3;
const DEFAULT_CACHE_MS = 15 * 60 * 1000;
const DEFAULT_CACHE_ENTRIES = 16;
const REVISION_RETRY_ATTEMPTS = 2;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

export interface MacdDivergenceScreenInput {
  timeframe: MacdDivergenceScreenTimeframe;
  endTime: number;
}

export type MacdDivergenceScreenValue = -1 | 0 | 1;

export interface MacdDivergenceScreenResult {
  schemaVersion: typeof MACD_DIVERGENCE_SCREEN_SCHEMA_VERSION;
  algorithmVersion: typeof MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION;
  scanComplete: true;
  timeframe: MacdDivergenceScreenTimeframe;
  historyBars: typeof MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS;
  settledEndTime: number;
  candleRevision: number;
  asOf: number | null;
  diagnosticAsOf: number | null;
  universe: {
    version: string;
    hash: string;
    total: number;
  };
  coverage: {
    withHistory: number;
    insufficientBars: number;
    stale: number;
    eligible: number;
    atAsOf: number;
    evaluated: number;
    failed: 0;
  };
  values: Array<[symbol: string, value: MacdDivergenceScreenValue]>;
}

export interface MacdDivergenceScreenApi {
  scan(input: MacdDivergenceScreenInput): Promise<MacdDivergenceScreenResult>;
}

export class MacdDivergenceScreenValidationError extends Error {}
export class MacdDivergenceScreenUnavailableError extends Error {}

type LoadMacdBatch = (
  db: Db,
  venue: 'stocks',
  symbols: readonly string[],
  interval: Interval,
  end: number,
  limit: number,
) => Promise<SymbolMacdScreenSeries[]>;

interface MacdDivergenceScreenOptions {
  now?: () => number;
  loadBatch?: LoadMacdBatch;
  readRevision?: typeof selectMarketCandleRevision;
  batchSize?: number;
  dbConcurrency?: number;
  cacheMs?: number;
  cacheEntries?: number;
}

interface EvaluatedTail {
  symbol: string;
  latestTime: number | null;
  withHistory: boolean;
  insufficientBars: boolean;
  stale: boolean;
  eligible: boolean;
  latestValue: MacdDivergenceScreenValue | null;
}

interface MacdDivergenceScreenCacheEntry {
  /** Pending work never expires; successful work receives its TTL when it settles. */
  expiresAt: number | null;
  promise: Promise<MacdDivergenceScreenResult>;
}

class CandleRevisionChangedError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const parseInput = (value: unknown, now: number): MacdDivergenceScreenInput => {
  if (!isRecord(value)) {
    throw new MacdDivergenceScreenValidationError('Expected a JSON object.');
  }
  const unknownField = Object.keys(value).find(
    (field) => field !== 'timeframe' && field !== 'endTime',
  );
  if (unknownField) {
    throw new MacdDivergenceScreenValidationError(`Unknown field: ${unknownField}.`);
  }
  if (
    typeof value.timeframe !== 'string' ||
    !(MACD_DIVERGENCE_SCREEN_TIMEFRAMES as readonly string[]).includes(value.timeframe)
  ) {
    throw new MacdDivergenceScreenValidationError(
      `Unsupported MACD divergence timeframe: ${String(value.timeframe ?? '')}.`,
    );
  }
  if (
    !Number.isSafeInteger(value.endTime) ||
    (value.endTime as number) <= 0 ||
    (value.endTime as number) > now
  ) {
    throw new MacdDivergenceScreenValidationError(
      'endTime must be a positive epoch-millisecond integer that is not in the future.',
    );
  }
  return {
    timeframe: value.timeframe as MacdDivergenceScreenTimeframe,
    endTime: value.endTime as number,
  };
};

const chunk = <Value>(values: readonly Value[], size: number): Value[][] => {
  const chunks: Value[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

const mapConcurrent = async <Value, Result>(
  values: readonly Value[],
  concurrency: number,
  work: (value: Value) => Promise<Result>,
): Promise<Result[]> => {
  const results = new Array<Result>(values.length);
  let cursor = 0;
  let failed = false;
  let failure: unknown;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (!failed && cursor < values.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await work(values[index]!);
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
  });
  await Promise.all(workers);
  if (failed) throw failure;
  return results;
};

const createExclusiveGate = () => {
  let active = false;
  const waiters: Array<() => void> = [];
  return async <Value>(work: () => Promise<Value>): Promise<Value> => {
    if (active) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    } else {
      active = true;
    }
    try {
      return await work();
    } finally {
      const next = waiters.shift();
      if (next) next();
      else active = false;
    }
  };
};

const validateCandles = (series: SymbolMacdScreenSeries) => {
  for (const candle of series.candles) {
    if (
      !Number.isSafeInteger(candle.time) ||
      candle.time <= 0 ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close) ||
      candle.high <= 0 ||
      candle.low <= 0 ||
      candle.close <= 0 ||
      candle.high < candle.close ||
      candle.low > candle.close
    ) {
      throw new Error(`Canonical MACD candles are invalid for ${series.symbol}.`);
    }
  }
};

const scannerCandles = (
  timeframe: MacdDivergenceScreenTimeframe,
  source: readonly MacdScreenCandle[],
): MacdFourBarCandle[] => {
  if (timeframe !== '120') return source.slice(-MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS);
  return canonicalTwoHourCandleGroups(source)
    .map(({ time, sources }) => ({
      time,
      high: Math.max(...sources.map((candle) => candle.high)),
      low: Math.min(...sources.map((candle) => candle.low)),
      close: sources.at(-1)!.close,
    }))
    .slice(-MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS);
};

const bestCoveredTime = (
  values: readonly EvaluatedTail[],
  eligibleOnly: boolean,
): number | null => {
  const coverage = new Map<number, number>();
  for (const value of values) {
    if (value.latestTime === null || (eligibleOnly && !value.eligible)) continue;
    coverage.set(value.latestTime, (coverage.get(value.latestTime) ?? 0) + 1);
  }
  let bestTime: number | null = null;
  let bestCoverage = 0;
  for (const [time, count] of coverage) {
    if (count > bestCoverage || (count === bestCoverage && time > (bestTime ?? 0))) {
      bestTime = time;
      bestCoverage = count;
    }
  }
  return bestTime;
};

const cacheKey = (
  universeVersion: string,
  timeframe: MacdDivergenceScreenTimeframe,
  settledEndTime: number,
  revision: number,
) =>
  [
    MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
    universeVersion,
    timeframe,
    settledEndTime,
    revision,
  ].join('|');

export const createMacdDivergenceScreenApi = (
  db: Db,
  universe: BacktestUniverseCatalog,
  options: MacdDivergenceScreenOptions = {},
): MacdDivergenceScreenApi => {
  const now = options.now ?? Date.now;
  const loadBatch = options.loadBatch ?? selectLatestMacdScreenCandlesForSymbols;
  const readRevision = options.readRevision ?? selectMarketCandleRevision;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE));
  const dbConcurrency = Math.max(
    1,
    Math.min(DEFAULT_DB_CONCURRENCY, Math.floor(options.dbConcurrency ?? DEFAULT_DB_CONCURRENCY)),
  );
  const cacheMs = Math.max(1, Math.floor(options.cacheMs ?? DEFAULT_CACHE_MS));
  const cacheEntries = Math.max(1, Math.floor(options.cacheEntries ?? DEFAULT_CACHE_ENTRIES));
  const runColdScan = createExclusiveGate();
  const cache = new Map<string, MacdDivergenceScreenCacheEntry>();
  const symbols = universe.symbols.map((entry) => entry.symbol);

  const trimCompletedCache = (): void => {
    let completed = Array.from(cache.values()).reduce(
      (count, entry) => count + Number(entry.expiresAt !== null),
      0,
    );
    for (const [key, entry] of cache) {
      if (completed <= cacheEntries) break;
      if (entry.expiresAt === null) continue;
      cache.delete(key);
      completed -= 1;
    }
  };

  const evaluateBatch = async (
    timeframe: MacdDivergenceScreenTimeframe,
    sourceInterval: Interval,
    settledEndTime: number,
    observationTime: number,
    symbolBatch: readonly string[],
  ): Promise<EvaluatedTail[]> => {
    const sourceLimit =
      timeframe === '120'
        ? MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS * 2
        : MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS;
    const loaded = await loadBatch(
      db,
      'stocks',
      symbolBatch,
      sourceInterval,
      settledEndTime,
      sourceLimit,
    );
    if (
      loaded.length !== symbolBatch.length ||
      loaded.some((series, index) => series.symbol !== symbolBatch[index])
    ) {
      throw new Error('Canonical MACD batch returned an incomplete symbol list.');
    }

    const evaluated = loaded.map((series): EvaluatedTail => {
      validateCandles(series);
      const candles = scannerCandles(timeframe, series.candles);
      const latestTime = candles.at(-1)?.time ?? null;
      const withHistory = candles.length > 0;
      const insufficientBars =
        withHistory && candles.length < MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS;
      const stale =
        !insufficientBars &&
        latestTime !== null &&
        !isMacdFourBarDivergenceCandleFresh(timeframe, latestTime, observationTime);
      const eligible = latestTime !== null && !insufficientBars && !stale;
      return {
        symbol: series.symbol,
        latestTime,
        withHistory,
        insufficientBars,
        stale,
        eligible,
        latestValue: eligible ? latestMacdFourBarDivergenceValue(candles) : null,
      };
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return evaluated;
  };

  const alignNewerBatch = async (
    timeframe: MacdDivergenceScreenTimeframe,
    sourceInterval: Interval,
    settledEndTime: number,
    asOf: number,
    symbolBatch: readonly string[],
  ): Promise<Array<[string, MacdDivergenceScreenValue]>> => {
    const sourceLimit =
      timeframe === '120'
        ? MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS * 2
        : MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS;
    const alignmentEndTime =
      timeframe === '120' ? Math.min(settledEndTime, asOf + TWO_HOURS_MS - 1) : asOf;
    const loaded = await loadBatch(
      db,
      'stocks',
      symbolBatch,
      sourceInterval,
      alignmentEndTime,
      sourceLimit,
    );
    if (
      loaded.length !== symbolBatch.length ||
      loaded.some((series, index) => series.symbol !== symbolBatch[index])
    ) {
      throw new Error('Canonical MACD alignment batch returned an incomplete symbol list.');
    }
    const values = loaded.flatMap((series): Array<[string, MacdDivergenceScreenValue]> => {
      validateCandles(series);
      const candles = scannerCandles(timeframe, series.candles);
      const finalIndex = candles.findLastIndex((candle) => candle.time === asOf);
      if (finalIndex < 0 || finalIndex + 1 < MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS) return [];
      return [[series.symbol, latestMacdFourBarDivergenceValue(candles.slice(0, finalIndex + 1))]];
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return values;
  };

  const compute = async (
    input: MacdDivergenceScreenInput,
    sourceInterval: Interval,
    settledEndTime: number,
    revision: number,
  ): Promise<MacdDivergenceScreenResult> => {
    const startingRevision = await readRevision(db, 'stocks', sourceInterval);
    if (startingRevision !== revision) {
      throw new CandleRevisionChangedError('Canonical candles changed before the MACD scan started.');
    }
    const batches = chunk(symbols, batchSize);
    const firstPass = (
      await mapConcurrent(batches, dbConcurrency, (symbolBatch) =>
        evaluateBatch(input.timeframe, sourceInterval, settledEndTime, input.endTime, symbolBatch),
      )
    ).flat();

    const diagnosticAsOf = bestCoveredTime(firstPass, false);
    const asOf = bestCoveredTime(firstPass, true);
    const valuesBySymbol = new Map<string, MacdDivergenceScreenValue>();
    if (asOf !== null) {
      for (const value of firstPass) {
        if (value.eligible && value.latestTime === asOf && value.latestValue !== null) {
          valuesBySymbol.set(value.symbol, value.latestValue);
        }
      }
      const newerSymbols = firstPass.flatMap((value) =>
        value.eligible && value.latestTime !== null && value.latestTime > asOf
          ? [value.symbol]
          : [],
      );
      const aligned = (
        await mapConcurrent(chunk(newerSymbols, batchSize), dbConcurrency, (symbolBatch) =>
          alignNewerBatch(input.timeframe, sourceInterval, settledEndTime, asOf, symbolBatch),
        )
      ).flat();
      for (const [symbol, value] of aligned) valuesBySymbol.set(symbol, value);
    }

    const finalRevision = await readRevision(db, 'stocks', sourceInterval);
    if (finalRevision !== revision) {
      throw new CandleRevisionChangedError('Canonical candles changed during the MACD scan.');
    }
    const values = symbols.flatMap((symbol): Array<[string, MacdDivergenceScreenValue]> => {
      const value = valuesBySymbol.get(symbol);
      return value === undefined ? [] : [[symbol, value]];
    });
    const atAsOf =
      asOf === null
        ? 0
        : firstPass.reduce(
            (count, value) => count + Number(value.eligible && value.latestTime === asOf),
            0,
          );

    return {
      schemaVersion: MACD_DIVERGENCE_SCREEN_SCHEMA_VERSION,
      algorithmVersion: MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
      scanComplete: true,
      timeframe: input.timeframe,
      historyBars: MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
      settledEndTime,
      candleRevision: revision,
      asOf,
      diagnosticAsOf,
      universe: {
        version: universe.version,
        hash: universe.hash,
        total: symbols.length,
      },
      coverage: {
        withHistory: firstPass.reduce((count, value) => count + Number(value.withHistory), 0),
        insufficientBars: firstPass.reduce(
          (count, value) => count + Number(value.insufficientBars),
          0,
        ),
        stale: firstPass.reduce((count, value) => count + Number(value.stale), 0),
        eligible: firstPass.reduce((count, value) => count + Number(value.eligible), 0),
        atAsOf,
        evaluated: values.length,
        failed: 0,
      },
      values,
    };
  };

  return {
    async scan(rawInput) {
      const input = parseInput(rawInput, now());
      const sourceInterval = SOURCE_INTERVALS[input.timeframe];
      const settledEndTime = settledCandleBatchEndTime(sourceInterval, input.endTime, now());

      for (let attempt = 0; attempt < REVISION_RETRY_ATTEMPTS; attempt += 1) {
        const revision = await readRevision(db, 'stocks', sourceInterval);
        const key = cacheKey(universe.version, input.timeframe, settledEndTime, revision);
        const currentTime = now();
        const cached = cache.get(key);
        let entry: MacdDivergenceScreenCacheEntry;
        if (cached && (cached.expiresAt === null || cached.expiresAt > currentTime)) {
          cache.delete(key);
          cache.set(key, cached);
          entry = cached;
        } else {
          if (cached) cache.delete(key);
          const promise = runColdScan(() =>
            compute(input, sourceInterval, settledEndTime, revision),
          );
          entry = { expiresAt: null, promise };
          cache.set(key, entry);
          void promise.then(
            () => {
              if (cache.get(key) !== entry) return;
              entry.expiresAt = now() + cacheMs;
              cache.delete(key);
              cache.set(key, entry);
              trimCompletedCache();
            },
            () => undefined,
          );
        }
        try {
          return await entry.promise;
        } catch (error) {
          if (cache.get(key) === entry) cache.delete(key);
          if (
            error instanceof CandleRevisionChangedError &&
            attempt + 1 < REVISION_RETRY_ATTEMPTS
          ) {
            continue;
          }
          if (error instanceof CandleRevisionChangedError) {
            throw new MacdDivergenceScreenUnavailableError(
              'Canonical candles are changing; retry the MACD scan shortly.',
            );
          }
          throw error;
        }
      }
      throw new MacdDivergenceScreenUnavailableError('The MACD scan could not stabilize.');
    },
  };
};
