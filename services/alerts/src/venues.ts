import { isMarketBreadthChartSymbol } from '../../../app/procharts/lib/market-breadth.ts';

// Which app route serves a chart symbol's candles. A copy of the routing in
// app/procharts/features/chart/lib/symbol-venue.ts (VENUE_PREFIXES, VENUE_KLINES_ENDPOINT),
// which this service cannot import: that module pulls in the app's `@/` aliases. Keep the two
// in step; tests/venues.test.mts pins the table.

export interface CandleRoute {
  /** App path, possibly with its own query (`/api/bybit?category=linear`). */
  readonly endpoint: string;
  /** The symbol without its venue prefix, as the route takes it. */
  readonly symbol: string;
  /** Yahoo-fed lake venues: a tail counts only with `X-Candle-Confirmed: true`. */
  readonly lake: boolean;
}

const PREFIXED_ROUTES: readonly { prefix: string; endpoint: string; lake: boolean }[] = [
  { prefix: 'BYBIT:', endpoint: '/api/bybit', lake: false },
  { prefix: 'BINANCE_FUTURES:', endpoint: '/api/binance/futures', lake: false },
  { prefix: 'BINANCE_COINM:', endpoint: '/api/binance/coinm', lake: false },
  { prefix: 'BYBIT_FUTURES:', endpoint: '/api/bybit?category=linear', lake: false },
  { prefix: 'BYBIT_INVERSE:', endpoint: '/api/bybit?category=inverse', lake: false },
  { prefix: 'STOCK:', endpoint: '/api/stocks', lake: true },
  { prefix: 'INDEX:', endpoint: '/api/stocks', lake: true },
  { prefix: 'FOREX:', endpoint: '/api/stocks', lake: true },
  { prefix: 'COMMODITY:', endpoint: '/api/stocks', lake: true },
  { prefix: 'BOND:', endpoint: '/api/stocks', lake: true },
];

/**
 * The route for a chart symbol, or null for a symbol this service does not evaluate: ratio
 * expressions and market breadth series, which the app derives from other series.
 */
export const resolveCandleRoute = (symbol: string): CandleRoute | null => {
  // A ratio expression (`BTCUSDT/ETHUSDT`) always contains a slash.
  if (!symbol || symbol.includes('/')) return null;
  if (isMarketBreadthChartSymbol(symbol)) return null;
  for (const { prefix, endpoint, lake } of PREFIXED_ROUTES) {
    if (symbol.startsWith(prefix)) {
      const bare = symbol.slice(prefix.length);
      return bare ? { endpoint, symbol: bare, lake } : null;
    }
  }
  return { endpoint: '/api/binance', symbol, lake: false };
};
