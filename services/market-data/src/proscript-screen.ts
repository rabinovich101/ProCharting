import {
  PROSCRIPT_SIGNALS,
  ProScriptError,
  compileProScript,
  evaluateCompiledProScriptSignal,
  type ProScriptSignal,
} from '../../../packages/proscript/src/index.ts';
import { selectBestCoveredCandleTime, selectLatestCandlesForSymbols, type Db } from './db.ts';
import { INTERVAL_MS, type Interval } from './intervals.ts';
import type { BacktestUniverseCatalog } from './universe.ts';

export const PROSCRIPT_SCREEN_TIMEFRAMES = ['1d', '1w', '1M'] as const;
export type ProScriptScreenTimeframe = (typeof PROSCRIPT_SCREEN_TIMEFRAMES)[number];
export const PROSCRIPT_SCREEN_MAX_SYMBOLS = 3_000;
export const PROSCRIPT_SCREEN_MAX_BARS = 1_500;
export const PROSCRIPT_SCREEN_MAX_SOURCE_BYTES = 32 * 1024;
export const PROSCRIPT_SCREEN_MAX_PAGE_SIZE = 100;
const PROSCRIPT_SCREEN_BATCH_SIZE = 100;
const PROSCRIPT_SCREEN_CONCURRENCY = 4;
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;

export interface ProScriptScreenInput {
  source: string;
  signal?: ProScriptSignal;
  timeframe?: ProScriptScreenTimeframe;
  requestedBars?: number;
  symbols?: string[];
  sortBy?: string;
  direction?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}

export interface ProScriptScreenRow {
  symbol: string;
  time: number;
  matchingRuleLines: number[];
  values: Record<string, number | null>;
}

export interface ProScriptScreenResult {
  title: string;
  signal: ProScriptSignal;
  timeframe: ProScriptScreenTimeframe;
  requestedBars: number;
  asOf: number | null;
  universeSize: number;
  coverage: {
    withHistory: number;
    atAsOf: number;
    evaluated: number;
    insufficientBars: number;
    failed: number;
  };
  matched: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  sortBy: string;
  direction: 'asc' | 'desc';
  series: string[];
  rows: ProScriptScreenRow[];
}

export interface ProScriptScreenApi {
  scan(input: ProScriptScreenInput): Promise<ProScriptScreenResult>;
}

export class ProScriptScreenValidationError extends Error {}

interface ProScriptScreenOptions {
  now?: () => number;
}

const integer = (value: unknown, fallback: number, minimum: number, maximum: number): number => {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
};

const normalizeSymbols = (
  requested: readonly string[] | undefined,
  universe: BacktestUniverseCatalog,
): string[] => {
  if (
    requested !== undefined &&
    (!Array.isArray(requested) || requested.some((value) => typeof value !== 'string'))
  ) {
    throw new ProScriptScreenValidationError('symbols must be an array of US ticker strings.');
  }
  const values = requested ?? universe.symbols.map((entry) => entry.symbol);
  const symbols = Array.from(
    new Set(values.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)),
  );
  if (symbols.length === 0 || symbols.length > PROSCRIPT_SCREEN_MAX_SYMBOLS) {
    throw new ProScriptScreenValidationError(
      `symbols must contain 1 to ${PROSCRIPT_SCREEN_MAX_SYMBOLS.toLocaleString('en-US')} unique US tickers.`,
    );
  }
  const invalid = symbols.find((symbol) => !SYMBOL_PATTERN.test(symbol));
  if (invalid) throw new ProScriptScreenValidationError(`Invalid US ticker: ${invalid}.`);
  return symbols;
};

const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

const mapConcurrent = async <T, R>(
  values: readonly T[],
  concurrency: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> => {
  const results = new Array<R>(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await work(values[index]);
    }
  });
  await Promise.all(workers);
  return results;
};

const selectedRule = (signal: ProScriptSignal): { action: "enter" | "exit"; side: "long" | "short"; } => ({
  action: signal.startsWith('enter') ? ('enter' as const) : ('exit' as const),
  side: signal.endsWith('Long') ? ('long' as const) : ('short' as const),
});

const completedCandleStartCutoff = (timeframe: ProScriptScreenTimeframe, now: number): number => {
  if (timeframe !== '1M') return now - INTERVAL_MS[timeframe];
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - 1;
};

export const createProScriptScreenApi = (
  db: Db,
  universe: BacktestUniverseCatalog,
  options: ProScriptScreenOptions = {},
): ProScriptScreenApi => ({
  async scan(input): Promise<ProScriptScreenResult> {
    if (typeof input.source !== 'string' || input.source.trim().length === 0) {
      throw new ProScriptScreenValidationError('source is required.');
    }
    if (Buffer.byteLength(input.source, 'utf8') > PROSCRIPT_SCREEN_MAX_SOURCE_BYTES) {
      throw new ProScriptScreenValidationError(
        `source is limited to ${PROSCRIPT_SCREEN_MAX_SOURCE_BYTES.toLocaleString('en-US')} bytes.`,
      );
    }
    const signal = input.signal ?? 'enterLong';
    if (!(PROSCRIPT_SIGNALS as readonly string[]).includes(signal)) {
      throw new ProScriptScreenValidationError(`Unknown signal: ${String(signal)}.`);
    }
    const timeframe = input.timeframe ?? '1d';
    if (!(PROSCRIPT_SCREEN_TIMEFRAMES as readonly string[]).includes(timeframe)) {
      throw new ProScriptScreenValidationError(`Unsupported screening timeframe: ${timeframe}.`);
    }
    const symbols = normalizeSymbols(input.symbols, universe);
    const requestedBars = integer(input.requestedBars, 300, 50, PROSCRIPT_SCREEN_MAX_BARS);
    const offset = integer(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = integer(input.limit, 25, 1, PROSCRIPT_SCREEN_MAX_PAGE_SIZE);
    const direction = input.direction === 'desc' ? 'desc' : 'asc';

    let program: ReturnType<typeof compileProScript>;
    try {
      program = compileProScript(input.source);
    } catch (error) {
      if (error instanceof ProScriptError) {
        throw new ProScriptScreenValidationError(error.message);
      }
      throw error;
    }
    const rule = selectedRule(signal);
    if (
      !program.rules.some(
        (candidate) => candidate.action === rule.action && candidate.side === rule.side,
      )
    ) {
      throw new ProScriptScreenValidationError(`source does not declare an ${signal} rule.`);
    }
    const series = program.series.map((definition) => definition.name);
    const sortBy =
      typeof input.sortBy === 'string' && input.sortBy.trim() ? input.sortBy.trim() : 'symbol';
    if (!['symbol', 'open', 'high', 'low', 'close', 'volume', ...series].includes(sortBy)) {
      throw new ProScriptScreenValidationError(
        `sortBy must be symbol, OHLCV, or a declared series name. Unknown series: ${sortBy}.`,
      );
    }

    const bestCovered = await selectBestCoveredCandleTime(
      db,
      'stocks',
      symbols,
      timeframe as Interval,
      completedCandleStartCutoff(timeframe, options.now?.() ?? Date.now()),
    );
    const emptyResult = (): ProScriptScreenResult => ({
      title: program.title,
      signal,
      timeframe,
      requestedBars,
      asOf: null,
      universeSize: symbols.length,
      coverage: { withHistory: 0, atAsOf: 0, evaluated: 0, insufficientBars: 0, failed: 0 },
      matched: 0,
      offset,
      limit,
      nextOffset: null,
      sortBy,
      direction,
      series,
      rows: [],
    });
    if (!bestCovered) return emptyResult();

    const batches = chunksOf(symbols, PROSCRIPT_SCREEN_BATCH_SIZE);
    const loaded = (
      await mapConcurrent(batches, PROSCRIPT_SCREEN_CONCURRENCY, (batch) =>
        selectLatestCandlesForSymbols(
          db,
          'stocks',
          batch,
          timeframe as Interval,
          bestCovered.time,
          requestedBars,
        ),
      )
    ).flat();

    let withHistory = 0;
    let atAsOf = 0;
    let evaluated = 0;
    let insufficientBars = 0;
    let failed = 0;
    const matches: ProScriptScreenRow[] = [];
    for (const item of loaded) {
      if (item.candles.length === 0) continue;
      withHistory += 1;
      if (item.candles.at(-1)?.time !== bestCovered.time) continue;
      atAsOf += 1;
      if (item.candles.length < 2) {
        insufficientBars += 1;
        continue;
      }
      try {
        const evaluation = evaluateCompiledProScriptSignal(program, item.candles, signal);
        evaluated += 1;
        if (!evaluation.matched) continue;
        matches.push({
          symbol: item.symbol,
          time: evaluation.time,
          matchingRuleLines: evaluation.matchingRuleLines,
          values: evaluation.values,
        });
      } catch {
        failed += 1;
      }
    }

    matches.sort((left, right) => {
      if (sortBy === 'symbol') {
        const compared = left.symbol.localeCompare(right.symbol);
        return direction === 'asc' ? compared : -compared;
      }
      const leftValue = left.values[sortBy];
      const rightValue = right.values[sortBy];
      if (leftValue === rightValue) return left.symbol.localeCompare(right.symbol);
      if (leftValue === null) return 1;
      if (rightValue === null) return -1;
      const compared = leftValue - rightValue;
      return direction === 'asc' ? compared : -compared;
    });
    const rows = matches.slice(offset, offset + limit);

    return {
      title: program.title,
      signal,
      timeframe,
      requestedBars,
      asOf: bestCovered.time,
      universeSize: symbols.length,
      coverage: { withHistory, atAsOf, evaluated, insufficientBars, failed },
      matched: matches.length,
      offset,
      limit,
      nextOffset: offset + rows.length < matches.length ? offset + rows.length : null,
      sortBy,
      direction,
      series,
      rows,
    };
  },
});
