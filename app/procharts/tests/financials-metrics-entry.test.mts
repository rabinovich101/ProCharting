import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getMetricsEntry } from '../features/financials/lib/metrics-entry.ts';

test('every venue but stocks is disabled without waiting for asset details', () => {
  for (const venue of [
    'binance-spot',
    'bybit-spot',
    'binance-futures',
    'binance-coinm',
    'bybit-futures',
    'bybit-inverse',
    'indices',
    'forex',
    'commodities',
    'bonds',
    'breadth',
    'expression',
  ] as const) {
    assert.equal(getMetricsEntry(venue, undefined), null, venue);
    // A stray instrument (a stale details entry) never turns a non-stock venue on.
    assert.equal(getMetricsEntry(venue, { type: 'stock', typespecs: ['common'] }), null, venue);
  }
});

test('a stock without an instrument offers Financials and lets the route decide', () => {
  // Details still loading, Finnhub failing, an untyped or missing directory row.
  assert.equal(getMetricsEntry('stocks', undefined), 'financials');
  assert.equal(getMetricsEntry('stocks', null), 'financials');
});

test('companies, depositary receipts and closed-end funds get Financials', () => {
  assert.equal(getMetricsEntry('stocks', { type: 'stock', typespecs: ['common'] }), 'financials');
  assert.equal(
    getMetricsEntry('stocks', { type: 'stock', typespecs: ['preferred'] }),
    'financials',
  );
  // A depositary receipt's typespecs are empty, a real answer and not "unknown".
  assert.equal(getMetricsEntry('stocks', { type: 'dr', typespecs: [] }), 'financials');
  assert.equal(getMetricsEntry('stocks', { type: 'fund', typespecs: ['closedend'] }), 'financials');
});

test('ETFs, mutual funds and ETNs get Profile', () => {
  assert.equal(getMetricsEntry('stocks', { type: 'fund', typespecs: ['etf'] }), 'profile');
  assert.equal(getMetricsEntry('stocks', { type: 'fund', typespecs: ['mutual'] }), 'profile');
  // TradingView lists some ETFs as a stock with the fund and etf typespecs.
  assert.equal(getMetricsEntry('stocks', { type: 'stock', typespecs: ['fund', 'etf'] }), 'profile');
  assert.equal(getMetricsEntry('stocks', { type: 'structured', typespecs: ['etn'] }), 'profile');
});

test('any other TradingView type has no metrics', () => {
  assert.equal(getMetricsEntry('stocks', { type: 'structured', typespecs: [] }), null);
  assert.equal(getMetricsEntry('stocks', { type: 'index', typespecs: [] }), null);
  assert.equal(getMetricsEntry('stocks', { type: 'warrant', typespecs: [] }), null);
});
