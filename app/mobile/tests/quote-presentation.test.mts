import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeSuffix,
  inferDecimals,
  listingLabel,
  marketOpen,
  previousClose,
  quoteUnit,
  rangeReturn,
  signedNumber,
} from '../features/chart/lib/quote-presentation.ts';
import type { WatchlistAsset } from '../features/watchlist/types/watchlist.ts';

const stock: WatchlistAsset = {
  symbol: 'AAPL',
  name: 'Apple Inc.',
  price: 212.34,
  change: -1.25,
  changePercent: -0.59,
  quoteStatus: 'ready',
  marketSession: 'closed',
  decimals: 2,
  badge: 'A',
  badgeColor: 'black',
  category: 'stock',
};
const pair: WatchlistAsset = {
  ...stock,
  symbol: 'BTCUSDT',
  name: 'Bitcoin / TetherUS',
  marketSession: undefined,
  category: 'crypto',
};

test('the unit is the dollar for the lake and the quote asset for a pair', () => {
  assert.equal(quoteUnit(stock), 'USD');
  assert.equal(quoteUnit(pair), 'USDT');
  assert.equal(quoteUnit({ ...pair, symbol: 'ETHBTC' }), 'BTC');
  assert.equal(quoteUnit({ ...pair, symbol: 'DOGEFDUSD' }), 'FDUSD');
  assert.equal(quoteUnit({ ...pair, unit: 'EUR' }), 'EUR');
  assert.equal(quoteUnit({ ...pair, symbol: 'MYSTERY' }), '');
});

test('a pair changes over 24 hours, a stock over today', () => {
  assert.equal(changeSuffix(stock), 'today');
  assert.equal(changeSuffix(pair), '24h');
});

test('the listing line prefers the exchange search supplied', () => {
  assert.equal(listingLabel(stock), 'Stock');
  assert.equal(listingLabel({ ...stock, exchange: 'NASDAQ' }), 'NASDAQ');
  assert.equal(listingLabel({ ...stock, category: 'etf' }), 'ETF');
});

test('a pair is always open, a stock only in its regular session, an unquoted row unknown', () => {
  assert.equal(marketOpen(pair), true);
  assert.equal(marketOpen({ ...pair, price: null }), null);
  assert.equal(marketOpen(stock), false);
  assert.equal(marketOpen({ ...stock, marketSession: 'regular' }), true);
  assert.equal(marketOpen({ ...stock, marketSession: undefined }), null);
});

test('the previous close is the quote less its change, and nothing without a quote', () => {
  assert.ok(Math.abs((previousClose(stock) ?? 0) - 213.59) < 1e-9);
  assert.equal(previousClose({ ...stock, price: null, change: null }), null);
});

test('the range return runs first open to last close and needs two bars', () => {
  const candles = [
    { time: 1, open: 100, high: 101, low: 99, close: 100.5 },
    { time: 2, open: 100.5, high: 103, low: 100, close: 90 },
  ];
  assert.deepEqual(rangeReturn(candles), { change: -10, percent: -10, direction: 'down' });
  assert.equal(rangeReturn(candles.slice(0, 1)), null);
  assert.equal(rangeReturn([]), null);
});

test('signed numbers carry an explicit sign and a typographic minus', () => {
  assert.equal(signedNumber(1.5, 2), '+1.50');
  assert.equal(signedNumber(-0.004, 2), '−0.00');
  assert.equal(inferDecimals(77_000), 2);
  assert.equal(inferDecimals(3.2), 3);
  assert.equal(inferDecimals(0.05), 5);
  assert.equal(inferDecimals(0.00001), 8);
});
