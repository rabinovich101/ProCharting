import 'client-only';

import { buildRatioCandles, parseSymbolExpression } from '@/lib/symbolExpressions';
import {
  VENUE_KLINES_ENDPOINT,
  getSymbolVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} from '@/features/chart/lib/symbol-venue';
import { timeframeToMilliseconds } from '@/features/chart/lib/timeframes';
import type { BinanceKline, Candle, MarketCandleRequest } from '@/features/chart/types/market';

export const parseCandles = (payload: unknown): Candle[] => {
  if (!Array.isArray(payload)) {
    throw new Error('The market data response was not a candle list.');
  }

  return payload.map((raw) => {
    if (!Array.isArray(raw) || raw.length < 6) {
      throw new Error('The market data response contained a malformed candle.');
    }

    const candle = raw as BinanceKline;
    const parsed = {
      time: Number(candle[0]),
      open: Number(candle[1]),
      high: Number(candle[2]),
      low: Number(candle[3]),
      close: Number(candle[4]),
      volume: Number(candle[5]),
    };

    if (Object.values(parsed).some((value) => !Number.isFinite(value))) {
      throw new Error('The market data response contained non-numeric values.');
    }

    const takerBuyVolume = Number(candle[9]);
    if (Number.isFinite(takerBuyVolume) && takerBuyVolume >= 0) {
      return { ...parsed, takerBuyVolume } satisfies Candle;
    }

    return parsed;
  });
};

const fetchSingleSymbolCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest,
): Promise<Candle[]> => {
  const marketDataEndpoint = VENUE_KLINES_ENDPOINT[getSymbolVenue(symbol)];
  if (!marketDataEndpoint) {
    throw new Error('Expression legs must resolve to real market symbols.');
  }

  const params = new URLSearchParams({
    symbol: stripExchangePrefix(symbol),
    interval: timeframe,
    limit: String(request.limit),
  });
  if (request.endTime !== undefined) {
    params.set('endTime', String(request.endTime));
  }

  const separator = marketDataEndpoint.includes('?') ? '&' : '?';
  const response = await fetch(`${marketDataEndpoint}${separator}${params.toString()}`, {
    signal: request.signal,
  });
  const payload: unknown = await response.json();

  if (!response.ok) {
    const error =
      typeof payload === 'object' &&
      payload !== null &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : `Market data request failed with ${response.status}.`;
    throw new Error(error);
  }

  return parseCandles(payload);
};

export const fetchMarketCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest,
): Promise<Candle[]> => {
  const expression = parseSymbolExpression(symbol);
  if (!expression) {
    return fetchSingleSymbolCandles(symbol, timeframe, request);
  }

  const [leftCandles, rightCandles] = await Promise.all([
    fetchSingleSymbolCandles(expression.left.symbol, timeframe, request),
    fetchSingleSymbolCandles(expression.right.symbol, timeframe, request),
  ]);
  const hasYahooFinanceLeg =
    isYahooFinanceVenue(getSymbolVenue(expression.left.symbol)) ||
    isYahooFinanceVenue(getSymbolVenue(expression.right.symbol));
  const ratioOptions = !hasYahooFinanceLeg
    ? ({ matchBy: 'time' } as const)
    : timeframe === '1d' || timeframe === '1w' || timeframe === '1M'
      ? ({ matchBy: 'utc-date' } as const)
      : ({ matchBy: 'forward-fill', maxGapMs: timeframeToMilliseconds(timeframe) } as const);
  const ratioCandles = buildRatioCandles(leftCandles, rightCandles, ratioOptions);
  if (ratioCandles.length === 0) {
    throw new Error('No overlapping candles were available for this ratio expression.');
  }

  return ratioCandles;
};
