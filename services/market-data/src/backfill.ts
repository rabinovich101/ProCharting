// Backfill CLI: bulk-collects stock/index history into the lake, walking
// backwards from `--to` (default now) until the upstream is exhausted or the
// `--from` floor is reached. Resumable via public.market_ingestion_state.
//
//   npm run backfill -- --symbols=AAPL,MSFT --intervals=1d,1h --from=2015-01-01
//   npm run backfill -- --symbols=^GSPC --venue=indices --intervals=1d
//   npm run backfill -- --symbols-file=symbols/us-stocks.txt --intervals=1d

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { config } from './config.ts';
import {
  createDb,
  findRecentEmptyWindowCoveringEnd,
  getIngestionState,
  logFetchWindow,
  logIdleClientErrors,
  markSeriesUnavailable,
  updateFirstTradeTime,
  updateIngestionState,
  updateTailCursor,
  upsertCandles,
} from './db.ts';
import { INTERVALS, INTERVAL_MS, type Interval } from './intervals.ts';
import { levelContestedSessions } from './intraday-level.ts';
import { omitPreListingDays } from './pre-listing.ts';
import {
  clampStockHistoryStart,
  fetchStockCandlesForPersistence,
  getStockProviderMode,
  type StockProviderMode,
  YAHOO_SYMBOL_PATTERN,
  type StockCandleFetchResult,
} from './upstream/stocks.ts';
import {
  dedupeAndSort,
  filterValidProviderCandles,
  isVenue,
  tradingHoursForVenue,
  venueAllowsNonPositivePrices,
  venueSupportsInterval,
  type TradingHours,
  type Venue,
} from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_WINDOW_MS = 5 * 365 * DAY_MS;
// A bounded forward window cannot be truncated by Alpaca's 10k response cap.
// It also stays inside Yahoo's seven-day 1m request limit (9k minutes = 6.25d).
const TAIL_WINDOW_BARS = 9_000;
const TAIL_ONLY_INITIAL_BARS = 500;
const EMPTY_HISTORY_CACHE_MS = 30 * DAY_MS;
const UNAVAILABLE_RETRY_MS = DAY_MS;
export const PARTIAL_FAILURE_EXIT_CODE = 10;

export const getBackfillSummaryExitCode = (failedSeries: number): 0 | 10 =>
  failedSeries === 0 ? 0 : PARTIAL_FAILURE_EXIT_CODE;

export class SeriesBackfillError extends Error {}

const BACKFILL_OPTION_NAMES = new Set([
  'venue',
  'symbols',
  'symbols-file',
  'intervals',
  'from',
  'to',
  'sleep-ms',
  'max-windows',
  'tail-only',
]);

interface BackfillArgs {
  venue: Venue;
  symbols: string[];
  intervals: Interval[];
  from: number;
  to: number;
  sleepMs: number;
  maxWindows: number;
  tailOnly?: boolean;
  cacheUnsupported?: boolean;
}

const parseDateArg = (value: string, name: string): number => {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`Invalid ${name} date "${value}".`);
  return time;
};

const normalizeSymbol = (symbol: string): string => symbol.trim().toUpperCase();

const validateSymbols = (symbols: string[]): string[] => {
  const normalized = symbols.map(normalizeSymbol).filter(Boolean);
  const invalid = normalized.filter((symbol) => !YAHOO_SYMBOL_PATTERN.test(symbol));
  if (invalid.length > 0) {
    throw new Error(`Invalid symbols: ${invalid.slice(0, 5).join(', ')}.`);
  }
  return [...new Set(normalized)];
};

export const parseSymbolsFile = (text: string): string[] => {
  const symbols = validateSymbols(
    text
      .split('\n')
      .map((line) => line.replace(/#.*$/, ''))
      .filter(Boolean),
  );
  return symbols;
};

const loadSymbolsFile = (path: string): string[] => parseSymbolsFile(readFileSync(path, 'utf8'));

const parseIntegerOption = (
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
): number => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}.`);
  }
  return parsed;
};

export const parseArgs = (argv: string[]): BackfillArgs => {
  const options = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!match || !BACKFILL_OPTION_NAMES.has(match[1])) {
      throw new Error(`Unknown or malformed option: ${arg}. Expected --name=value.`);
    }
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  const venue = options.get('venue') ?? 'stocks';
  if (!isVenue(venue)) throw new Error(`Invalid --venue "${venue}".`);

  if (options.has('symbols-file') && options.has('symbols')) {
    throw new Error('Use either --symbols or --symbols-file, not both.');
  }
  const symbols = options.has('symbols-file')
    ? loadSymbolsFile(options.get('symbols-file')!)
    : validateSymbols((options.get('symbols') ?? '').split(','));
  if (symbols.length === 0)
    throw new Error('--symbols=AAPL,MSFT or --symbols-file=<path> is required.');

  const requestedIntervals = (options.get('intervals') ?? '1d')
    .split(',')
    .map((interval) => interval.trim())
    .filter(Boolean);
  const invalidIntervals = requestedIntervals.filter(
    (interval) => !(INTERVALS as readonly string[]).includes(interval),
  );
  if (invalidIntervals.length > 0) {
    throw new Error(`Invalid --intervals: ${invalidIntervals.join(', ')}.`);
  }
  const intervals = requestedIntervals as Interval[];
  if (intervals.length === 0) throw new Error('No valid --intervals given.');
  const unsupportedIntervals = intervals.filter(
    (interval) => !venueSupportsInterval(venue, interval),
  );
  if (unsupportedIntervals.length > 0) {
    throw new Error(`--venue=${venue} has no ${unsupportedIntervals.join(', ')} series.`);
  }

  const from = options.has('from') ? parseDateArg(options.get('from')!, '--from') : 0;
  const to = options.has('to') ? parseDateArg(options.get('to')!, '--to') : Date.now();
  if (from >= to) throw new Error('--from must be earlier than --to.');
  const tailOnly = options.get('tail-only') ?? '0';
  if (tailOnly !== '0' && tailOnly !== '1') {
    throw new Error('--tail-only must be 0 or 1.');
  }

  return {
    venue,
    symbols,
    intervals,
    from,
    to,
    sleepMs: parseIntegerOption(options.get('sleep-ms'), '--sleep-ms', 250, 0),
    maxWindows: parseIntegerOption(options.get('max-windows'), '--max-windows', 50, 1),
    tailOnly: tailOnly === '1',
    cacheUnsupported: !options.has('from') && !options.has('to'),
  };
};

const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms));

const formatDay = (time: number): string => new Date(time).toISOString().slice(0, 10);

export interface BackfillWindow {
  start: number;
  end: number;
}

export const planTailWindow = (
  symbol: string,
  interval: Interval,
  newestTime: number,
  from: number,
  to: number,
  now = Date.now(),
  tradingHours: TradingHours = 'regular',
): BackfillWindow | null => {
  const requestedStart = Math.max(from, newestTime - INTERVAL_MS[interval]);
  const start = clampStockHistoryStart(symbol, interval, requestedStart, now, tradingHours);
  if (start >= to) return null;

  const maxSpan = Math.min(HISTORY_WINDOW_MS, INTERVAL_MS[interval] * TAIL_WINDOW_BARS);
  return { start, end: Math.min(to, start + maxSpan) };
};

const DEFAULT_BACKFILL_DEPENDENCIES = {
  // The lake's persistence fetch: a window that reaches the live edge also takes settled SIP bars.
  // From about 00:00Z until Yahoo restates the day, Yahoo has no valid row for the session that
  // just closed, and the single-provider fetch uses SIP only for a fully settled window.
  fetchStockCandlesForPersistence,
  findRecentEmptyWindowCoveringEnd,
  getIngestionState,
  getStockProviderMode,
  logFetchWindow,
  markSeriesUnavailable,
  // Injectable so a test can pin the clock. Provider retention windows are measured
  // backwards from "now" (`clampStockHistoryStart`), so a fixture with fixed dates
  // silently changes meaning as real time passes and eventually stops exercising the
  // case it was written for.
  now: (): number => Date.now(),
  sleep,
  updateFirstTradeTime,
  updateIngestionState,
  updateTailCursor,
  upsertCandles,
};

export type BackfillDependencyOverrides = Partial<typeof DEFAULT_BACKFILL_DEPENDENCIES>;

export const backfillSeries = async (
  db: ReturnType<typeof createDb>,
  args: BackfillArgs,
  symbol: string,
  interval: Interval,
  overrides: BackfillDependencyOverrides = {},
): Promise<void> => {
  const dependencies = { ...DEFAULT_BACKFILL_DEPENDENCIES, ...overrides };
  const state = await dependencies.getIngestionState(db, args.venue, symbol, interval);
  const providerMode = dependencies.getStockProviderMode(symbol, interval);
  // The provider a tail fetch ending at `end` reports. At the live edge that is Yahoo even when
  // SIP supplied the settled bars, so the tail cursor is compared with this, not `providerMode`.
  const tailProviderMode = (end: number): StockProviderMode =>
    dependencies.getStockProviderMode(symbol, interval, end, dependencies.now());
  if (
    state.tailProvider === (args.tailOnly ? tailProviderMode(args.to) : providerMode) &&
    state.unavailableUntil !== null &&
    state.unavailableUntil > dependencies.now()
  ) {
    throw new SeriesBackfillError(
      `Series is unavailable; retry after ${new Date(state.unavailableUntil).toISOString()}.`,
    );
  }

  const fetchSeriesWindow = async (start: number, end: number): Promise<StockCandleFetchResult> => {
    let fetched: StockCandleFetchResult;
    try {
      fetched = await dependencies.fetchStockCandlesForPersistence(
        symbol,
        interval,
        start,
        end,
        10_000,
        config.fetchTimeoutMs,
        undefined,
        { allowNonPositivePrices: venueAllowsNonPositivePrices(args.venue) },
        tradingHoursForVenue(args.venue),
      );
    } catch (error) {
      throw new SeriesBackfillError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    const result = await omitPreListingDays(
      db,
      symbol,
      await levelContestedSessions(db, symbol, fetched),
    );
    return {
      ...result,
      candles: filterValidProviderCandles(result.candles, {
        venue: args.venue,
        symbol,
        interval,
        provider: result.provider,
      }),
    };
  };

  // Yahoo's listing date, recorded after the candles of the response that carried it.
  const recordFirstTradeTime = async (result: StockCandleFetchResult): Promise<void> => {
    if (result.firstTradeTime === undefined) return;
    await dependencies.updateFirstTradeTime(
      db,
      args.venue,
      symbol,
      interval,
      result.firstTradeTime,
    );
  };

  // tail_cursor is wall-clock fetch coverage, separate from the newest actual
  // candle. Empty windows can therefore advance safely, while newest_time only
  // advances across coverage known to be contiguous for the current provider.
  let total = 0;
  let sawCandles = false;
  let lastFetchProvider: StockProviderMode = providerMode;
  if (args.tailOnly && state.newestTime === null) {
    const initialSpan = Math.min(HISTORY_WINDOW_MS, INTERVAL_MS[interval] * TAIL_ONLY_INITIAL_BARS);
    const start = clampStockHistoryStart(
      symbol,
      interval,
      Math.max(args.from, args.to - initialSpan),
      dependencies.now(),
      tradingHoursForVenue(args.venue),
    );
    if (start < args.to) {
      const initialResult = await fetchSeriesWindow(start, args.to);
      lastFetchProvider = initialResult.provider;
      const hasCoverage = initialResult.coverageStart < initialResult.coverageEnd;
      const initialCandles = dedupeAndSort(initialResult.candles);
      if (initialCandles.length > 0) {
        sawCandles = true;
        total += await dependencies.upsertCandles(db, args.venue, symbol, interval, initialCandles);
        await dependencies.updateIngestionState(
          db,
          args.venue,
          symbol,
          interval,
          initialCandles[0].time,
          initialCandles[initialCandles.length - 1].time,
          initialResult.coverageStart,
          initialResult.coverageEnd,
          INTERVAL_MS[interval],
        );
        await recordFirstTradeTime(initialResult);
      }
      if (hasCoverage) {
        await dependencies.updateTailCursor(
          db,
          args.venue,
          symbol,
          interval,
          initialResult.coverageEnd,
          initialResult.provider,
          true,
        );
      }
    }
  }
  if (state.newestTime !== null && state.newestTime < args.to) {
    const sameProvider = state.tailProvider === tailProviderMode(args.to);
    const canResumeTailCursor = sameProvider && state.tailContiguous && state.tailCursor !== null;
    const coveredThrough = canResumeTailCursor
      ? Math.max(state.newestTime, state.tailCursor!)
      : state.newestTime;
    let tailWindow = planTailWindow(
      symbol,
      interval,
      coveredThrough,
      args.from,
      args.to,
      dependencies.now(),
      tradingHoursForVenue(args.venue),
    );
    // A non-contiguous cursor is provenance only. Restarting from newest_time
    // gives the provider a chance to certify the missing range on this run.
    let tailContiguous = true;
    let provenThrough = coveredThrough;

    for (let window = 0; window < args.maxWindows && tailWindow; window += 1) {
      const tailResult = await fetchSeriesWindow(tailWindow.start, tailWindow.end);
      lastFetchProvider = tailResult.provider;
      const hasCoverage = tailResult.coverageStart < tailResult.coverageEnd;
      tailContiguous =
        tailContiguous &&
        hasCoverage &&
        tailResult.coverageStart <= provenThrough + INTERVAL_MS[interval];
      const tailCandles = dedupeAndSort(tailResult.candles);
      if (tailCandles.length > 0) {
        sawCandles = true;
        total += await dependencies.upsertCandles(db, args.venue, symbol, interval, tailCandles);
        await dependencies.updateIngestionState(
          db,
          args.venue,
          symbol,
          interval,
          tailCandles[0].time,
          tailCandles[tailCandles.length - 1].time,
          tailResult.coverageStart,
          tailResult.coverageEnd,
          INTERVAL_MS[interval],
        );
        await recordFirstTradeTime(tailResult);
      }
      if (!hasCoverage) break;
      await dependencies.updateTailCursor(
        db,
        args.venue,
        symbol,
        interval,
        tailResult.coverageEnd,
        tailResult.provider,
        tailContiguous,
      );

      if (
        tailResult.provider !== tailProviderMode(tailWindow.end) ||
        tailResult.coverageEnd < tailWindow.end ||
        tailResult.coverageEnd >= args.to
      ) {
        break;
      }
      provenThrough = tailResult.coverageEnd;
      const nextStart = tailResult.coverageEnd;
      const maxSpan = Math.min(HISTORY_WINDOW_MS, INTERVAL_MS[interval] * TAIL_WINDOW_BARS);
      tailWindow = { start: nextStart, end: Math.min(args.to, nextStart + maxSpan) };
      await dependencies.sleep(args.sleepMs);
    }
  }

  if (args.tailOnly) {
    if (state.newestTime === null && !sawCandles) {
      throw new SeriesBackfillError('No candles available in the current tail window.');
    }
    console.log(`[backfill] ${args.venue}:${symbol} ${interval}: done, ${total} rows written`);
    return;
  }

  // Resume older history immediately before the stored minimum.
  let end = state.oldestTime !== null ? state.oldestTime - 1 : args.to;
  let historyExhausted = false;
  let fetchedWindows = 0;

  while (fetchedWindows < args.maxWindows) {
    if (end <= args.from) {
      historyExhausted = true;
      break;
    }

    const start = Math.max(args.from, end - HISTORY_WINDOW_MS);
    const cacheProviderExhaustion = providerMode === 'yahoo';
    if (cacheProviderExhaustion) {
      const cachedEmptyWindow = await dependencies.findRecentEmptyWindowCoveringEnd(
        db,
        args.venue,
        symbol,
        interval,
        'yahoo',
        end,
        EMPTY_HISTORY_CACHE_MS,
      );
      if (cachedEmptyWindow !== null) {
        if (cachedEmptyWindow.start <= start) {
          historyExhausted = true;
          break;
        }
        end = cachedEmptyWindow.start - 1;
        continue;
      }
    }

    fetchedWindows += 1;
    const historyResult = await fetchSeriesWindow(start, end);
    lastFetchProvider = historyResult.provider;
    const candles = dedupeAndSort(historyResult.candles);
    if (candles.length === 0) {
      const hasCoverage = historyResult.coverageStart < historyResult.coverageEnd;
      if (historyResult.provider === 'yahoo' && hasCoverage) {
        await dependencies.logFetchWindow(
          db,
          args.venue,
          symbol,
          interval,
          historyResult.provider,
          historyResult.coverageStart,
          historyResult.coverageEnd,
          0,
        );
      }
      if (hasCoverage && historyResult.coverageStart > start) {
        end = historyResult.coverageStart - 1;
        if (fetchedWindows < args.maxWindows) await dependencies.sleep(args.sleepMs);
        continue;
      }
      historyExhausted = true;
      break;
    }

    sawCandles = true;
    const upserted = await dependencies.upsertCandles(db, args.venue, symbol, interval, candles);
    await dependencies.updateIngestionState(
      db,
      args.venue,
      symbol,
      interval,
      candles[0].time,
      candles[candles.length - 1].time,
      historyResult.coverageStart,
      historyResult.coverageEnd,
      INTERVAL_MS[interval],
    );
    await recordFirstTradeTime(historyResult);
    total += upserted;
    console.log(
      `[backfill] ${args.venue}:${symbol} ${interval}: +${candles.length} bars (${formatDay(candles[0].time)} → ${formatDay(candles[candles.length - 1].time)})`,
    );

    const oldest = candles[0].time;
    if (oldest <= args.from + INTERVAL_MS[interval] || oldest >= end) break;
    end = oldest - 1;
    await dependencies.sleep(args.sleepMs);
  }

  if (historyExhausted && state.oldestTime === null && state.newestTime === null && !sawCandles) {
    if (args.cacheUnsupported) {
      await dependencies.markSeriesUnavailable(
        db,
        args.venue,
        symbol,
        interval,
        lastFetchProvider,
        dependencies.now() + UNAVAILABLE_RETRY_MS,
      );
    }
    throw new SeriesBackfillError(
      args.cacheUnsupported
        ? 'No candles available; symbol or requested range is unsupported.'
        : 'No candles available in the requested range.',
    );
  }
  console.log(`[backfill] ${args.venue}:${symbol} ${interval}: done, ${total} rows written`);
};

const main = async (): Promise<void> => {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is required.');
  }

  const args = parseArgs(process.argv.slice(2));
  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);

  const symbolSummary =
    args.symbols.length > 20
      ? `${args.symbols.length} symbols (${args.symbols.slice(0, 5).join(',')}, ...)`
      : args.symbols.join(',');
  console.log(
    `[backfill] venue=${args.venue} symbols=${symbolSummary} intervals=${args.intervals.join(',')} from=${formatDay(args.from)} to=${formatDay(args.to)}`,
  );

  let completedSeries = 0;
  let failedSeries = 0;
  try {
    // pg pools connect lazily. Validate connectivity, permissions, and every
    // required table once so a broken deployment fails before a 12k-symbol run.
    await db.query(
      `select ingestion.tail_cursor, ingestion.tail_provider,
              ingestion.tail_contiguous, ingestion.unavailable_until,
              ingestion.first_trade_time, windows.provider
         from public.market_candles
         cross join public.market_ingestion_state as ingestion
         cross join public.market_fetch_windows as windows
        limit 0`,
    );
    for (const symbol of args.symbols) {
      for (const interval of args.intervals) {
        try {
          await backfillSeries(db, args, symbol, interval);
          completedSeries += 1;
        } catch (error) {
          if (!(error instanceof SeriesBackfillError)) throw error;
          failedSeries += 1;
          console.error(
            `[backfill] ${args.venue}:${symbol} ${interval} failed:`,
            error instanceof Error ? error.message : error,
          );
        }
        await sleep(args.sleepMs);
      }
    }
  } finally {
    await db.end();
  }

  console.log(`[backfill] summary: ${completedSeries} series completed, ${failedSeries} failed`);
  process.exitCode = getBackfillSummaryExitCode(failedSeries);
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error) => {
    console.error('[backfill] fatal:', error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
