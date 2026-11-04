import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_RECENT_SYMBOLS,
  addRecentSymbol,
  sanitizeRecentSymbols,
} from '../features/chart/lib/symbol-search-recents.ts';
import type { SymbolSearchOption } from '../features/chart/types/market.ts';

const option = (symbol: string, name = symbol): SymbolSearchOption => ({
  symbol,
  base: symbol,
  quote: '',
  name,
  exchange: 'NASDAQ',
  tags: ['stocks'],
  categories: ['stocks'],
  color: '#fff',
});

test('addRecentSymbol puts the pick first and drops its older entry', () => {
  const recents = [option('STOCK:MSFT'), option('STOCK:AAPL', 'stale'), option('BTCUSDT')];

  const next = addRecentSymbol(recents, option('STOCK:AAPL', 'Apple Inc.'));

  assert.deepEqual(
    next.map((entry) => entry.symbol),
    ['STOCK:AAPL', 'STOCK:MSFT', 'BTCUSDT'],
  );
  assert.equal(next[0]!.name, 'Apple Inc.');
  assert.equal(recents.length, 3, 'the input list is not mutated');
});

test('addRecentSymbol keeps only the newest entries', () => {
  const full = Array.from({ length: MAX_RECENT_SYMBOLS }, (_, index) => option(`STOCK:S${index}`));

  const next = addRecentSymbol(full, option('STOCK:NEW'));

  assert.equal(MAX_RECENT_SYMBOLS, 100);
  assert.equal(next.length, MAX_RECENT_SYMBOLS);
  assert.equal(next[0]!.symbol, 'STOCK:NEW');
  assert.equal(next.at(-1)!.symbol, `STOCK:S${MAX_RECENT_SYMBOLS - 2}`);
});

test('sanitizeRecentSymbols survives whatever localStorage holds and caps the list', () => {
  assert.deepEqual(sanitizeRecentSymbols('not an array'), []);
  assert.deepEqual(sanitizeRecentSymbols([null, 7, {}, { symbol: '' }]), []);

  const stored = Array.from({ length: MAX_RECENT_SYMBOLS + 5 }, (_, index) =>
    option(`STOCK:S${index}`),
  );
  const parsed = sanitizeRecentSymbols(JSON.parse(JSON.stringify(stored)));

  assert.equal(parsed.length, MAX_RECENT_SYMBOLS);
  assert.deepEqual(parsed[0], stored[0]);
});
