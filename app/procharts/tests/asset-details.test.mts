import assert from 'node:assert/strict';
import { formatAssetDetailValue } from '../features/chart/lib/widgetbar-format';
import {
  ASSET_DETAIL_STANDARDS,
  ASSET_DETAILS_VENUES,
  getAssetTypeForVenue,
} from '../lib/assetDetails';
import {
  normalizeCryptoDetails,
  normalizeFuturesDetails,
  normalizeStockDetails,
} from '../lib/assetDetailsProviders';

assert.equal(getAssetTypeForVenue('stocks'), 'stock');
assert.equal(getAssetTypeForVenue('binance-spot'), 'crypto');
assert.equal(getAssetTypeForVenue('binance-futures'), 'futures');
assert.equal(getAssetTypeForVenue('bybit-inverse'), 'futures');
// The route serves exactly these venues and the client asks for no other. Yahoo forex, commodity
// and bond symbols chart through the stock route, but a details request for one is a 400 on every
// poll, and the details pane must not draw a key-stats band that nothing can fill.
assert.deepEqual(
  [...ASSET_DETAILS_VENUES].sort(),
  ['binance-coinm', 'binance-futures', 'binance-spot', 'bybit-futures', 'bybit-inverse', 'bybit-spot', 'stocks'],
);
for (const venue of ['forex', 'commodities', 'bonds', 'indices', 'breadth', 'expression']) {
  assert.equal(ASSET_DETAILS_VENUES.has(venue), false, `${venue} has no asset-details provider`);
}
assert.equal(ASSET_DETAIL_STANDARDS.stock.fields[0]?.key, 'marketCap');
assert.equal(ASSET_DETAIL_STANDARDS.crypto.fields[1]?.key, 'fullyDilutedMarketCap');
assert.equal(ASSET_DETAIL_STANDARDS.futures.label, 'Contract highlights');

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

// Shapes as api.bybit.com returned BTCUSD on 2026-09-27: turnover24h and openInterestValue are
// BTC, the tick is USD.
const bybitInverse = normalizeFuturesDetails({
  base: 'BTC',
  contractPayload: {
    result: {
      list: [
        {
          baseCoin: 'BTC',
          contractType: 'InversePerpetual',
          priceFilter: { tickSize: '0.10' },
          quoteCoin: 'USD',
          settleCoin: 'BTC',
          symbol: 'BTCUSD',
        },
      ],
    },
  },
  symbol: 'BTCUSD',
  tickerPayload: {
    result: {
      list: [
        {
          fundingRate: '0.00002945',
          highPrice24h: '85107.70',
          lastPrice: '84404.00',
          lowPrice24h: '83763.60',
          markPrice: '84404.00',
          openInterestValue: '5497.52',
          prevPrice24h: '84043.50',
          price24hPcnt: '0.004289',
          symbol: 'BTCUSD',
          turnover24h: '1387.3768',
          volume24h: '117403683',
        },
      ],
    },
  },
  venue: 'bybit-inverse',
});
const tickSizeField = ASSET_DETAIL_STANDARDS.futures.fields.find(
  (field) => field.key === 'tickSize',
)!;
const openInterestField = ASSET_DETAIL_STANDARDS.futures.fields.find(
  (field) => field.key === 'openInterest',
)!;
assert.equal(bybitInverse.currency, 'BTC');
assert.equal(bybitInverse.priceCurrency, 'USD');
assert.equal(
  formatAssetDetailValue(tickSizeField, bybitInverse.fields.tickSize, bybitInverse),
  '0.10 USD',
);
assert.equal(
  formatAssetDetailValue(openInterestField, bybitInverse.fields.openInterest, bybitInverse),
  '5.50 K BTC',
);
// Stocks and spot crypto set no `priceCurrency`; their prices keep `currency`.
const epsField = ASSET_DETAIL_STANDARDS.stock.fields.find((field) => field.key === 'epsTtm')!;
assert.equal(formatAssetDetailValue(epsField, stock.fields.epsTtm, stock), '8.30 USD');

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
// USD-M figures stay labelled with the margin asset.
assert.equal(futures.currency, 'USDT');

// Shapes as dapi.binance.com returned them on 2026-09-27: ticker/24hr and premiumIndex are
// one-element arrays, and exchangeInfo lists the quarterlies beside the perpetual.
const coinMContracts = {
  symbols: [
    {
      baseAsset: 'BTC',
      contractSize: 100,
      contractType: 'CURRENT_QUARTER',
      deliveryDate: 1_798_185_600_000,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }],
      marginAsset: 'BTC',
      quoteAsset: 'USD',
      symbol: 'BTCUSD_261225',
    },
    {
      baseAsset: 'BTC',
      contractSize: 100,
      contractType: 'PERPETUAL',
      deliveryDate: 4_133_404_800_000,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }],
      marginAsset: 'BTC',
      quoteAsset: 'USD',
      symbol: 'BTCUSD_PERP',
    },
  ],
};
const coinM = normalizeFuturesDetails({
  base: 'BTC',
  contractPayload: coinMContracts,
  openInterestPayload: { openInterest: '12387252', symbol: 'BTCUSD_PERP' },
  premiumPayload: [
    {
      lastFundingRate: '-0.00001006',
      markPrice: '84365.7',
      nextFundingTime: 1_790_524_800_000,
      symbol: 'BTCUSD_PERP',
    },
  ],
  symbol: 'BTCUSD_PERP',
  tickerPayload: [
    {
      baseVolume: '5693.2',
      highPrice: '85106.4',
      lastPrice: '84366.8',
      lowPrice: '83772.0',
      priceChange: '318.9',
      priceChangePercent: '0.379',
      symbol: 'BTCUSD_PERP',
      volume: '4813767',
    },
  ],
  venue: 'binance-coinm',
});
// Sized, priced and valued in USD, settled in BTC.
assert.equal(coinM.currency, 'USD');
assert.equal(coinM.fields.contractType, 'Perpetual');
assert.equal(coinM.fields.contractSize, '100 USD');
assert.equal(coinM.fields.settlementAsset, 'BTC');
assert.equal(coinM.fields.openInterest, 1_238_725_200);
assert.equal(coinM.fields.fundingRate, -0.001006);
assert.equal(coinM.fields.nextFundingTime, 1_790_524_800_000);
assert.equal(coinM.fields.expiryTime, undefined);
assert.equal(coinM.quote?.last, 84_366.8);

const coinMQuarterly = normalizeFuturesDetails({
  base: 'BTC',
  contractPayload: coinMContracts,
  openInterestPayload: { openInterest: '729024', symbol: 'BTCUSD_261225' },
  premiumPayload: [
    {
      lastFundingRate: '0.00000000',
      markPrice: '85495.1',
      nextFundingTime: 0,
      symbol: 'BTCUSD_261225',
    },
  ],
  symbol: 'BTCUSD_261225',
  tickerPayload: [{ baseVolume: '174.2', lastPrice: '85490.0', symbol: 'BTCUSD_261225' }],
  venue: 'binance-coinm',
});
assert.equal(coinMQuarterly.fields.contractType, 'Current quarter');
assert.equal(coinMQuarterly.fields.expiryTime, 1_798_185_600_000);
// A delivery contract pays no funding, so Binance's zero rate is not shown as 0.00%.
assert.equal(coinMQuarterly.fields.fundingRate, undefined);
assert.equal(coinMQuarterly.fields.nextFundingTime, undefined);

console.log('Asset detail standards and provider normalization passed');
