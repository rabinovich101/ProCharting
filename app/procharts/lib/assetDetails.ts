export type AssetType = 'stock' | 'crypto' | 'futures';

export type AssetDetailFieldKey =
  | 'marketCap'
  | 'peRatioTtm'
  | 'epsTtm'
  | 'dividendYield'
  | 'beta'
  | 'fiftyTwoWeekHigh'
  | 'fiftyTwoWeekLow'
  | 'sharesOutstanding'
  | 'fullyDilutedMarketCap'
  | 'volume24h'
  | 'volumeToMarketCap'
  | 'allTimeHigh'
  | 'circulatingSupply'
  | 'totalSupply'
  | 'maxSupply'
  | 'openInterest'
  | 'contractType'
  | 'contractSize'
  | 'settlementAsset'
  | 'fundingRate'
  | 'nextFundingTime'
  | 'tickSize'
  | 'expiryTime';

export type AssetDetailFormat =
  | 'compact'
  | 'compactCurrency'
  | 'decimal'
  | 'dateTime'
  | 'percent'
  | 'priceCurrency'
  | 'ratio'
  | 'text';

export interface AssetDetailFieldDefinition {
  key: AssetDetailFieldKey;
  label: string;
  format: AssetDetailFormat;
  suffix?: 'base';
}

export interface AssetDetailStandard {
  label: string;
  marketDescription: string;
  fields: readonly AssetDetailFieldDefinition[];
}

export type AssetPerformancePeriod = '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '3Y' | '5Y';

/** `performance` is TradingView's stock "Performance" block; `returns` is its ETF/fund "Returns". */
export type AssetPerformanceKind = 'performance' | 'returns';

/** Percent returns keyed by period; `null` is a period with no value (the tile shows a dash). */
export type AssetPerformanceValues = Partial<Record<AssetPerformancePeriod, number | null>>;

/**
 * The details pane's Performance / Returns tiles.
 *
 * `price` is computed from daily bars. `total` is the NAV total return the symbol directory stores,
 * present only for `returns` when at least one period has a value -- the pane hides its
 * Price/Total toggle when it is `null`.
 */
export interface AssetPerformance {
  kind: AssetPerformanceKind;
  price: AssetPerformanceValues;
  total: AssetPerformanceValues | null;
}

/** The tiles each kind shows, in display order. */
export const ASSET_PERFORMANCE_PERIODS = {
  performance: ['1W', '1M', '3M', '6M', 'YTD', '1Y'],
  returns: ['1M', '3M', 'YTD', '1Y', '3Y', '5Y'],
} as const satisfies Record<AssetPerformanceKind, readonly AssetPerformancePeriod[]>;

export interface AssetDetails {
  assetType: AssetType;
  base: string;
  /**
   * Sector and industry, when the symbol directory carries them.
   *
   * Deliberately its own field rather than two more entries in `fields`: everything in that map is
   * rendered as a row of the key-stats table, and classification belongs on the identity line under
   * the company name. Absent means "no classification" -- the details pane then keeps the
   * per-asset-class description it has always shown, which is why this is optional rather than a
   * pair of nulls.
   */
  classification?: { sector: string | null; industry: string | null };
  currency: string;
  fields: Partial<Record<AssetDetailFieldKey, number | string | null>>;
  /**
   * TradingView's `type` (`stock`, `fund`, `dr`, `structured`, ...) and `typespecs` (`etf`,
   * `closedend`, `etn`, ...) from the symbol directory row, stocks venue only.
   *
   * The details header's Metrics menu reads it: Financials for a stock or a depositary receipt,
   * Profile for an ETF or a mutual fund. Absent when the row is missing, untyped (`typespecs` never
   * written) or the lookup failed -- the menu then offers Financials and the financials route decides.
   * `typespecs: []` is a real answer (a depositary receipt), never a stand-in for "unknown".
   */
  instrument?: { type: string; typespecs: string[] };
  /**
   * Performance / Returns tiles, stocks venue only.
   *
   * Its own field for the same reason as `classification`: everything in `fields` renders as a
   * key-stats row. Absent when the daily bars could not be read, so the pane omits the block.
   */
  performance?: AssetPerformance;
  /**
   * The unit of `priceCurrency` fields, when it is not `currency`. Only futures set it: an inverse
   * contract quotes in USD but reports turnover and open interest in the coin it settles in.
   */
  priceCurrency?: string;
  quote?: {
    change: number;
    changePercent: number;
    high: number;
    last: number;
    low: number;
    quoteVolume: number;
    volume: number;
  };
  symbol: string;
  updatedAt: number;
}

export const ASSET_DETAIL_STANDARDS: Record<AssetType, AssetDetailStandard> = {
  stock: {
    label: 'Stock key stats',
    marketDescription: 'Stocks · Equity',
    fields: [
      { key: 'marketCap', label: 'Market capitalization', format: 'compactCurrency' },
      { key: 'peRatioTtm', label: 'P/E ratio (TTM)', format: 'decimal' },
      { key: 'epsTtm', label: 'Basic EPS (TTM)', format: 'priceCurrency' },
      { key: 'dividendYield', label: 'Dividend yield (indicated)', format: 'percent' },
      { key: 'beta', label: 'Beta (1Y)', format: 'decimal' },
      { key: 'fiftyTwoWeekHigh', label: '52-week high', format: 'priceCurrency' },
      { key: 'fiftyTwoWeekLow', label: '52-week low', format: 'priceCurrency' },
      { key: 'sharesOutstanding', label: 'Shares outstanding', format: 'compact' },
    ],
  },
  crypto: {
    label: 'Crypto key stats',
    marketDescription: 'Crypto · Spot',
    fields: [
      { key: 'marketCap', label: 'Market capitalization', format: 'compactCurrency' },
      {
        key: 'fullyDilutedMarketCap',
        label: 'Fully diluted market cap',
        format: 'compactCurrency',
      },
      { key: 'volume24h', label: 'Trading volume (24h)', format: 'compactCurrency' },
      { key: 'volumeToMarketCap', label: 'Volume / Market Cap', format: 'ratio' },
      { key: 'allTimeHigh', label: 'All-time high', format: 'priceCurrency' },
      { key: 'circulatingSupply', label: 'Circulating supply', format: 'compact', suffix: 'base' },
      { key: 'totalSupply', label: 'Total supply', format: 'compact', suffix: 'base' },
      { key: 'maxSupply', label: 'Max supply', format: 'compact', suffix: 'base' },
    ],
  },
  futures: {
    label: 'Contract highlights',
    marketDescription: 'Futures · Contract',
    fields: [
      { key: 'volume24h', label: 'Volume (24h)', format: 'compactCurrency' },
      { key: 'openInterest', label: 'Open interest', format: 'compactCurrency' },
      { key: 'contractType', label: 'Contract type', format: 'text' },
      { key: 'contractSize', label: 'Contract size', format: 'text' },
      { key: 'settlementAsset', label: 'Settlement asset', format: 'text' },
      { key: 'fundingRate', label: 'Funding rate', format: 'percent' },
      { key: 'nextFundingTime', label: 'Next funding', format: 'dateTime' },
      { key: 'tickSize', label: 'Minimum tick', format: 'priceCurrency' },
      { key: 'expiryTime', label: 'Expiry', format: 'dateTime' },
    ],
  },
};

const FUTURES_VENUES = new Set([
  'binance-futures',
  'binance-coinm',
  'bybit-futures',
  'bybit-inverse',
]);

/**
 * The venues `/api/asset-details` has a provider for: Finnhub stocks, CoinGecko spot and the
 * Binance/Bybit contract APIs. The route rejects every other venue with 400, so the client asks
 * only for these and the details pane draws a key-stats band only for these. Forex, commodities
 * and bonds are Yahoo-charted but no provider serves their stats; indices, market breadth and
 * ratio expressions have none either.
 */
export const ASSET_DETAILS_VENUES: ReadonlySet<string> = new Set([
  'stocks',
  'binance-spot',
  'bybit-spot',
  ...FUTURES_VENUES,
]);

const YAHOO_NON_CRYPTO_VENUES = new Set(['stocks', 'forex', 'commodities', 'bonds']);

export const getAssetTypeForVenue = (venue: string): AssetType => {
  if (YAHOO_NON_CRYPTO_VENUES.has(venue)) return 'stock';
  if (FUTURES_VENUES.has(venue)) return 'futures';
  return 'crypto';
};
