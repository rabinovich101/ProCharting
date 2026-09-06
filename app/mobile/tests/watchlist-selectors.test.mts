import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_ASSETS } from '../features/watchlist/data/default-watchlist.ts';
import {
  buildWatchlistSections,
  formatChange,
  formatPercent,
  formatPrice,
} from '../features/watchlist/lib/watchlist-selectors.ts';
import type { WatchlistAsset, WatchlistTab } from '../features/watchlist/types/watchlist.ts';

function findAsset(symbol: string): WatchlistAsset {
  const asset = DEFAULT_ASSETS.find((candidate) => candidate.symbol === symbol);
  assert.ok(asset, `Missing demo asset: ${symbol}`);
  return asset;
}

test('initial Watchlist matches the reference market and stock grouping', () => {
  const sections = buildWatchlistSections(DEFAULT_ASSETS, 'Watchlist', '', 'default');
  assert.deepEqual(
    sections.map(({ title }) => title),
    ['', 'Stocks'],
  );
  assert.deepEqual(
    sections[0]?.data.map(({ symbol }) => symbol),
    ['SPX', 'DJI', 'DXY', 'NDQ', 'VIX', 'SPY', 'IWM', 'QQQ', 'RSP'],
  );
  assert.equal(sections[1]?.data[0]?.symbol, 'MSFT');
  assert.equal(sections[1]?.data.length, 12);
  assert.ok(sections.flatMap(({ data }) => data).every(({ category }) => category !== 'crypto'));
});

test('category tabs contain only their category and preserve seed order', () => {
  const categories: Record<Exclude<WatchlistTab, 'Watchlist'>, WatchlistAsset['category']> = {
    Stocks: 'stock',
    Crypto: 'crypto',
    ETFs: 'etf',
  };
  for (const tab of ['Stocks', 'Crypto', 'ETFs'] as const) {
    const actual = buildWatchlistSections(DEFAULT_ASSETS, tab, '', 'default').flatMap(
      ({ data }) => data,
    );
    assert.deepEqual(
      actual,
      DEFAULT_ASSETS.filter(({ category }) => category === categories[tab]),
    );
  }
});

test('search trims whitespace and matches company names or tickers without case sensitivity', () => {
  const microsoft = buildWatchlistSections(DEFAULT_ASSETS, 'Watchlist', '  miCRosoft  ', 'default');
  assert.deepEqual(
    microsoft.map(({ title }) => title),
    ['Stocks'],
  );
  assert.deepEqual(
    microsoft[0]?.data.map(({ symbol }) => symbol),
    ['MSFT'],
  );
  const apple = buildWatchlistSections(DEFAULT_ASSETS, 'Stocks', '  aApL ', 'default');
  assert.deepEqual(
    apple[0]?.data.map(({ symbol }) => symbol),
    ['AAPL'],
  );
  assert.deepEqual(buildWatchlistSections(DEFAULT_ASSETS, 'Watchlist', 'Bitcoin', 'default'), []);
  assert.deepEqual(buildWatchlistSections(DEFAULT_ASSETS, 'Stocks', 'missing-symbol', 'default'), []);
  assert.deepEqual(buildWatchlistSections([], 'Watchlist', '', 'default'), []);
});

test('sorting is stable, keeps section membership, and never mutates the seed', () => {
  const frozenAssets = Object.freeze(DEFAULT_ASSETS.map((asset) => Object.freeze({ ...asset })));
  const original = structuredClone(frozenAssets);
  const alphabetical = buildWatchlistSections(frozenAssets, 'Watchlist', '', 'symbol');
  assert.equal(alphabetical[0]?.data[0]?.symbol, 'DJI');
  assert.equal(alphabetical[1]?.data[0]?.symbol, 'AAPL');
  const byChange = buildWatchlistSections(frozenAssets, 'Watchlist', '', 'change');
  assert.equal(byChange[0]?.data[0]?.symbol, 'SPX');
  assert.equal(byChange[1]?.data[0]?.symbol, 'MSFT');
  assert.ok(byChange[0]?.data.every(({ category }) => category === 'index' || category === 'etf'));
  assert.ok(byChange[1]?.data.every(({ category }) => category === 'stock'));
  const tiedAssets = [findAsset('TSLA'), findAsset('AAPL')].map((asset) => ({
    ...asset,
    changePercent: 1,
  }));
  assert.deepEqual(
    buildWatchlistSections(tiedAssets, 'Stocks', '', 'change')[0]?.data.map(({ symbol }) => symbol),
    ['TSLA', 'AAPL'],
  );
  assert.deepEqual(frozenAssets, original);
});

test('equal symbols retain their original relative order', () => {
  const assets = [
    { ...findAsset('AAPL'), name: 'First listing' },
    { ...findAsset('AAPL'), name: 'Second listing' },
  ];
  assert.deepEqual(
    buildWatchlistSections(assets, 'Stocks', '', 'symbol')[0]?.data.map(({ name }) => name),
    ['First listing', 'Second listing'],
  );
});

test('prices and changes retain market-specific precision and use a true minus sign', () => {
  assert.equal(formatPrice({ ...findAsset('SPX'), price: 7718.6 }), '7,718.60');
  assert.equal(formatChange({ ...findAsset('SPX'), change: -29.11 }), '−29.11');
  assert.equal(formatPrice({ ...findAsset('DXY'), price: 99.159 }), '99.159');
  assert.equal(formatChange({ ...findAsset('DXY'), change: 0.158 }), '+0.158');
  assert.equal(formatPrice({ ...findAsset('DOGEBTC'), price: 0.00000113 }), '0.00000113');
  assert.equal(formatChange({ ...findAsset('DOGEBTC'), change: 0.00000001 }), '+0.00000001');
  assert.equal(formatChange({ ...findAsset('LTCBTC'), change: -0.000005 }), '−0.000005');
  assert.equal(formatPrice({ ...findAsset('SPX'), price: -1256.5 }), '−1,256.50');
  assert.equal(formatPrice({ ...findAsset('SPX'), price: 0 }), '0.00');
  assert.equal(formatPrice({ ...findAsset('SPX'), price: -0 }), '0.00');
  assert.equal(formatChange({ ...findAsset('SPX'), change: 0 }), '0.00');
  assert.equal(formatChange({ ...findAsset('SPX'), change: -0 }), '0.00');
});

test('percentages are percentage points with fixed precision and signless zero', () => {
  assert.equal(formatPercent(1), '+1.00%');
  assert.equal(formatPercent(-2.04), '−2.04%');
  assert.equal(formatPercent(0), '0.00%');
  assert.equal(formatPercent(-0), '0.00%');
  assert.equal(formatPercent(0.125), '+0.13%');
});

test('the catalog contains metadata and no manufactured quotes', () => {
  for (const asset of DEFAULT_ASSETS) {
    assert.equal(asset.price, null);
    assert.equal(asset.change, null);
    assert.equal(asset.changePercent, null);
    assert.equal(asset.receivedAt, undefined);
  }
  assert.equal(findAsset('ATOMUSD').quoteStatus, 'unsupported');
  assert.equal(findAsset('BTC.D').quoteStatus, 'unsupported');
});

test('missing quotes display placeholders and sort after gains, zero, and losses', () => {
  assert.equal(formatPrice(findAsset('AAPL')), '—');
  assert.equal(formatChange(findAsset('AAPL')), '—');
  assert.equal(formatPercent(null), '—');
  const assets = [
    findAsset('AAPL'),
    { ...findAsset('MSFT'), changePercent: -2 },
    { ...findAsset('NVDA'), changePercent: 0 },
    { ...findAsset('TSLA'), changePercent: 1 },
    findAsset('GOOG'),
  ];
  assert.deepEqual(
    buildWatchlistSections(assets, 'Stocks', '', 'change')[0]?.data.map(({ symbol }) => symbol),
    ['TSLA', 'NVDA', 'MSFT', 'AAPL', 'GOOG'],
  );
});
