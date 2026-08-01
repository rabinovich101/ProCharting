import { fetchYahooChartData, limitCandles } from '@/app/api/stocks/_lib';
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

export const MCP_MAX_BARS = 1500;

const FETCH_TIMEOUT_MS = 12_000;

const BINANCE_BASE: Record<'binance_spot' | 'binance_futures', string> = {
  binance_spot: 'https://api.binance.com/api/v3/klines',
  binance_futures: 'https://fapi.binance.com/fapi/v1/klines',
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
): Promise<StrategyCandle[]> => {
  if (!/^[A-Z0-9]{6,16}$/.test(symbol)) {
    throw new Error(`Invalid Binance symbol "${symbol}".`);
  }
  const url = new URL(BINANCE_BASE[market]);
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', timeframe);
  url.searchParams.set('limit', String(bars));

  const payload = await fetchJson(url);
  if (!Array.isArray(payload)) {
    throw new Error(`Binance returned an unexpected payload for ${symbol}.`);
  }

  return payload.flatMap((kline): StrategyCandle[] => {
    if (!Array.isArray(kline)) return [];
    const [time, open, high, low, close, volume] = kline.map(toFiniteNumber);
    if (
      time === undefined || open === undefined || high === undefined ||
      low === undefined || close === undefined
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
): Promise<StrategyCandle[]> => {
  if (!/^[A-Z0-9]{3,24}$/.test(symbol)) {
    throw new Error(`Invalid Bybit symbol "${symbol}".`);
  }
  const url = new URL('https://api.bybit.com/v5/market/kline');
  url.searchParams.set('category', BYBIT_CATEGORY[market]);
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', BYBIT_INTERVAL[timeframe]);
  url.searchParams.set('limit', String(Math.min(bars, 1000)));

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
      time === undefined || open === undefined || high === undefined ||
      low === undefined || close === undefined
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
): Promise<StrategyCandle[]> => {
  const { candles } = await fetchYahooChartData(symbol, timeframe);
  return limitCandles(candles, bars).map((candle) => ({
    time: toEpochMs(candle.time),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  }));
};

export const fetchMcpCandles = async (
  market: McpMarket,
  rawSymbol: string,
  timeframe: McpTimeframe,
  rawBars: number,
): Promise<StrategyCandle[]> => {
  const symbol = rawSymbol.trim().toUpperCase();
  const bars = Math.max(50, Math.min(MCP_MAX_BARS, Math.floor(rawBars) || 500));
  const candles =
    market === 'yahoo'
      ? await fetchYahooCandles(symbol, timeframe, bars)
      : market === 'binance_spot' || market === 'binance_futures'
        ? await fetchBinanceCandles(market, symbol, timeframe, bars)
        : await fetchBybitCandles(market, symbol, timeframe, bars);
  return candles.sort((left, right) => left.time - right.time);
};
