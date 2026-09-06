export type WatchlistAsset = {
  symbol: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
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
