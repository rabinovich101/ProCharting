import { MARKET_BREADTH_SYMBOL_PREFIX, isMarketBreadthChartSymbol } from '@/lib/market-breadth';
import { parseSymbolExpression } from '@/lib/symbolExpressions';

export const BINANCE_TICKERS_ENDPOINT = '/api/binance/tickers';
export const BYBIT_TICKERS_ENDPOINT = '/api/bybit/tickers';
export const BINANCE_FUTURES_TICKERS_ENDPOINT = '/api/binance/futures/tickers';
export const BINANCE_COINM_TICKERS_ENDPOINT = '/api/binance/coinm/tickers';
export const BYBIT_FUTURES_TICKERS_ENDPOINT = '/api/bybit/tickers?category=linear';
export const BYBIT_INVERSE_TICKERS_ENDPOINT = '/api/bybit/tickers?category=inverse';
/** Ranked instrument search: the local directory first, Yahoo only for what it does not carry. */
export const SYMBOL_SEARCH_ENDPOINT = '/api/symbols/search';
/** Yahoo-only lookup, still the authority for exact identity of a single stock symbol. */
export const STOCK_SEARCH_ENDPOINT = '/api/stocks/search';
export const STOCK_SNAPSHOTS_ENDPOINT = '/api/stocks/snapshots';
/** Earnings, dividend and split dates of one stock, for VWAP's event anchors. */
export const STOCK_EVENTS_ENDPOINT = '/api/stocks/events';
export const STOCK_STREAM_ENDPOINT = '/api/stocks/stream';
export const STOCK_TICKS_ENDPOINT = '/api/stocks/ticks';
export const FINNHUB_PROFILE_ENDPOINT = '/api/finnhub/profile';
export const ASSET_DETAILS_ENDPOINT = '/api/asset-details';
/** SEC statements and TradingView history of one stock; signed-in accounts only (Bearer token). */
export const FINANCIALS_ENDPOINT = '/api/financials';

export const BYBIT_SYMBOL_PREFIX = 'BYBIT:';
export const BINANCE_FUTURES_SYMBOL_PREFIX = 'BINANCE_FUTURES:';
export const BINANCE_COINM_SYMBOL_PREFIX = 'BINANCE_COINM:';
export const BYBIT_FUTURES_SYMBOL_PREFIX = 'BYBIT_FUTURES:';
export const BYBIT_INVERSE_SYMBOL_PREFIX = 'BYBIT_INVERSE:';
export const STOCK_SYMBOL_PREFIX = 'STOCK:';
export const INDEX_SYMBOL_PREFIX = 'INDEX:';
export const FOREX_SYMBOL_PREFIX = 'FOREX:';
export const COMMODITY_SYMBOL_PREFIX = 'COMMODITY:';
export const BOND_SYMBOL_PREFIX = 'BOND:';

export type Venue =
  | 'binance-spot'
  | 'bybit-spot'
  | 'binance-futures'
  | 'binance-coinm'
  | 'bybit-futures'
  | 'bybit-inverse'
  | 'stocks'
  | 'indices'
  | 'forex'
  | 'commodities'
  | 'bonds'
  | 'breadth'
  | 'expression';

export const VENUE_PREFIXES: Partial<Record<Venue, string>> = {
  'bybit-spot': BYBIT_SYMBOL_PREFIX,
  'binance-futures': BINANCE_FUTURES_SYMBOL_PREFIX,
  'binance-coinm': BINANCE_COINM_SYMBOL_PREFIX,
  'bybit-futures': BYBIT_FUTURES_SYMBOL_PREFIX,
  'bybit-inverse': BYBIT_INVERSE_SYMBOL_PREFIX,
  stocks: STOCK_SYMBOL_PREFIX,
  indices: INDEX_SYMBOL_PREFIX,
  forex: FOREX_SYMBOL_PREFIX,
  commodities: COMMODITY_SYMBOL_PREFIX,
  bonds: BOND_SYMBOL_PREFIX,
  // Shares `INDEX:` with the Yahoo indices; `getSymbolVenue` tells them apart by ticker.
  breadth: MARKET_BREADTH_SYMBOL_PREFIX,
};

export const VENUE_KLINES_ENDPOINT: Record<Venue, string> = {
  'binance-spot': '/api/binance',
  'bybit-spot': '/api/bybit',
  'binance-futures': '/api/binance/futures',
  'binance-coinm': '/api/binance/coinm',
  'bybit-futures': '/api/bybit?category=linear',
  'bybit-inverse': '/api/bybit?category=inverse',
  stocks: '/api/stocks',
  indices: '/api/stocks',
  // Forex, commodities and bonds reach the same Yahoo upstream through the same lake; the
  // storage venue is resolved server-side from the symbol (see lakeVenueForSymbol).
  forex: '/api/stocks',
  commodities: '/api/stocks',
  bonds: '/api/stocks',
  breadth: '/api/breadth',
  expression: '',
};

export const VENUE_EXCHANGE_LABEL: Record<Venue, string> = {
  'binance-spot': 'Binance',
  'bybit-spot': 'Bybit',
  'binance-futures': 'Binance Futures',
  'binance-coinm': 'Binance COIN-M Futures',
  'bybit-futures': 'Bybit Futures',
  'bybit-inverse': 'Bybit Inverse',
  stocks: 'Stocks',
  indices: 'Indices',
  forex: 'Forex',
  commodities: 'Commodities',
  bonds: 'Bonds',
  breadth: 'Market breadth',
  expression: 'Expression',
};

/**
 * The clock each venue's exchange keeps, for the chart's `Exchange` time-zone option.
 * Crypto books never close and are quoted in UTC; US equities and the indices built on
 * them run the New York session, and so do the Yahoo-fed forex/commodity/bond series,
 * whose day boundary is the New York close.
 */
export const VENUE_TIME_ZONE: Record<Venue, string> = {
  'binance-spot': 'Etc/UTC',
  'bybit-spot': 'Etc/UTC',
  'binance-futures': 'Etc/UTC',
  'binance-coinm': 'Etc/UTC',
  'bybit-futures': 'Etc/UTC',
  'bybit-inverse': 'Etc/UTC',
  stocks: 'America/New_York',
  indices: 'America/New_York',
  forex: 'America/New_York',
  commodities: 'America/New_York',
  bonds: 'America/New_York',
  // Built from US equity daily sessions.
  breadth: 'America/New_York',
  // A multi-symbol expression has no single exchange, so it keeps the neutral clock.
  expression: 'Etc/UTC',
};

export const getSymbolVenue = (symbol: string): Venue => {
  if (parseSymbolExpression(symbol)) return 'expression';
  if (isMarketBreadthChartSymbol(symbol)) return 'breadth';

  const match = (Object.entries(VENUE_PREFIXES) as [Venue, string][]).find(([, prefix]) =>
    symbol.startsWith(prefix),
  );
  return match ? match[0] : 'binance-spot';
};

/**
 * Every venue served by the Yahoo upstream through the market-data lake. This is the transport
 * fork: it selects the SSE relay over a direct exchange WebSocket, and makes candle responses
 * fail closed. It is deliberately NOT a statement about price precision — see isEquityVenue.
 */
const YAHOO_FINANCE_VENUES: ReadonlySet<Venue> = new Set<Venue>([
  'stocks',
  'indices',
  'forex',
  'commodities',
  'bonds',
]);

export const isYahooFinanceVenue = (venue: Venue) => YAHOO_FINANCE_VENUES.has(venue);

/**
 * Venues whose series the app derives from other series: a ratio expression or a market breadth
 * index. No provider holds a quote, ticker or profile for them, and no socket streams them, so
 * their HTTP response is the whole feed.
 */
export const isDerivedVenue = (venue: Venue) => venue === 'expression' || venue === 'breadth';

/**
 * Venues trading on a regulated equity tick ($0.01 at or above $1, $0.0001 below). Split out of
 * isYahooFinanceVenue because the two answers diverged the moment non-equity Yahoo venues
 * existed: applying the equity cap to forex renders EURUSD as "1.16".
 */
export const isEquityVenue = (venue: Venue) => venue === 'stocks' || venue === 'indices';

export const stripExchangePrefix = (symbol: string) =>
  symbol.slice((VENUE_PREFIXES[getSymbolVenue(symbol)] ?? '').length);

/** The exchange clock for a symbol — what the chart's `Exchange` time zone resolves to. */
export const getSymbolExchangeTimeZone = (symbol: string) => VENUE_TIME_ZONE[getSymbolVenue(symbol)];

/**
 * Minutes after local midnight when a venue's regular session opens, for venues whose hourly bars
 * count from that open rather than from the hour: US equities and their indices open at 09:30,
 * so their 1h bars start at :30 and their 4h-12h bars are UTC floors of those session hours.
 * Crypto bars are UTC floors. Forex, commodities and bonds are left out: their trading day opens
 * the evening before, which no session-open offset describes.
 */
const VENUE_SESSION_OPEN_MINUTES: Partial<Record<Venue, number>> = {
  stocks: 570,
  indices: 570,
};

export const getSymbolSessionOpenMinutes = (symbol: string): number | undefined =>
  VENUE_SESSION_OPEN_MINUTES[getSymbolVenue(symbol)];
