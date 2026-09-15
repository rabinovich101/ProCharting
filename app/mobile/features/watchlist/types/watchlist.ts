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
  /** Listing venue when search supplied one; the symbol page shows it instead of the kind. */
  exchange?: string;
  /** Unit beside the hero price; derived from the symbol when absent. */
  unit?: string;
};

export type WatchlistSection = {
  id: string;
  title: string;
  data: WatchlistAsset[];
};

export type WatchlistSort = 'default' | 'symbol' | 'change';
