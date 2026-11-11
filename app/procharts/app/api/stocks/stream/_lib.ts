import { stockSeriesKey, type StockStreamSubscription } from '@/lib/stock-stream';
import { effectiveTradingHours } from '@/lib/trading-hours';
import { isSupportedStockInterval, isValidStockSymbol, normalizeStockSymbol } from '../_lib';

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
    // `SYM|TF` or `SYM|TF|extended` (see `createStockStreamSearchParams`).
    const [rawSymbol, timeframe, session, ...rest] = raw.split('|');
    if (!rawSymbol || timeframe === undefined || rest.length > 0) continue;
    if (session !== undefined && session !== 'extended') continue;
    const symbol = normalizeStockSymbol(rawSymbol);
    if (!isValidStockSymbol(symbol) || !isSupportedStockInterval(timeframe)) continue;
    // Extended hours exist only where the route serves them; a series nobody can serve is dropped
    // rather than answered with regular bars under an extended pane.
    if (session === 'extended' && effectiveTradingHours('extended', symbol, timeframe) !== 'extended') {
      continue;
    }
    const subscription: StockStreamSubscription =
      session === 'extended' ? { symbol, timeframe, tradingHours: 'extended' } : { symbol, timeframe };
    subscriptions.set(stockSeriesKey(subscription), subscription);
    if (subscriptions.size >= MAX_SERIES) break;
  }
  return Array.from(subscriptions.values()).sort((left, right) =>
    stockSeriesKey(left).localeCompare(stockSeriesKey(right)),
  );
};
