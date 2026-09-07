export type QuoteStatus = 'loading' | 'ready' | 'stale' | 'unavailable' | 'unsupported';

export type WatchlistAsset = {
  symbol: string;
  displaySymbol?: string;
  quoteRequest?: { venue: 'stocks' | 'binance'; symbol: string } | null;
  name: string;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  quoteStatus: QuoteStatus;
  receivedAt?: number;
  quoteTime?: number;
  source?: string;
  marketSession?: 'pre' | 'regular' | 'post' | 'closed';
  decimals: number;
  badge: string;
  badgeColor: 'red' | 'cyan' | 'teal' | 'blue' | 'green' | 'pale' | 'black' | 'orange' | 'purple';
  badgeTextColor?: 'light' | 'dark';
  delayed?: boolean;
  category: 'index' | 'stock' | 'crypto' | 'etf';
};

export type WatchlistSection = {
  id: string;
  title: string;
  data: WatchlistAsset[];
};

export type WatchlistTab = 'Watchlist' | 'Stocks' | 'Crypto' | 'ETFs';

export type WatchlistSort = 'default' | 'symbol' | 'change';
