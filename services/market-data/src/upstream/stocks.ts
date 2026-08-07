// Upstream candle sources for stocks and indices. Ported from the app's proven
// provider code (TEST/binance-chart-test/app/api/stocks/_lib.ts) — the lake is
// an independent service, so this duplication is deliberate and bounded here.

import { setTimeout as delay } from 'node:timers/promises';
import type { Candle } from '../types.ts';
import { INTERVAL_MS, type Interval } from '../intervals.ts';

export const YAHOO_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;
const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;

const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
const ALPACA_DATA_BASE = 'https://data.alpaca.markets';

const DAY_MS = 24 * 60 * 60 * 1000;
export const ALPACA_HISTORY_START_MS = Date.UTC(2020, 6, 27);

const ALPACA_INTRADAY_TIMEFRAMES: Partial<Record<Interval, string>> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '4h': '4Hour',
  '8h': '8Hour',
  '12h': '12Hour',
};

const DIRECT_YAHOO_INTERVALS: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '60m',
  '1d': '1d',
  '1w': '1wk',
  '1M': '1mo',
};

// 4h/8h/12h are not Yahoo intervals; they read the 60m feed and aggregate.
const AGGREGATED_INTERVAL_MS: Partial<Record<Interval, number>> = {
  '4h': INTERVAL_MS['4h'],
  '8h': INTERVAL_MS['8h'],
  '12h': INTERVAL_MS['12h'],
};

// How far back Yahoo actually retains each interval. The 60m feed reaches ~2
// years; sub-hour feeds stop at 60 days; 1m at 30 days. Daily and up go back
// decades, so they stay uncapped. An expired range 422s, so starts clamp.
export const YAHOO_MAX_LOOKBACK_MS: Partial<Record<Interval, number>> = {
  '1m': 30 * DAY_MS,
  '5m': 60 * DAY_MS,
  '15m': 60 * DAY_MS,
  '30m': 60 * DAY_MS,
  '1h': 730 * DAY_MS,
  '4h': 730 * DAY_MS,
  '8h': 730 * DAY_MS,
  '12h': 730 * DAY_MS,
};

// Yahoo retains 1m bars for ~30 days but accepts at most ~7 days per request.
// Keeping this separate from retention lets the backfill page through all four
// weeks instead of mistaking the first seven-day page for the entire history.
export const YAHOO_MAX_REQUEST_SPAN_MS: Partial<Record<Interval, number>> = {
  '1m': 7 * DAY_MS,
};

// Yahoo evaluates "within the last N days" against its own server clock when
// the request lands; a mathematically exact cap is already seconds stale by
// then and gets a 422. Stay a small margin inside the cap. The clamp is
// relative to the evaluation moment (`now`), not the requested window end:
// for capped intervals a historical window end would produce a range Yahoo
// has already discarded.
const YAHOO_LOOKBACK_SAFETY_MS = 6 * 60 * 60 * 1000;

export const clampYahooStart = (
  interval: Interval,
  start: number,
  end: number,
  now: number,
): number => {
  const maxLookbackMs = YAHOO_MAX_LOOKBACK_MS[interval];
  const maxRequestSpanMs = YAHOO_MAX_REQUEST_SPAN_MS[interval];
  const retentionStart =
    maxLookbackMs === undefined ? start : now - maxLookbackMs + YAHOO_LOOKBACK_SAFETY_MS;
  const requestSpanStart = maxRequestSpanMs === undefined ? start : end - maxRequestSpanMs;
  return Math.max(start, retentionStart, requestSpanStart);
};

export const supportsAlpacaIntradayHistory = (symbol: string, interval: Interval): boolean =>
  STOCK_SYMBOL_PATTERN.test(symbol) && ALPACA_INTRADAY_TIMEFRAMES[interval] !== undefined;

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const fetchJson = async (
  url: URL,
  timeoutMs: number,
  headers: Record<string, string> = {},
  acceptHttpErrorJson = false,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    signal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'Mozilla/5.0 (compatible; ProChartingMarketData/1.0)',
          ...headers,
        },
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 2) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
      continue;
    }

    let body: string;
    try {
      body = await response.text();
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 2) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
      continue;
    }
    const transient = response.status === 429 || response.status >= 500;
    if (transient && attempt < 2) {
      const retryAfterSeconds = Number(response.headers.get('retry-after'));
      const delayMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? Math.min(retryAfterSeconds * 1000, 30_000)
          : 500 * 2 ** attempt;
      await delay(delayMs, undefined, { signal });
      continue;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body) as unknown;
    } catch (error) {
      if (!response.ok) throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
      throw new Error(`${url.hostname} returned invalid JSON.`, { cause: error });
    }
    if (!response.ok && !acceptHttpErrorJson) {
      throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
    }
    signal?.throwIfAborted();
    return payload;
  }

  throw new Error(`${url.hostname} request failed after retries.`);
};

// ---------------------------------------------------------------------------
// Alpaca (preferred for US intraday when credentials exist)

const getAlpacaHeaders = (): Record<string, string> | null => {
  const keyId = process.env.ALPACA_API_KEY ?? process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_SECRET_KEY ?? process.env.ALPACA_API_SECRET_KEY;
  if (!keyId || !secretKey) return null;
  return {
    'APCA-API-KEY-ID': keyId,
    'APCA-API-SECRET-KEY': secretKey,
  };
};

export const hasAlpacaIntradayAccess = (symbol: string, interval: Interval): boolean =>
  supportsAlpacaIntradayHistory(symbol, interval) && getAlpacaHeaders() !== null;

export type StockProviderMode = 'yahoo' | 'alpaca';

export interface StockCandleFetchResult {
  candles: Candle[];
  provider: StockProviderMode;
  coverageStart: number;
  coverageEnd: number;
}

export const getStockProviderMode = (symbol: string, interval: Interval): StockProviderMode =>
  hasAlpacaIntradayAccess(symbol, interval) ? 'alpaca' : 'yahoo';

/**
 * Earliest time the configured provider can still serve. Backfill tail catch-up
 * starts here when an old ingestion state predates provider retention.
 */
export const clampStockHistoryStart = (
  symbol: string,
  interval: Interval,
  start: number,
  now: number,
): number => {
  if (hasAlpacaIntradayAccess(symbol, interval)) {
    return Math.max(start, ALPACA_HISTORY_START_MS);
  }

  const maxLookbackMs = YAHOO_MAX_LOOKBACK_MS[interval];
  return maxLookbackMs === undefined
    ? start
    : Math.max(start, now - maxLookbackMs + YAHOO_LOOKBACK_SAFETY_MS);
};

export const parseAlpacaPage = (
  payload: unknown,
  symbol: string,
): { candles: Candle[]; nextPageToken: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Alpaca returned no chart data for ${symbol}.`);
  }

  const rawBars = (payload as { bars?: unknown }).bars;
  const rawNextPageToken = (payload as { next_page_token?: unknown }).next_page_token;
  if (
    rawNextPageToken !== null &&
    rawNextPageToken !== undefined &&
    (typeof rawNextPageToken !== 'string' || rawNextPageToken.length === 0)
  ) {
    throw new Error(`Alpaca returned invalid pagination data for ${symbol}.`);
  }
  const nextPageToken = typeof rawNextPageToken === 'string' ? rawNextPageToken : null;
  if (rawBars === null) {
    if (nextPageToken !== null) {
      throw new Error(`Alpaca returned paginated chart data with no bars for ${symbol}.`);
    }
    return { candles: [], nextPageToken };
  }
  if (!Array.isArray(rawBars)) {
    throw new Error(`Alpaca returned an incomplete chart for ${symbol}.`);
  }
  if (rawBars.length === 0 && nextPageToken !== null) {
    throw new Error(`Alpaca returned paginated chart data with no bars for ${symbol}.`);
  }

  const candles = rawBars
    .flatMap<Candle>((rawBar) => {
      if (!rawBar || typeof rawBar !== 'object') return [];
      const bar = rawBar as Record<string, unknown>;
      const time = typeof bar.t === 'string' ? Date.parse(bar.t) : Number.NaN;
      const open = toFiniteNumber(bar.o);
      const high = toFiniteNumber(bar.h);
      const low = toFiniteNumber(bar.l);
      const close = toFiniteNumber(bar.c);
      const volume = toFiniteNumber(bar.v);
      if (
        !Number.isFinite(time) ||
        open === undefined ||
        high === undefined ||
        low === undefined ||
        close === undefined ||
        volume === undefined
      ) {
        return [];
      }
      return [{ time, open, high, low, close, volume }];
    })
    .sort((left, right) => left.time - right.time);

  if (rawBars.length > 0 && candles.length === 0) {
    throw new Error(`Alpaca returned a nonempty chart with no valid candles for ${symbol}.`);
  }

  return { candles, nextPageToken };
};

const fetchAlpacaIntradayCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<StockCandleFetchResult | null> => {
  signal?.throwIfAborted();
  const timeframe = ALPACA_INTRADAY_TIMEFRAMES[interval];
  const headers = getAlpacaHeaders();
  if (!timeframe || !STOCK_SYMBOL_PATTERN.test(symbol) || !headers) return null;

  const start = Math.max(startTime, ALPACA_HISTORY_START_MS);
  if (endTime <= start) {
    return { candles: [], provider: 'alpaca', coverageStart: endTime, coverageEnd: endTime };
  }
  const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));

  const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(symbol)}/bars`);
  url.searchParams.set('timeframe', timeframe);
  url.searchParams.set('start', new Date(start).toISOString());
  url.searchParams.set('end', new Date(endTime).toISOString());
  url.searchParams.set('limit', String(safeLimit));
  url.searchParams.set('feed', 'iex');
  url.searchParams.set('sort', 'desc');
  url.searchParams.set('adjustment', 'all');

  const candles: Candle[] = [];
  let nextPageToken: string | null = null;

  for (let page = 0; page < 25; page += 1) {
    signal?.throwIfAborted();
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);
    else url.searchParams.delete('page_token');

    const payload = await fetchJson(url, timeoutMs, headers, false, signal);
    const alpacaPage = parseAlpacaPage(payload, symbol);
    candles.push(...alpacaPage.candles);
    nextPageToken = alpacaPage.nextPageToken;
    if (candles.length >= safeLimit || !nextPageToken) break;
  }

  const uniqueCandles = Array.from(
    new Map(candles.map((candle) => [candle.time, candle])).values(),
  ).sort((left, right) => left.time - right.time);
  const truncated = nextPageToken !== null || uniqueCandles.length > safeLimit;
  const normalized = uniqueCandles.slice(-safeLimit);
  if (truncated && normalized.length === 0) {
    throw new Error(`Alpaca returned paginated chart data with no valid candles for ${symbol}.`);
  }
  return {
    candles: normalized,
    provider: 'alpaca',
    coverageStart: truncated && normalized.length > 0 ? normalized[0]!.time : start,
    coverageEnd: endTime,
  };
};

// ---------------------------------------------------------------------------
// Yahoo (credential-free fallback for everything)

export const parseYahooCandles = (payload: unknown, symbol: string): Candle[] => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const chart = (payload as { chart?: unknown }).chart;
  if (!chart || typeof chart !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const result = (chart as { result?: unknown }).result;
  const firstResult = Array.isArray(result) ? result[0] : undefined;
  if (!firstResult || typeof firstResult !== 'object') {
    const error = (chart as { error?: { description?: unknown } }).error;
    const description =
      error && typeof error.description === 'string' ? error.description : 'unknown error';
    if (/data (?:doesn't|does not) exist|no data found|^no data$/i.test(description)) return [];
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}: ${description}.`);
  }

  const timestamps = (firstResult as { timestamp?: unknown }).timestamp;
  const quote = (firstResult as { indicators?: { quote?: unknown } }).indicators?.quote;
  const values = Array.isArray(quote) ? quote[0] : undefined;
  if (timestamps === null || (Array.isArray(timestamps) && timestamps.length === 0)) return [];
  if (!Array.isArray(timestamps) || !values || typeof values !== 'object') {
    throw new Error(`Yahoo Finance returned an incomplete chart for ${symbol}.`);
  }

  const open = (values as { open?: unknown }).open;
  const high = (values as { high?: unknown }).high;
  const low = (values as { low?: unknown }).low;
  const close = (values as { close?: unknown }).close;
  const volume = (values as { volume?: unknown }).volume;
  const candles: Candle[] = [];

  timestamps.forEach((rawTimestamp, index) => {
    const time = toFiniteNumber(rawTimestamp);
    const candleOpen = Array.isArray(open) ? toFiniteNumber(open[index]) : undefined;
    const candleHigh = Array.isArray(high) ? toFiniteNumber(high[index]) : undefined;
    const candleLow = Array.isArray(low) ? toFiniteNumber(low[index]) : undefined;
    const candleClose = Array.isArray(close) ? toFiniteNumber(close[index]) : undefined;
    const candleVolume = Array.isArray(volume) ? (toFiniteNumber(volume[index]) ?? 0) : 0;

    if (
      time === undefined ||
      candleOpen === undefined ||
      candleHigh === undefined ||
      candleLow === undefined ||
      candleClose === undefined
    ) {
      return;
    }

    candles.push({
      time: time * 1000,
      open: candleOpen,
      high: candleHigh,
      low: candleLow,
      close: candleClose,
      volume: candleVolume,
    });
  });

  if (timestamps.length > 0 && candles.length === 0) {
    throw new Error(`Yahoo Finance returned a nonempty chart with no valid candles for ${symbol}.`);
  }

  candles.sort((left, right) => left.time - right.time);
  return candles;
};

export const aggregateCandles = (candles: readonly Candle[], intervalMs: number): Candle[] => {
  const aggregated = new Map<number, Candle>();

  for (const candle of candles) {
    const bucketTime = Math.floor(candle.time / intervalMs) * intervalMs;
    const existing = aggregated.get(bucketTime);

    if (existing) {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume;
      continue;
    }

    aggregated.set(bucketTime, {
      time: bucketTime,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    });
  }

  return Array.from(aggregated.values()).sort((left, right) => left.time - right.time);
};

const fetchYahooCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<StockCandleFetchResult> => {
  signal?.throwIfAborted();
  const yahooInterval =
    DIRECT_YAHOO_INTERVALS[interval] ?? (AGGREGATED_INTERVAL_MS[interval] ? '60m' : null);
  if (!yahooInterval) {
    throw new Error(`Unsupported stock interval: ${interval}.`);
  }

  const start = clampYahooStart(interval, startTime, endTime, Date.now());
  // The whole window predates Yahoo's retention for this interval — nothing
  // to serve, and asking anyway earns a 422. Callers treat [] as "exhausted".
  if (start >= endTime) {
    return { candles: [], provider: 'yahoo', coverageStart: endTime, coverageEnd: endTime };
  }
  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.max(0, Math.floor(start / 1000))));
  url.searchParams.set('period2', String(Math.ceil(endTime / 1000)));
  url.searchParams.set('interval', yahooInterval);
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includePrePost', 'false');

  const candles = parseYahooCandles(await fetchJson(url, timeoutMs, {}, true, signal), symbol).filter(
    (candle) => candle.time >= start && candle.time <= endTime,
  );
  const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
  return {
    candles: aggregationIntervalMs ? aggregateCandles(candles, aggregationIntervalMs) : candles,
    provider: 'yahoo',
    coverageStart: start,
    coverageEnd: endTime,
  };
};

// ---------------------------------------------------------------------------

/**
 * Fetches candles for [startTime, endTime] from the best available upstream and
 * reports the provider and wall-clock range that actually supplied the result.
 * Alpaca serves US intraday when credentials exist; Yahoo covers everything
 * else. Canonical exhausted/no-data responses return an empty candle array;
 * transport errors and malformed nonempty payloads throw.
 */
export const fetchStockCandlesWithProvider = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<StockCandleFetchResult> => {
  signal?.throwIfAborted();
  let alpacaError: unknown;
  let emptyAlpacaResult: StockCandleFetchResult | null = null;
  if (supportsAlpacaIntradayHistory(symbol, interval)) {
    try {
      const alpacaResult = await fetchAlpacaIntradayCandles(
        symbol,
        interval,
        startTime,
        endTime,
        limit,
        timeoutMs,
        signal,
      );
      if (alpacaResult !== null && alpacaResult.candles.length > 0) return alpacaResult;
      emptyAlpacaResult = alpacaResult;
    } catch (error) {
      signal?.throwIfAborted();
      alpacaError = error;
      // Yahoo remains the credential-free fallback for temporary Alpaca failures.
    }
  }

  signal?.throwIfAborted();
  const yahooResult = await fetchYahooCandles(
    symbol,
    interval,
    startTime,
    endTime,
    timeoutMs,
    signal,
  );
  if (yahooResult.candles.length === 0) {
    const yahooCoverage = yahooResult.coverageEnd - yahooResult.coverageStart;
    if (alpacaError !== undefined) {
      if (yahooCoverage <= 0) throw alpacaError;
      return yahooResult;
    }
    if (emptyAlpacaResult !== null) {
      const alpacaCoverage = emptyAlpacaResult.coverageEnd - emptyAlpacaResult.coverageStart;
      if (alpacaCoverage >= yahooCoverage) return emptyAlpacaResult;
    }
  }
  return yahooResult;
};

/** Compatibility wrapper for request paths that only consume candle rows. */
export const fetchStockCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Candle[]> =>
  (
    await fetchStockCandlesWithProvider(
      symbol,
      interval,
      startTime,
      endTime,
      limit,
      timeoutMs,
      signal,
    )
  )
    .candles;
