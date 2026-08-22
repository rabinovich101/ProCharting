import { isSupportedStockInterval, isValidStockSymbol, normalizeStockSymbol } from '../_lib';
import { stockSeriesKey, type StockStreamSubscription } from '@/lib/stock-stream';

const MAX_SERIES = 30;
const DEFAULT_TAIL_BAR_LIMIT = 10;
// Covers the SIP delay, one forming candle and 10-second polling jitter with headroom.
const ONE_MINUTE_TAIL_BAR_LIMIT = 32;

export const getStockStreamTailBarLimit = (timeframe: string): number =>
  timeframe === '1m' ? ONE_MINUTE_TAIL_BAR_LIMIT : DEFAULT_TAIL_BAR_LIMIT;

export const parseStockStreamSubscriptions = (url: URL): StockStreamSubscription[] => {
  const rawSeries = url.searchParams.getAll('series');
  // Backward compatibility for an already-open pre-deployment browser tab.
  if (rawSeries.length === 0) {
    rawSeries.push(
      ...(url.searchParams.get('symbols') ?? '')
        .split(',')
        .filter(Boolean)
        .map((symbol) => `${symbol}|1m`),
    );
  }

  const subscriptions = new Map<string, StockStreamSubscription>();
  for (const raw of rawSeries) {
    const separator = raw.lastIndexOf('|');
    if (separator <= 0) continue;
    const symbol = normalizeStockSymbol(raw.slice(0, separator));
    const timeframe = raw.slice(separator + 1);
    if (!isValidStockSymbol(symbol) || !isSupportedStockInterval(timeframe)) continue;
    const subscription = { symbol, timeframe };
    subscriptions.set(stockSeriesKey(subscription), subscription);
    if (subscriptions.size >= MAX_SERIES) break;
  }
  return Array.from(subscriptions.values()).sort((left, right) =>
    stockSeriesKey(left).localeCompare(stockSeriesKey(right)),
  );
};
