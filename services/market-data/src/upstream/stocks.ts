// Upstream candle sources for stocks and indices. Ported from the app's proven
// provider code (TEST/binance-chart-test/app/api/stocks/_lib.ts) — the lake is
// an independent service, so this duplication is deliberate and bounded here.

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

// How far back Yahoo actually serves each interval. The 60m feed reaches ~2
// years; sub-hour feeds stop at 60 days; 1m at 7 days. Daily and up go back
// decades, so they stay uncapped. An over-long range 404s, so starts clamp.
export const YAHOO_MAX_LOOKBACK_MS: Partial<Record<Interval, number>> = {
  '1m': 7 * DAY_MS,
  '5m': 60 * DAY_MS,
  '15m': 60 * DAY_MS,
  '30m': 60 * DAY_MS,
  '1h': 730 * DAY_MS,
  '4h': 730 * DAY_MS,
  '8h': 730 * DAY_MS,
  '12h': 730 * DAY_MS,
};

export const clampYahooStart = (interval: Interval, start: number, end: number): number => {
  const maxLookbackMs = YAHOO_MAX_LOOKBACK_MS[interval];
  return maxLookbackMs === undefined ? start : Math.max(start, end - maxLookbackMs);
};

export const supportsAlpacaIntradayHistory = (symbol: string, interval: Interval): boolean =>
  STOCK_SYMBOL_PATTERN.test(symbol) && ALPACA_INTRADAY_TIMEFRAMES[interval] !== undefined;

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const fetchJson = async (url: URL, timeoutMs: number, headers: Record<string, string> = {}) => {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 (compatible; ProChartingMarketData/1.0)',
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error(`${url.hostname} returned invalid JSON.`, { cause: error });
  }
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

const parseAlpacaPage = (
  payload: unknown,
  symbol: string,
): { candles: Candle[]; nextPageToken: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Alpaca returned no chart data for ${symbol}.`);
  }

  const rawBars = (payload as { bars?: unknown }).bars;
  const rawNextPageToken = (payload as { next_page_token?: unknown }).next_page_token;
  const nextPageToken = typeof rawNextPageToken === 'string' ? rawNextPageToken : null;
  if (rawBars === null) return { candles: [], nextPageToken };
  if (!Array.isArray(rawBars)) {
    throw new Error(`Alpaca returned an incomplete chart for ${symbol}.`);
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

  return { candles, nextPageToken };
};

const fetchAlpacaIntradayCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
): Promise<Candle[] | null> => {
  const timeframe = ALPACA_INTRADAY_TIMEFRAMES[interval];
  const headers = getAlpacaHeaders();
  if (!timeframe || !STOCK_SYMBOL_PATTERN.test(symbol) || !headers) return null;

  const start = Math.max(startTime, ALPACA_HISTORY_START_MS);
  if (endTime <= start) return [];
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
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);
    else url.searchParams.delete('page_token');

    const payload = await fetchJson(url, timeoutMs, headers);
    const alpacaPage = parseAlpacaPage(payload, symbol);
    candles.push(...alpacaPage.candles);
    nextPageToken = alpacaPage.nextPageToken;
    if (candles.length >= safeLimit || !nextPageToken) break;
  }

  return Array.from(new Map(candles.map((candle) => [candle.time, candle])).values())
    .sort((left, right) => left.time - right.time)
    .slice(-safeLimit);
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
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}: ${description}.`);
  }

  const timestamps = (firstResult as { timestamp?: unknown }).timestamp;
  const quote = (firstResult as { indicators?: { quote?: unknown } }).indicators?.quote;
  const values = Array.isArray(quote) ? quote[0] : undefined;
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

  candles.sort((left, right) => left.time - right.time);
  if (candles.length === 0) {
    throw new Error(`Yahoo Finance returned no usable candles for ${symbol}.`);
  }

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
): Promise<Candle[]> => {
  const yahooInterval = DIRECT_YAHOO_INTERVALS[interval] ?? (AGGREGATED_INTERVAL_MS[interval] ? '60m' : null);
  if (!yahooInterval) {
    throw new Error(`Unsupported stock interval: ${interval}.`);
  }

  const start = clampYahooStart(interval, startTime, endTime);
  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.max(0, Math.floor(start / 1000))));
  url.searchParams.set('period2', String(Math.ceil(endTime / 1000)));
  url.searchParams.set('interval', yahooInterval);
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includePrePost', 'false');

  const candles = parseYahooCandles(await fetchJson(url, timeoutMs), symbol);
  const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
  return aggregationIntervalMs ? aggregateCandles(candles, aggregationIntervalMs) : candles;
};

// ---------------------------------------------------------------------------

/**
 * Fetches candles for [startTime, endTime] from the best available upstream.
 * Alpaca serves US intraday when credentials exist; Yahoo covers everything
 * else. Throws when every source fails or returns nothing usable.
 */
export const fetchStockCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
): Promise<Candle[]> => {
  if (supportsAlpacaIntradayHistory(symbol, interval)) {
    try {
      const alpacaCandles = await fetchAlpacaIntradayCandles(
        symbol,
        interval,
        startTime,
        endTime,
        limit,
        timeoutMs,
      );
      if (alpacaCandles !== null && alpacaCandles.length > 0) return alpacaCandles;
    } catch {
      // Yahoo remains the credential-free fallback for temporary Alpaca failures.
    }
  }

  return fetchYahooCandles(symbol, interval, startTime, endTime, timeoutMs);
};
