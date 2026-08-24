import 'server-only';

import { getAlpacaHeaders } from '@/app/api/stocks/_lib';
import {
  collectScannerMacdDivergenceRequests,
  collectScannerLevelRequests,
  collectScannerSlopeRequests,
  collectScannerSupertrendRequests,
  collectScannerTrendlineRequests,
  collectScannerVolumeLevelRequests,
  filterScannerRows,
  isScannerMacdFourBarDivergenceField,
  isScannerMacdPivotDivergenceField,
  scannerMacdDivergenceColumn,
  stripScannerLocalFilters,
  type ScannerIndicatorTimeframe,
  type ScannerMacdDivergenceTimeframe,
  type ScannerQuery,
  type ScannerRow,
  type ScannerTrendlineRequest,
} from '@/lib/scanner';
import type { Candle } from '@/lib/indicators';
import {
  fetchLakeMacdDivergenceScreenResult,
  type LakeMacdDivergenceScreenValue,
} from '@/lib/market-data';
import {
  isScannerMacdCandleFresh,
  scannerMacdCanonicalStockSymbol,
} from '@/lib/scannerMacdDivergence';
import {
  requiredMacdPivotDivergenceBars,
  scannerMacdPivotDivergenceValues,
} from '@/lib/scannerMacdPivotDivergence';
import {
  requiredLevelBars,
  requiredVolumeLevelBars,
  scannerLevelValues,
  scannerVolumeLevelValues,
} from '@/lib/scannerLevels';
import { requiredSupertrendBars, scannerSupertrendValues } from '@/lib/scannerSupertrend';
import { requiredTrendlineBars, scannerTrendlineValues } from '@/lib/scannerTrendlines';
import {
  requiredDailyBars,
  scannerSlopeValues,
  SCANNER_MAX_DAILY_BARS,
} from '@/lib/scannerSlope';
import {
  ALPACA_MAX_PAGES,
  ALPACA_PAGE_BARS,
  assertScannerAlpacaPaginationComplete,
  scannerAlpacaChunkSize,
} from '@/lib/scannerBarSizing';

/**
 * Daily bars for the conditions TradingView cannot serve as a column: the slope of an average
 * against its own past, because its columns stop at `[2]`; the S/R level families, because
 * TradingView exposes neither the pivot nor volume-scored levels as scanner columns; and
 * Supertrend, whose upstream scanner columns are not populated. Every value a condition compares
 * comes out of this one store, never mixed with a TradingView column, so source skew cannot decide
 * the comparison.
 */
const ALPACA_BARS_URL = 'https://data.alpaca.markets/v2/stocks/bars';
const DAILY_BAR_CACHE_MS = 60 * 60 * 1000;
const DAILY_BAR_CACHE_MAX_SYMBOLS = 8_000;

/** What Alpaca calls each timeframe the scanner offers. */
const ALPACA_TIMEFRAMES: Record<ScannerIndicatorTimeframe, string> = {
  '1': '1Min',
  '5': '5Min',
  '15': '15Min',
  '30': '30Min',
  '60': '1Hour',
  '120': '2Hour',
  '240': '4Hour',
  '1D': '1Day',
  '1W': '1Week',
  '1M': '1Month',
};

/**
 * How much wall-clock a bar covers, used only to pick how far back to ask. Every intraday
 * figure is derived from the 6.5-hour regular session even though Alpaca also returns
 * extended-hours bars, so the window is deliberately generous: asking for more history than
 * needed costs a little bandwidth, asking for less would quietly compute a pivot off a short
 * series. Daily is 1.45 because trading days are ~5 of every 7, plus holiday slack.
 */
const CALENDAR_DAYS_PER_BAR: Record<ScannerIndicatorTimeframe, number> = {
  '1': 1.45 / 390,
  '5': 1.45 / 78,
  '15': 1.45 / 26,
  '30': 1.45 / 13,
  '60': 1.45 / 6.5,
  '120': 1.45 / 3.25,
  '240': 1.45 / 1.625,
  '1D': 1.45,
  '1W': 7.5,
  '1M': 31,
};

/** A rate limit is a "come back", so it is waited out rather than failed on. */
const ALPACA_MAX_RETRIES = 3;
const ALPACA_RETRY_BASE_MS = 1_000;
/** Symbols one scan waits for. Anything past it is warmed in the background for the next scan. */
export const SCANNER_MAX_SLOPE_SYMBOLS = 600;
/** A complete export must stay bounded before it starts any historical provider work. */
const SCANNER_MAX_COMPLETE_LOCAL_CANDIDATES = 2_000;
/** Worst-case HTTP attempts across pages, retries, and the SIP-to-IEX fallback. */
const SCANNER_MAX_COMPLETE_LOCAL_PROVIDER_REQUESTS = 240;
const ALPACA_FETCH_ATTEMPTS_PER_PAGE = ALPACA_MAX_RETRIES + 1;
const ALPACA_FEED_ATTEMPT_MULTIPLIER = 2;
/** How far a background warm walks past a truncated scan. */
const SLOPE_WARM_SYMBOLS = 2_400;
const STOCK_SYMBOL_PATTERN = /^[A-Z][A-Z0-9.]{0,9}$/;

interface CachedBars {
  expiresAt: number;
  /** Every series is index-aligned; S/R Vol consumes the full candle. */
  times: number[];
  opens: number[];
  highs: number[];
  lows: number[];
  /** Empty means the provider has no history for the symbol — cached so it is not re-asked. */
  closes: number[];
  volumes: number[];
  /**
   * How many bars the fetch that filled this entry asked for. A shorter answer than that is
   * the provider's whole history, not a partial one — Alpaca's tape starts in 2016, so a
   * monthly request can never come back with the hundreds of bars a wide pivot would like.
   * Without this the store would re-ask for those symbols on every scan and never serve them.
   */
  fetchedFor: number;
}

export class ScannerLocalSeriesLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScannerLocalSeriesLimitError';
  }
}

const barsCache = new Map<string, CachedBars>();
/** SIP is the full tape; accounts without it fall back to IEX for the rest of the process. */
let alpacaFeed: 'sip' | 'iex' = 'sip';
let warmInFlight = false;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The complete candle series a symbol contributes, index-aligned bar for bar. */
interface DailyBars {
  times: number[];
  opens: number[];
  highs: number[];
  lows: number[];
  closes: number[];
  volumes: number[];
}

interface ResolvedMacdScreenValues {
  asOf: number | null;
  values: Map<string, LakeMacdDivergenceScreenValue>;
  coverage: number;
  requested: number;
}

type FetchMacdScreen = typeof fetchLakeMacdDivergenceScreenResult;

const emptyBars = (): DailyBars => ({
  times: [],
  opens: [],
  highs: [],
  lows: [],
  closes: [],
  volumes: [],
});

/** One symbol's series at one timeframe. A 1H pivot must never read a 1D bar. */
const cacheKey = (symbol: string, timeframe: ScannerIndicatorTimeframe) => `${symbol}|${timeframe}`;

const readCachedBars = (
  symbols: readonly string[],
  bars: number,
  timeframe: ScannerIndicatorTimeframe,
): { cached: Map<string, DailyBars>; missing: string[] } => {
  const now = Date.now();
  const cached = new Map<string, DailyBars>();
  const missing: string[] = [];
  for (const symbol of symbols) {
    const entry = barsCache.get(cacheKey(symbol, timeframe));
    const complete =
      entry !== undefined &&
      (entry.closes.length === 0 || entry.closes.length >= bars || entry.fetchedFor >= bars);
    if (entry && entry.expiresAt > now && complete) {
      cached.set(symbol, {
        times: entry.times,
        opens: entry.opens,
        highs: entry.highs,
        lows: entry.lows,
        closes: entry.closes,
        volumes: entry.volumes,
      });
      continue;
    }
    missing.push(symbol);
  }
  return { cached, missing };
};

const writeCachedBars = (
  symbol: string,
  timeframe: ScannerIndicatorTimeframe,
  bars: DailyBars,
  fetchedFor: number,
) => {
  const key = cacheKey(symbol, timeframe);
  barsCache.delete(key);
  barsCache.set(key, { expiresAt: Date.now() + DAILY_BAR_CACHE_MS, fetchedFor, ...bars });
  while (barsCache.size > DAILY_BAR_CACHE_MAX_SYMBOLS) {
    const oldest = barsCache.keys().next().value;
    if (!oldest) break;
    barsCache.delete(oldest);
  }
};

const parseAlpacaBars = (
  payload: unknown,
): { bars: Map<string, DailyBars>; nextPageToken: string | null } => {
  const parsed = new Map<string, DailyBars>();
  if (!isRecord(payload)) return { bars: parsed, nextPageToken: null };
  const nextPageToken =
    typeof payload.next_page_token === 'string' ? payload.next_page_token : null;
  if (!isRecord(payload.bars)) return { bars: parsed, nextPageToken };

  for (const [symbol, bars] of Object.entries(payload.bars)) {
    if (!Array.isArray(bars)) continue;
    const values = emptyBars();
    for (const bar of bars) {
      if (!isRecord(bar)) continue;
      const time = typeof bar.t === 'number' ? bar.t : Date.parse(String(bar.t ?? ''));
      const open = Number(bar.o);
      const high = Number(bar.h);
      const low = Number(bar.l);
      const close = Number(bar.c);
      const volume = Number(bar.v);
      // A bar missing any leg is dropped whole, so every local calculation sees aligned candles.
      if (
        !Number.isFinite(time) ||
        !(open > 0) ||
        !(high > 0) ||
        !(low > 0) ||
        !(close > 0) ||
        !Number.isFinite(volume) ||
        volume < 0
      )
        continue;
      values.times.push(time);
      values.opens.push(open);
      values.highs.push(high);
      values.lows.push(low);
      values.closes.push(close);
      values.volumes.push(volume);
    }
    if (values.closes.length > 0) parsed.set(symbol.toUpperCase(), values);
  }
  return { bars: parsed, nextPageToken };
};

const abortReason = (signal: AbortSignal) =>
  signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Export cancelled.', 'AbortError');

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    }, ms);
    const handleAbort = () => {
      clearTimeout(timeout);
      reject(abortReason(signal!));
    };
    signal?.addEventListener('abort', handleAbort, { once: true });
  });

/**
 * One request, retried when Alpaca says to come back later. Asking for several timeframes in
 * a scan multiplies the requests, and a rate limit is a "wait", not a "no" — spending a few
 * seconds here is far better than losing the condition for the whole scan.
 */
const fetchWithBackoff = async (
  url: URL,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> => {
  let wait = ALPACA_RETRY_BASE_MS;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, { headers, cache: 'no-store', signal });
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= ALPACA_MAX_RETRIES) return response;
    // Alpaca sends Retry-After on some limits; where it does, it knows better than we do.
    const retryAfter = Number(response.headers.get('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1_000 : wait, signal);
    wait *= 2;
  }
};

/** One Alpaca request per chunk, following its pages until the chunk is complete. */
const fetchAlpacaBars = async (
  symbols: readonly string[],
  bars: number,
  timeframe: ScannerIndicatorTimeframe,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Map<string, DailyBars>> => {
  const fetched = new Map<string, DailyBars>();
  const start = new Date(
    Date.now() -
      (Math.ceil(bars * CALENDAR_DAYS_PER_BAR[timeframe]) + 7) * 24 * 60 * 60 * 1000,
  ).toISOString();
  let nextPageToken: string | null = null;

  for (let page = 0; page < ALPACA_MAX_PAGES; page += 1) {
    signal?.throwIfAborted();
    const url = new URL(ALPACA_BARS_URL);
    url.searchParams.set('symbols', symbols.join(','));
    url.searchParams.set('timeframe', ALPACA_TIMEFRAMES[timeframe]);
    // Split-adjusted only: this is what TradingView's own SMA/EMA columns are built on.
    url.searchParams.set('adjustment', 'split');
    url.searchParams.set('feed', alpacaFeed);
    url.searchParams.set('limit', String(ALPACA_PAGE_BARS));
    url.searchParams.set('start', start);
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);

    const response = await fetchWithBackoff(url, headers, signal);
    if (!response.ok) {
      if (response.status === 403 && alpacaFeed === 'sip') {
        alpacaFeed = 'iex';
        return fetchAlpacaBars(symbols, bars, timeframe, headers, signal);
      }
      throw new Error(`Alpaca bars returned HTTP ${response.status}.`);
    }
    const parsed = parseAlpacaBars((await response.json()) as unknown);
    for (const [symbol, values] of parsed.bars) {
      const existing = fetched.get(symbol) ?? emptyBars();
      existing.times.push(...values.times);
      existing.opens.push(...values.opens);
      existing.highs.push(...values.highs);
      existing.lows.push(...values.lows);
      existing.closes.push(...values.closes);
      existing.volumes.push(...values.volumes);
      fetched.set(symbol, existing);
    }
    nextPageToken = parsed.nextPageToken;
    if (!nextPageToken) break;
  }

  assertScannerAlpacaPaginationComplete(nextPageToken);

  return fetched;
};

const chunk = <Value>(values: readonly Value[], size: number): Value[][] => {
  const chunks: Value[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

/**
 * Fetches the symbols that are not cached yet and caches everything it learns, including the
 * symbols the provider has no history for. A chunk the provider refuses simply goes unfilled
 * and is retried by a later scan; only a total failure is raised.
 */
const loadBars = async (
  symbols: readonly string[],
  bars: number,
  timeframe: ScannerIndicatorTimeframe,
  concurrency: number,
  signal?: AbortSignal,
): Promise<void> => {
  const headers = getAlpacaHeaders();
  if (!headers) throw new Error('These conditions need Alpaca credentials for historical bars.');
  const chunkSize = scannerAlpacaChunkSize(bars, timeframe);
  const chunks = chunk(symbols, chunkSize);
  let unresolved = 0;
  let lastFailure: unknown = null;

  for (const batch of chunk(chunks, concurrency)) {
    signal?.throwIfAborted();
    const results = await Promise.allSettled(
      batch.map((symbolChunk) => fetchAlpacaBars(symbolChunk, bars, timeframe, headers, signal)),
    );
    batch.forEach((symbolChunk, index) => {
      const result = results[index]!;
      // A chunk that never answered is left out of the cache entirely: writing its symbols as
      // empty would cache "this symbol has no history" and keep them out of the next scan too.
      if (result.status === 'rejected') {
        unresolved += symbolChunk.length;
        lastFailure = result.reason;
        return;
      }
      for (const symbol of symbolChunk) {
        const values = result.value.get(symbol) ?? emptyBars();
        writeCachedBars(
          symbol,
          timeframe,
          {
            times: values.times.slice(-SCANNER_MAX_DAILY_BARS),
            opens: values.opens.slice(-SCANNER_MAX_DAILY_BARS),
            highs: values.highs.slice(-SCANNER_MAX_DAILY_BARS),
            lows: values.lows.slice(-SCANNER_MAX_DAILY_BARS),
            closes: values.closes.slice(-SCANNER_MAX_DAILY_BARS),
            volumes: values.volumes.slice(-SCANNER_MAX_DAILY_BARS),
          },
          bars,
        );
      }
    });
  }

  // Nothing at all came back — that is an outage to report, not a thin scan to serve quietly.
  if (unresolved === symbols.length && symbols.length > 0) {
    throw lastFailure instanceof Error
      ? lastFailure
      : new Error('Alpaca bars are temporarily unavailable.');
  }
};

/** Keeps filling the cache after a truncated scan, so the next one covers more. */
const warmBars = (
  symbols: readonly string[],
  bars: number,
  timeframe: ScannerIndicatorTimeframe,
) => {
  if (warmInFlight || symbols.length === 0) return;
  warmInFlight = true;
  void loadBars(symbols.slice(0, SLOPE_WARM_SYMBOLS), bars, timeframe, 2)
    .catch(() => {
      // A warm is best effort: the next scan simply covers whatever did land.
    })
    .finally(() => {
      warmInFlight = false;
    });
};

const toCandles = (bars: DailyBars): Candle[] =>
  bars.closes.map((close, index) => ({
    time: bars.times[index]!,
    open: bars.opens[index]!,
    high: bars.highs[index]!,
    low: bars.lows[index]!,
    close,
    volume: bars.volumes[index]!,
  }));

const resolveMacdScreenValues = async (
  symbols: readonly string[],
  timeframe: ScannerMacdDivergenceTimeframe,
  complete: boolean,
  endTime: number,
  fetchScreen: FetchMacdScreen,
  signal?: AbortSignal,
): Promise<ResolvedMacdScreenValues> => {
  signal?.throwIfAborted();
  const result = await fetchScreen({ timeframe, endTime, signal });
  if (!result) throw new Error('Canonical MACD screening is temporarily unavailable.');
  if (result.asOf !== null && !isScannerMacdCandleFresh(timeframe, result.asOf, endTime)) {
    throw new Error('Canonical MACD screening returned a stale candle.');
  }

  const serviceValues = new Map(result.values);
  const values = new Map<string, LakeMacdDivergenceScreenValue>();
  for (const symbol of symbols) {
    const value = serviceValues.get(symbol);
    if (value !== undefined) values.set(symbol, value);
  }
  if (complete && values.size !== symbols.length) {
    throw new Error(
      `Canonical MACD candles are temporarily unavailable for ${(symbols.length - values.size).toLocaleString('en-US')} scanner symbols.`,
    );
  }

  return {
    asOf: result.asOf ?? result.diagnosticAsOf,
    values,
    coverage: values.size,
    requested: symbols.length,
  };
};

/**
 * Trend-line detection enumerates every pair of up to forty anchors per side and validates each
 * survivor bar by bar, which is orders of magnitude more work than a pivot or volume-level scan.
 * The scanner pages a hundred rows at a time and re-runs the whole query for each page, so the
 * result is memoized against the exact series it was computed from: same symbol, timeframe, bar
 * count and last bar means the same lines. The bar store expires an hour ahead of this, so a
 * stale entry cannot outlive the candles behind it.
 */
const TRENDLINE_CACHE_MAX_ENTRIES = 8_000;
const trendlineCache = new Map<string, Record<string, number>>();

const memoizedTrendlineValues = (
  symbol: string,
  bars: DailyBars,
  request: ScannerTrendlineRequest,
): Record<string, number> => {
  const key = `${symbol}|${request.timeframe}|${bars.closes.length}|${
    bars.times[bars.times.length - 1] ?? 0
  }`;
  const cached = trendlineCache.get(key);
  if (cached) {
    trendlineCache.delete(key);
    trendlineCache.set(key, cached);
    return cached;
  }

  const values = scannerTrendlineValues(toCandles(bars), request);
  trendlineCache.set(key, values);
  while (trendlineCache.size > TRENDLINE_CACHE_MAX_ENTRIES) {
    const oldest = trendlineCache.keys().next().value;
    if (!oldest) break;
    trendlineCache.delete(oldest);
  }
  return values;
};

/**
 * Attaches every locally rebuilt value a query needs — slopes, S/R levels, or both — to the
 * rows that can carry it. Only the rows the rest of the query already keeps are resolved,
 * most-traded first, so the cost follows what the scan is actually about to show.
 *
 * The work is grouped by timeframe, because a series is only comparable with itself: slopes
 * are daily by their own validation, and each S/R geometry reads the timeframe its chip asked
 * for. One fetch per timeframe, sized by whichever request on it needs the deeper history.
 */
export const resolveScannerLocalSeries = async (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  options: {
    complete?: boolean;
    signal?: AbortSignal;
    fetchMacdScreen?: FetchMacdScreen;
  } = {},
): Promise<{ rows: ScannerRow[]; warnings: string[] }> => {
  const slopeRequests = collectScannerSlopeRequests(query.fieldFilters);
  const macdDivergenceRequests = collectScannerMacdDivergenceRequests(
    query.fieldFilters,
    isScannerMacdFourBarDivergenceField,
  );
  // The pivot divergence is rebuilt from cached bars, so it rides the local-series path.
  const macdPivotDivergenceRequests = collectScannerMacdDivergenceRequests(
    query.fieldFilters,
    isScannerMacdPivotDivergenceField,
  );
  const levelRequests = collectScannerLevelRequests(query.fieldFilters);
  const volumeLevelRequests = collectScannerVolumeLevelRequests(query.fieldFilters);
  const trendlineRequests = collectScannerTrendlineRequests(query.fieldFilters);
  const supertrendRequests = collectScannerSupertrendRequests(query.fieldFilters);
  if (
    slopeRequests.length === 0 &&
    macdDivergenceRequests.length === 0 &&
    macdPivotDivergenceRequests.length === 0 &&
    levelRequests.length === 0 &&
    volumeLevelRequests.length === 0 &&
    trendlineRequests.length === 0 &&
    supertrendRequests.length === 0
  ) {
    return { rows: [...rows], warnings: [] };
  }

  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(query.fieldFilters),
  })
    .filter((row) => row.assetGroup === 'stocks' && STOCK_SYMBOL_PATTERN.test(row.symbol))
    .sort((left, right) => right.quoteVolume - left.quoteVolume);
  const symbols = candidates.map((row) => row.symbol);
  const canonicalSymbols = Array.from(
    new Set(candidates.flatMap((row) => scannerMacdCanonicalStockSymbol(row) ?? [])),
  );
  if (candidates.length === 0) return { rows: [], warnings: [] };

  const timeframes = new Map<ScannerIndicatorTimeframe, number>();
  const macdTimeframes = new Set<ScannerMacdDivergenceTimeframe>();
  const need = (timeframe: ScannerIndicatorTimeframe, bars: number) => {
    timeframes.set(timeframe, Math.max(timeframes.get(timeframe) ?? 0, bars));
  };
  // Slopes are defined on daily closes alone; that is why they carry no timeframe of their own.
  if (slopeRequests.length > 0) need('1D', requiredDailyBars(slopeRequests));
  for (const request of macdDivergenceRequests) {
    macdTimeframes.add(request.timeframe);
  }
  for (const request of macdPivotDivergenceRequests) {
    need(request.timeframe, requiredMacdPivotDivergenceBars([request]));
  }
  for (const request of levelRequests) {
    need(request.timeframe, requiredLevelBars([request]));
  }
  for (const request of volumeLevelRequests) {
    need(request.timeframe, requiredVolumeLevelBars([request]));
  }
  for (const request of trendlineRequests) {
    need(request.timeframe, requiredTrendlineBars([request]));
  }
  for (const request of supertrendRequests) {
    need(request.timeframe, requiredSupertrendBars([request]));
  }

  if (
    options.complete &&
    timeframes.size > 0 &&
    symbols.length > SCANNER_MAX_COMPLETE_LOCAL_CANDIDATES
  ) {
    throw new ScannerLocalSeriesLimitError(
      `This technical scan has ${symbols.length.toLocaleString('en-US')} historical-series candidates. Narrow the non-technical filters to ${SCANNER_MAX_COMPLETE_LOCAL_CANDIDATES.toLocaleString('en-US')} stocks or fewer before exporting.`,
    );
  }

  // Preflight every timeframe before starting the first request. Otherwise a later timeframe
  // could exceed the provider budget only after earlier work had already consumed resources.
  const missingByTimeframe = new Map<ScannerIndicatorTimeframe, string[]>();
  let estimatedProviderRequests = 0;
  for (const [timeframe, bars] of timeframes) {
    const { missing } = readCachedBars(symbols, bars, timeframe);
    missingByTimeframe.set(timeframe, missing);
    estimatedProviderRequests +=
      Math.ceil(missing.length / scannerAlpacaChunkSize(bars, timeframe)) *
      ALPACA_MAX_PAGES *
      ALPACA_FETCH_ATTEMPTS_PER_PAGE *
      ALPACA_FEED_ATTEMPT_MULTIPLIER;
  }
  if (
    options.complete &&
    estimatedProviderRequests > SCANNER_MAX_COMPLETE_LOCAL_PROVIDER_REQUESTS
  ) {
    throw new ScannerLocalSeriesLimitError(
      'This technical scan needs too much historical-series work for one export. Narrow the filters, reduce the S/R lookback, or export after the scanner cache has warmed.',
    );
  }

  const series = new Map<ScannerIndicatorTimeframe, Map<string, DailyBars>>();
  for (const [timeframe, bars] of timeframes) {
    options.signal?.throwIfAborted();
    const missing = missingByTimeframe.get(timeframe) ?? [];
    const fetching = options.complete ? missing : missing.slice(0, SCANNER_MAX_SLOPE_SYMBOLS);
    if (fetching.length > 0) {
      await loadBars(fetching, bars, timeframe, 6, options.signal);
    }
    const outstanding = missing.slice(fetching.length);
    // Whatever this scan could not wait for is warmed for the next one, quietly.
    if (!options.complete && outstanding.length > 0) warmBars(outstanding, bars, timeframe);
    const resolvedBars = readCachedBars(symbols, bars, timeframe);
    if (options.complete && resolvedBars.missing.length > 0) {
      throw new Error(
        `Historical bars are temporarily unavailable for ${resolvedBars.missing.length.toLocaleString('en-US')} scanner symbols.`,
      );
    }
    series.set(timeframe, resolvedBars.cached);
  }

  const macdSeries = new Map<ScannerMacdDivergenceTimeframe, ResolvedMacdScreenValues>();
  const warnings: string[] = [];
  const macdEndTime = Date.now();
  const fetchMacdScreen = options.fetchMacdScreen ?? fetchLakeMacdDivergenceScreenResult;
  for (const timeframe of macdTimeframes) {
    options.signal?.throwIfAborted();
    const resolvedBars = await resolveMacdScreenValues(
      canonicalSymbols,
      timeframe,
      options.complete === true,
      macdEndTime,
      fetchMacdScreen,
      options.signal,
    );
    macdSeries.set(timeframe, resolvedBars);
    if (resolvedBars.coverage >= resolvedBars.requested) continue;
    const asOf =
      resolvedBars.asOf === null
        ? 'no common completed candle'
        : `completed candle ${new Date(resolvedBars.asOf).toISOString()}`;
    warnings.push(
      `MACD 4-Bar Divergence ${timeframe} used ${asOf} for ${resolvedBars.coverage.toLocaleString('en-US')} of ${resolvedBars.requested.toLocaleString('en-US')} stocks; missing, stale, or short histories were excluded.`,
    );
  }

  const resolved = candidates.flatMap((row) => {
    const values: Record<string, number> = {};
    // A row has to carry every series its filters read, or a chip would silently pass on a
    // timeframe that never loaded.
    for (const timeframe of timeframes.keys()) {
      const bars = series.get(timeframe)?.get(row.symbol);
      if (!bars || bars.closes.length === 0) return [];
      if (timeframe === '1D') {
        for (const request of slopeRequests) {
          Object.assign(values, scannerSlopeValues(bars.closes, request));
        }
      }
      for (const request of levelRequests) {
        if (request.timeframe !== timeframe) continue;
        Object.assign(values, scannerLevelValues(bars.highs, bars.lows, request));
      }
      for (const request of volumeLevelRequests) {
        if (request.timeframe !== timeframe) continue;
        Object.assign(values, scannerVolumeLevelValues(toCandles(bars), request));
      }
      for (const request of trendlineRequests) {
        if (request.timeframe !== timeframe) continue;
        Object.assign(values, memoizedTrendlineValues(row.symbol, bars, request));
      }
      for (const request of supertrendRequests) {
        if (request.timeframe !== timeframe) continue;
        Object.assign(values, scannerSupertrendValues(toCandles(bars), request));
      }
      for (const request of macdPivotDivergenceRequests) {
        if (request.timeframe !== timeframe) continue;
        Object.assign(values, scannerMacdPivotDivergenceValues(toCandles(bars), request));
      }
    }
    const canonicalSymbol = scannerMacdCanonicalStockSymbol(row);
    for (const request of macdDivergenceRequests) {
      const value = canonicalSymbol
        ? macdSeries.get(request.timeframe)?.values.get(canonicalSymbol)
        : undefined;
      if (value === undefined) return [];
      values[scannerMacdDivergenceColumn(request.field, request.timeframe)] = value;
    }
    return [{ ...row, technicals: { ...row.technicals, ...values } }];
  });

  // Alpaca-backed local series retain their quiet warm-up behavior. Canonical MACD histories are
  // different: missing or stale rows can change which "signal now" events are visible, so their
  // exact coverage is returned above instead of being mistaken for a complete no-signal result.
  return { rows: resolved, warnings };
};
