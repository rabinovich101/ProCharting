import assert from 'node:assert/strict';
import { ASSET_DETAIL_STANDARDS, getAssetTypeForVenue, hasAssetDetails } from '../lib/assetDetails';
import { VENUE_EXCHANGE_LABEL } from '../features/chart/lib/symbol-venue.ts';
import {
  normalizeCryptoDetails,
  normalizeFuturesDetails,
  normalizeStockDetails,
} from '../lib/assetDetailsProviders';

assert.equal(getAssetTypeForVenue('stocks'), 'stock');
assert.equal(getAssetTypeForVenue('binance-spot'), 'crypto');
assert.equal(getAssetTypeForVenue('binance-futures'), 'futures');
assert.equal(getAssetTypeForVenue('bybit-inverse'), 'futures');
assert.equal(ASSET_DETAIL_STANDARDS.stock.fields[0]?.key, 'marketCap');
assert.equal(ASSET_DETAIL_STANDARDS.crypto.fields[1]?.key, 'fullyDilutedMarketCap');
assert.equal(ASSET_DETAIL_STANDARDS.futures.label, 'Contract highlights');

// One list decides both whether the chart asks /api/asset-details and whether the route answers.
// Before it existed the chart kept its own skip list (derived venues + indices) and polled the route
// for forex, commodities and bonds, which the route rejected with a 400 on every poll while the
// panel printed the stock key-stats block as a column of em dashes.
assert.deepEqual(
  Object.keys(VENUE_EXCHANGE_LABEL).filter(hasAssetDetails).sort(),
  [
    'binance-coinm',
    'binance-futures',
    'binance-spot',
    'bybit-futures',
    'bybit-inverse',
    'bybit-spot',
    'stocks',
  ],
);
for (const venue of ['indices', 'forex', 'commodities', 'bonds', 'breadth', 'expression']) {
  assert.equal(hasAssetDetails(venue), false, `${venue} has no asset-details provider`);
}

const stock = normalizeStockDetails(
  'AAPL',
  'AAPL',
  {
    currency: 'USD',
    marketCapitalization: 4_640_000,
    shareOutstanding: 14_670,
    ticker: 'AAPL',
  },
  {
    symbol: 'AAPL',
    metric: {
      '52WeekHigh': 315.47,
      '52WeekLow': 169.21,
      beta: 1.25,
      dividendYieldIndicatedAnnual: 0.34,
      epsTTM: 8.3,
      peTTM: 38.25,
    },
  },
  'USD',
);
assert.equal(stock.assetType, 'stock');
assert.equal(stock.currency, 'USD');
assert.equal(stock.fields.marketCap, 4_640_000_000_000);
assert.equal(stock.fields.sharesOutstanding, 14_670_000_000);
assert.equal(stock.fields.peRatioTtm, 38.25);

const crossListedStock = normalizeStockDetails(
  'SKHY',
  'SKHY',
  {
    currency: 'KRW',
    marketCapitalization: 1_204_814_635,
    shareOutstanding: 730.49,
    ticker: '000660.KS',
  },
  {
    symbol: '000660.KS',
    metric: {
      '52WeekHigh': 2_987_000,
      epsTTM: 105_907.8527,
      peTTM: 14.5885,
    },
  },
  'USD',
);
assert.equal(crossListedStock.currency, 'USD');
assert.deepEqual(
  crossListedStock.fields,
  {},
  'fundamentals from a different listing must not be combined with the chart price',
);

const subunitMismatchStock = normalizeStockDetails(
  'TEST.L',
  'TEST',
  { currency: 'GBP', marketCapitalization: 10, ticker: 'TEST.L' },
  { symbol: 'TEST.L', metric: { peTTM: 12 } },
  'GBp',
);
assert.equal(subunitMismatchStock.currency, 'GBp');
assert.deepEqual(
  subunitMismatchStock.fields,
  {},
  'case-sensitive market units such as GBp and GBP must remain distinct',
);

const unverifiedProfileStock = normalizeStockDetails(
  'TEST',
  'TEST',
  { marketCapitalization: 10 },
  { metric: { peTTM: 12 } },
  'USD',
);
assert.deepEqual(
  unverifiedProfileStock.fields,
  {},
  'fundamentals without a provider currency must not be combined with a verified chart listing',
);

const missingMarketCurrencyStock = normalizeStockDetails(
  'TEST',
  'TEST',
  { currency: 'USD', marketCapitalization: 10, ticker: 'TEST' },
  { symbol: 'TEST', metric: { peTTM: 12 } },
  undefined,
);
assert.deepEqual(
  missingMarketCurrencyStock.fields,
  {},
  'fundamentals must remain hidden when the authoritative chart currency is unavailable',
);

const wrongClassStock = normalizeStockDetails(
  'BRK-B',
  'BRK-B',
  { currency: 'USD', marketCapitalization: 1_000_000, ticker: 'BRK.A' },
  {
    symbol: 'BRK.A',
    metric: { '52WeekHigh': 806_102.8, epsTTM: 59_668.8094, peTTM: 11.3883 },
  },
  'USD',
);
assert.equal(wrongClassStock.currency, 'USD');
assert.deepEqual(
  wrongClassStock.fields,
  {},
  'same-currency fundamentals from a different share class must be rejected',
);

const matchingClassAliasStock = normalizeStockDetails(
  'BRK-A',
  'BRK-A',
  { currency: 'USD', marketCapitalization: 1_000_000, ticker: 'BRK.A' },
  { symbol: 'BRK.A', metric: { peTTM: 11.4 } },
  'USD',
);
assert.equal(matchingClassAliasStock.fields.peRatioTtm, 11.4);

const mismatchedMetricStock = normalizeStockDetails(
  'AAPL',
  'AAPL',
  { currency: 'USD', marketCapitalization: 4_640_000, ticker: 'AAPL' },
  { symbol: 'MSFT', metric: { peTTM: 32 } },
  'USD',
);
assert.deepEqual(
  mismatchedMetricStock.fields,
  {},
  'a mismatched metric response must not be blessed by a matching profile response',
);

const profileOnlyStock = normalizeStockDetails(
  'AAPL',
  'AAPL',
  { currency: 'USD', marketCapitalization: 4_640_000, ticker: 'AAPL' },
  {},
  'USD',
);
assert.equal(profileOnlyStock.fields.marketCap, 4_640_000_000_000);

const crypto = normalizeCryptoDetails('BTCUSDT', 'BTC', [
  {
    ath: 126_272,
    circulating_supply: 20_050_000,
    current_price: 64_100,
    fully_diluted_valuation: 1_350_000_000_000,
    high_24h: 64_800,
    low_24h: 62_900,
    market_cap: 1_000_000,
    max_supply: null,
    price_change_24h: 100,
    price_change_percentage_24h: 0.15,
    total_supply: 20_050_000,
    total_volume: 25_000,
  },
]);
assert.equal(crypto.assetType, 'crypto');
assert.equal(crypto.fields.volumeToMarketCap, 0.025);
assert.equal(crypto.fields.maxSupply, undefined);
assert.equal(crypto.quote?.last, 64_100);

const futures = normalizeFuturesDetails({
  base: 'BTC',
  contractPayload: {
    symbols: [
      {
        contractType: 'PERPETUAL',
        filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }],
        marginAsset: 'USDT',
        symbol: 'BTCUSDT',
      },
    ],
  },
  openInterestPayload: { openInterest: '100000' },
  premiumPayload: {
    lastFundingRate: '0.0001',
    markPrice: '64100',
    nextFundingTime: 1_783_785_600_000,
  },
  symbol: 'BTCUSDT',
  tickerPayload: {
    highPrice: '64800',
    lastPrice: '64100',
    lowPrice: '62900',
    priceChange: '115.5',
    priceChangePercent: '0.18',
    quoteVolume: '2100000000',
    symbol: 'BTCUSDT',
    volume: '32760',
  },
  venue: 'binance-futures',
});
assert.equal(futures.assetType, 'futures');
assert.equal(futures.fields.openInterest, 6_410_000_000);
assert.equal(futures.fields.fundingRate, 0.01);
assert.equal(futures.fields.tickSize, 0.1);
assert.equal(futures.quote?.last, 64_100);

console.log('Asset detail standards and provider normalization passed');
