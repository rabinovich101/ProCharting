import { fetchLakeCandles, lakeVenueForSymbol } from '@/lib/market-data';
import type { StrategyCandle } from '@/lib/strategy';

export const MCP_MARKETS = [
  'binance_spot',
  'binance_futures',
  'bybit_spot',
  'bybit_linear',
  'bybit_inverse',
  'yahoo',
] as const;
export type McpMarket = (typeof MCP_MARKETS)[number];

export const MCP_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
export type McpTimeframe = (typeof MCP_TIMEFRAMES)[number];

/** Largest persisted stock tail the market-data service serves in one bounded request. */
export const MCP_MAX_BARS = 5000;
/** Largest crypto request, supported by Binance futures. */
export const MCP_MAX_CRYPTO_BARS = 1500;
/** Binance spot and every advertised Bybit category cap one response at 1,000 rows. */
export const MCP_MAX_STANDARD_CRYPTO_BARS = 1000;

/** Optional absolute window. An omitted stock start selects the latest persisted `bars`. */
export interface McpCandleRange {
  startTime?: number;
  endTime?: number;
}

const FETCH_TIMEOUT_MS = 12_000;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Calendar milliseconds to budget per bar when turning a `bars` count into a
// date window. Equity sessions are 6.5h of a 24h day, 5 days of 7, so calendar
// time runs ~5.2x ahead of bar time intraday; x6 absorbs that plus holidays.
// Daily uses 365/252 trading days rounded up, weekly is near 1:1.
const CALENDAR_MS_PER_BAR: Record<McpTimeframe, number> = {
  '5m': 5 * MINUTE_MS * 6,
  '15m': 15 * MINUTE_MS * 6,
  '30m': 30 * MINUTE_MS * 6,
  '1h': 60 * MINUTE_MS * 6,
  '4h': 4 * 60 * MINUTE_MS * 6,
  '1d': 1.6 * DAY_MS,
  '1w': 7 * 1.1 * DAY_MS,
};

const BINANCE_BASE: Record<'binance_spot' | 'binance_futures', string> = {
  binance_spot: 'https://api.binance.com/api/v3/klines',
  binance_futures: 'https://fapi.binance.com/fapi/v1/klines',
};

// The same rules as `/api/binance` and `/api/binance/futures`. `\p{Lo}` admits Binance's CJK
// listings (牛来USDT), which are caseless, so the caller's `.toUpperCase()` still folds them.
// TRADING listings on exchangeInfo 2026-09-27: spot 3-15 code points (REU, BTCU, 币安人生U),
// USD-M 4-17 (BTCU, LGELECTRONICSUSDT).
const BINANCE_SYMBOL_PATTERN: Record<'binance_spot' | 'binance_futures', RegExp> = {
  binance_spot: /^[A-Z0-9\p{Lo}]{3,16}$/u,
  binance_futures: /^[A-Z0-9\p{Lo}]{3,24}$/u,
};

const BYBIT_CATEGORY: Record<'bybit_spot' | 'bybit_linear' | 'bybit_inverse', string> = {
  bybit_spot: 'spot',
  bybit_linear: 'linear',
  bybit_inverse: 'inverse',
};

const BYBIT_INTERVAL: Record<McpTimeframe, string> = {
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
  '1w': 'W',
};

// Exact bar duration. Crypto venues trade 24/7, so bar count converts to
// calendar time with no session/holiday correction.
const TIMEFRAME_MS: Record<McpTimeframe, number> = {
  '5m': 5 * MINUTE_MS,
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  '4h': 4 * 60 * MINUTE_MS,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
};

// Binance and Bybit both return the *oldest* `limit` candles once a start
// bound is set, whereas Yahoo returns the newest. Narrowing the window from
// the left to hold at most `bars` candles makes every market return the tail
// of the requested window, so `bars` means the same thing everywhere.
const resolveCryptoRange = (
  timeframe: McpTimeframe,
  bars: number,
  range: McpCandleRange,
): McpCandleRange => {
  if (range.startTime === undefined) return range;
  const endTime = range.endTime ?? Date.now();
  return {
    endTime: range.endTime,
    startTime: Math.max(range.startTime, endTime - bars * TIMEFRAME_MS[timeframe]),
  };
};

const toFiniteNumber = (value: unknown): number | undefined => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

// Binance/Bybit emit epoch milliseconds; Yahoo emits epoch seconds.
const toEpochMs = (time: number) => (Math.abs(time) < 10_000_000_000 ? time * 1000 : time);

const fetchJson = async (url: URL): Promise<unknown> => {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
  }
  return payload;
};

const fetchBinanceCandles = async (
  market: 'binance_spot' | 'binance_futures',
  symbol: string,
  timeframe: McpTimeframe,
  bars: number,
  range: McpCandleRange,
): Promise<StrategyCandle[]> => {
  if (!BINANCE_SYMBOL_PATTERN[market].test(symbol)) {
    throw new Error(`Invalid Binance symbol "${symbol}".`);
  }
  const url = new URL(BINANCE_BASE[market]);
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', timeframe);
  url.searchParams.set('limit', String(bars));
  const bounds = resolveCryptoRange(timeframe, bars, range);
  if (bounds.startTime !== undefined) url.searchParams.set('startTime', String(bounds.startTime));
  if (bounds.endTime !== undefined) url.searchParams.set('endTime', String(bounds.endTime));

  const payload = await fetchJson(url);
  if (!Array.isArray(payload)) {
    throw new Error(`Binance returned an unexpected payload for ${symbol}.`);
  }

  return payload.flatMap((kline): StrategyCandle[] => {
    if (!Array.isArray(kline)) return [];
    const [time, open, high, low, close, volume] = kline.map(toFiniteNumber);
    if (
      time === undefined ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined
    ) {
      return [];
    }
    return [{ time: toEpochMs(time), open, high, low, close, volume: volume ?? 0 }];
  });
};

const fetchBybitCandles = async (
  market: 'bybit_spot' | 'bybit_linear' | 'bybit_inverse',
  symbol: string,
  timeframe: McpTimeframe,
  bars: number,
  range: McpCandleRange,
): Promise<StrategyCandle[]> => {
  if (!/^[A-Z0-9]{3,24}$/.test(symbol)) {
    throw new Error(`Invalid Bybit symbol "${symbol}".`);
  }
  const url = new URL('https://api.bybit.com/v5/market/kline');
  url.searchParams.set('category', BYBIT_CATEGORY[market]);
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', BYBIT_INTERVAL[timeframe]);
  url.searchParams.set('limit', String(Math.min(bars, 1000)));
  const bounds = resolveCryptoRange(timeframe, Math.min(bars, 1000), range);
  if (bounds.startTime !== undefined) url.searchParams.set('start', String(bounds.startTime));
  if (bounds.endTime !== undefined) url.searchParams.set('end', String(bounds.endTime));

  const payload = (await fetchJson(url)) as {
    retCode?: number;
    retMsg?: string;
    result?: { list?: unknown };
  };
  if (payload.retCode !== 0 || !Array.isArray(payload.result?.list)) {
    throw new Error(payload.retMsg || `Bybit returned an unexpected payload for ${symbol}.`);
  }

  return payload.result.list.flatMap((kline): StrategyCandle[] => {
    if (!Array.isArray(kline)) return [];
    const [time, open, high, low, close, volume] = kline.map(toFiniteNumber);
    if (
      time === undefined ||
      open === undefined ||
      high === undefined ||
      low === undefined ||
      close === undefined
    ) {
      return [];
    }
    return [{ time: toEpochMs(time), open, high, low, close, volume: volume ?? 0 }];
  });
};

const fetchYahooCandles = async (
  symbol: string,
  timeframe: McpTimeframe,
  bars: number,
  range: McpCandleRange,
): Promise<StrategyCandle[]> => {
  const endTime = range.endTime ?? Date.now();
  // The lake, not this client, owns live-provider retention. Omitting startTime
  // selects the latest `bars` directly from its indexed persisted series. A
  // caller-pinned start stays meaningful but cannot make the lake transfer a
  // window wider than the calendar budget needed to contain `bars` candles.
  const startTime =
    range.startTime === undefined
      ? undefined
      : Math.max(range.startTime, endTime - Math.ceil(bars * CALENDAR_MS_PER_BAR[timeframe]));

  // Configured deployments serve only lake-persisted stock candles.
  const lakeCandles = await fetchLakeCandles({
    venue: lakeVenueForSymbol(symbol),
    symbol,
    interval: timeframe,
    limit: bars,
    startTime,
    endTime,
    refreshTail: range.endTime === undefined,
  });
  if (lakeCandles !== null) {
    return parseLakeRows(lakeCandles, bars);
  }
  throw new Error('Stock market data is temporarily unavailable.');
};

// The lake answers with the same tuple shape the /api/stocks route returns.
const parseLakeRows = (rows: unknown[], bars: number): StrategyCandle[] =>
  rows
    .flatMap((row): StrategyCandle[] => {
      if (!Array.isArray(row)) return [];
      const [time, open, high, low, close, volume] = row.map(toFiniteNumber);
      if (
        time === undefined ||
        open === undefined ||
        high === undefined ||
        low === undefined ||
        close === undefined
      ) {
        return [];
      }
      return [{ time, open, high, low, close, volume: volume ?? 0 }];
    })
    .slice(-bars);

export const fetchMcpCandles = async (
  market: McpMarket,
  rawSymbol: string,
  timeframe: McpTimeframe,
  rawBars: number,
  range: McpCandleRange = {},
): Promise<StrategyCandle[]> => {
  const symbol = rawSymbol.trim().toUpperCase();
  const maxBars =
    market === 'yahoo'
      ? MCP_MAX_BARS
      : market === 'binance_futures'
        ? MCP_MAX_CRYPTO_BARS
        : MCP_MAX_STANDARD_CRYPTO_BARS;
  const bars = Math.max(50, Math.min(maxBars, Math.floor(rawBars) || 500));
  const candles =
    market === 'yahoo'
      ? await fetchYahooCandles(symbol, timeframe, bars, range)
      : market === 'binance_spot' || market === 'binance_futures'
        ? await fetchBinanceCandles(market, symbol, timeframe, bars, range)
        : await fetchBybitCandles(market, symbol, timeframe, bars, range);
  return candles.sort((left, right) => left.time - right.time);
};
