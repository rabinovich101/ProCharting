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

const YAHOO_NON_CRYPTO_VENUES = new Set(['stocks', 'forex', 'commodities', 'bonds']);

export const getAssetTypeForVenue = (venue: string): AssetType => {
  if (YAHOO_NON_CRYPTO_VENUES.has(venue)) return 'stock';
  if (FUTURES_VENUES.has(venue)) return 'futures';
  return 'crypto';
};

/**
 * The venues `/api/asset-details` has a provider for: Finnhub for stocks, CoinGecko for spot,
 * the exchange itself for futures. The route accepts exactly these, and the chart skips the
 * request and the key-stats block for every other venue.
 *
 * Indices, forex, commodities and bonds are Yahoo-served but have no fundamentals: nothing in
 * the stock standard (market cap, P/E, EPS, dividend yield, beta, shares) applies to a yield or
 * a currency pair, and Yahoo's chart metadata carries `fiftyTwoWeekLow: 0` placeholders for the
 * yields. Breadth and expression series are derived locally and have no provider at all.
 */
const ASSET_DETAIL_VENUES: ReadonlySet<string> = new Set([
  'stocks',
  'binance-spot',
  'bybit-spot',
  ...FUTURES_VENUES,
]);

export const hasAssetDetails = (venue: string) => ASSET_DETAIL_VENUES.has(venue);
