import assert from 'node:assert/strict';
import { ASSET_DETAIL_STANDARDS, getAssetTypeForVenue } from '../lib/assetDetails';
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

const stock = normalizeStockDetails(
  'AAPL',
  'AAPL',
  { currency: 'USD', marketCapitalization: 4_640_000, shareOutstanding: 14_670 },
  {
    metric: {
      '52WeekHigh': 315.47,
      '52WeekLow': 169.21,
      beta: 1.25,
      dividendYieldIndicatedAnnual: 0.34,
      epsTTM: 8.3,
      peTTM: 38.25,
    },
  },
);
assert.equal(stock.assetType, 'stock');
assert.equal(stock.fields.marketCap, 4_640_000_000_000);
assert.equal(stock.fields.sharesOutstanding, 14_670_000_000);
assert.equal(stock.fields.peRatioTtm, 38.25);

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
