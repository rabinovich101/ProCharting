import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_WATCHLIST_SYMBOL_META,
  addWatchlistSymbol,
  moveWatchlistSymbol,
  reorderWatchlistSection,
  removeWatchlistSymbol,
  resolveWatchlistImportSymbols,
  sanitizeWatchlistSymbolMeta,
  upsertWatchlistSymbolMeta,
  watchlistHasSymbol,
  watchlistSymbolSet,
} from '../features/chart/lib/watchlist-symbols.ts';
import type { SymbolSearchOption } from '../features/chart/types/market.ts';
import type { WatchlistList, WatchlistSection } from '../features/chart/types/watchlist.ts';

const section = (id: string, symbols: string[], collapsed = false): WatchlistSection => ({
  id,
  name: id,
  collapsed,
  symbols,
});

const list = (id: string, sections: WatchlistSection[]): WatchlistList => ({
  id,
  name: id,
  shared: false,
  createdAt: 1,
  updatedAt: 1,
  sections,
});

const option = (symbol: string, name = symbol): SymbolSearchOption => ({
  symbol,
  base: symbol,
  quote: '',
  name,
  exchange: 'NASDAQ',
  tags: ['stocks'],
  categories: ['stocks'],
  color: '#123456',
});

test('addWatchlistSymbol appends to the last section of the active list', () => {
  const lists = [
    list('a', [section('one', ['BTCUSDT']), section('two', ['ETHUSDT'])]),
    list('b', [section('other', [])]),
  ];

  const next = addWatchlistSymbol(lists, 'a', 'STOCK:NVDA', 99);

  assert.deepEqual(next[0]!.sections[1]!.symbols, ['ETHUSDT', 'STOCK:NVDA']);
  assert.deepEqual(next[0]!.sections[0]!.symbols, ['BTCUSDT'], 'earlier sections untouched');
  assert.equal(next[0]!.updatedAt, 99);
  assert.equal(next[1], lists[1], 'other lists are left alone');
});

test('addWatchlistSymbol un-collapses the section it adds into', () => {
  const lists = [list('a', [section('one', ['BTCUSDT'], true)])];

  const next = addWatchlistSymbol(lists, 'a', 'STOCK:NVDA');

  assert.equal(next[0]!.sections[0]!.collapsed, false);
});

test('addWatchlistSymbol creates a section when the list has none', () => {
  const lists = [list('a', [])];

  const next = addWatchlistSymbol(lists, 'a', 'STOCK:NVDA', 7);

  assert.equal(next[0]!.sections.length, 1);
  assert.deepEqual(next[0]!.sections[0]!.symbols, ['STOCK:NVDA']);
  assert.equal(next[0]!.sections[0]!.id, 'section-7');
});

test('addWatchlistSymbol never duplicates, wherever the symbol already sits', () => {
  const lists = [list('a', [section('one', ['STOCK:NVDA']), section('two', [])])];

  const next = addWatchlistSymbol(lists, 'a', 'STOCK:NVDA');

  assert.deepEqual(next[0]!.sections[0]!.symbols, ['STOCK:NVDA']);
  assert.deepEqual(next[0]!.sections[1]!.symbols, []);
  assert.equal(next[0]!.updatedAt, 1, 'a no-op does not bump updatedAt');
});

test('addWatchlistSymbol on a missing list id is a no-op', () => {
  const lists = [list('a', [section('one', [])])];

  assert.deepEqual(addWatchlistSymbol(lists, 'nope', 'STOCK:NVDA'), lists);
});

test('removeWatchlistSymbol drops the symbol but keeps the sections', () => {
  const lists = [list('a', [section('one', ['BTCUSDT', 'STOCK:NVDA']), section('two', ['STOCK:NVDA'])])];

  const next = removeWatchlistSymbol(lists, 'a', 'STOCK:NVDA', 42);

  assert.deepEqual(next[0]!.sections[0]!.symbols, ['BTCUSDT']);
  assert.deepEqual(next[0]!.sections[1]!.symbols, []);
  assert.equal(next[0]!.sections.length, 2, 'an emptied section is not deleted');
  assert.equal(next[0]!.updatedAt, 42);
});

test('removeWatchlistSymbol is a no-op when the symbol is not on the list', () => {
  const lists = [list('a', [section('one', ['BTCUSDT'])])];

  const next = removeWatchlistSymbol(lists, 'a', 'STOCK:NVDA');

  assert.deepEqual(next[0]!.sections[0]!.symbols, ['BTCUSDT']);
  assert.equal(next[0]!.updatedAt, 1);
});

test('watchlistSymbolSet and watchlistHasSymbol span every section', () => {
  const active = list('a', [section('one', ['BTCUSDT']), section('two', ['STOCK:NVDA'])]);

  assert.deepEqual([...watchlistSymbolSet(active)].sort(), ['BTCUSDT', 'STOCK:NVDA']);
  assert.equal(watchlistHasSymbol(active, 'STOCK:NVDA'), true);
  assert.equal(watchlistHasSymbol(active, 'STOCK:AAPL'), false);
  assert.equal(watchlistSymbolSet(undefined).size, 0);
});

test('reorderWatchlistSection moves a section before or after another section', () => {
  const lists = [list('a', [section('one', []), section('two', []), section('three', [])])];

  const before = reorderWatchlistSection(lists, 'a', 'three', 'one', 'before', 41);
  assert.deepEqual(before[0]!.sections.map((entry) => entry.id), ['three', 'one', 'two']);
  assert.equal(before[0]!.updatedAt, 41);

  const after = reorderWatchlistSection(before, 'a', 'three', 'two', 'after', 42);
  assert.deepEqual(after[0]!.sections.map((entry) => entry.id), ['one', 'two', 'three']);
  assert.equal(after[0]!.updatedAt, 42);
});

test('reorderWatchlistSection leaves current, missing, and unrelated positions untouched', () => {
  const other = list('b', [section('other', [])]);
  const lists = [list('a', [section('one', []), section('two', [])]), other];

  const adjacentNoop = reorderWatchlistSection(lists, 'a', 'one', 'two', 'before', 9);
  assert.equal(adjacentNoop[0], lists[0], 'a drop at the current boundary is a no-op');
  assert.equal(reorderWatchlistSection(lists, 'a', 'one', 'missing', 'after')[0], lists[0]);
  assert.equal(reorderWatchlistSection(lists, 'missing', 'one', 'two', 'after')[0], lists[0]);
  assert.equal(adjacentNoop[1], other, 'other lists preserve identity');
});

test('moveWatchlistSymbol reorders rows within one section', () => {
  const lists = [list('a', [section('one', ['A', 'B', 'C'])])];

  const next = moveWatchlistSymbol(lists, 'a', 'one', 'C', 'one', 'A', 'before', 88);

  assert.deepEqual(next[0]!.sections[0]!.symbols, ['C', 'A', 'B']);
  assert.equal(next[0]!.updatedAt, 88);
});

test('moveWatchlistSymbol moves rows across sections and expands the destination', () => {
  const lists = [
    list('a', [section('one', ['A', 'B']), section('two', ['C'], true), section('three', [])]),
    list('b', [section('other', ['Z'])]),
  ];

  const before = moveWatchlistSymbol(lists, 'a', 'one', 'B', 'two', 'C', 'before', 90);
  assert.deepEqual(before[0]!.sections[0]!.symbols, ['A']);
  assert.deepEqual(before[0]!.sections[1]!.symbols, ['B', 'C']);
  assert.equal(before[0]!.sections[1]!.collapsed, false);
  assert.equal(before[1], lists[1], 'other lists preserve identity');

  const intoEmpty = moveWatchlistSymbol(before, 'a', 'two', 'C', 'three', null, 'after', 91);
  assert.deepEqual(intoEmpty[0]!.sections[1]!.symbols, ['B']);
  assert.deepEqual(intoEmpty[0]!.sections[2]!.symbols, ['C']);
  assert.equal(intoEmpty[0]!.updatedAt, 91);
});

test('moveWatchlistSymbol rejects invalid targets and current-position drops', () => {
  const lists = [list('a', [section('one', ['A', 'B']), section('two', [])])];

  assert.equal(moveWatchlistSymbol(lists, 'a', 'one', 'A', 'one', 'A', 'after')[0], lists[0]);
  assert.equal(moveWatchlistSymbol(lists, 'a', 'one', 'A', 'one', 'B', 'before')[0], lists[0]);
  assert.equal(moveWatchlistSymbol(lists, 'a', 'missing', 'A', 'two', null, 'after')[0], lists[0]);
  assert.equal(moveWatchlistSymbol(lists, 'a', 'one', 'A', 'missing', null, 'after')[0], lists[0]);
  assert.equal(moveWatchlistSymbol(lists, 'a', 'one', 'A', 'two', 'missing', 'after')[0], lists[0]);
});

test('upsertWatchlistSymbolMeta keeps one entry per symbol, newest first, capped', () => {
  const seeded = [option('STOCK:AAPL', 'stale'), option('STOCK:MSFT')];

  const next = upsertWatchlistSymbolMeta(seeded, option('STOCK:AAPL', 'Apple Inc.'));

  assert.equal(next.length, 2);
  assert.equal(next[0]!.name, 'Apple Inc.');
  assert.equal(next[1]!.symbol, 'STOCK:MSFT');

  const overflowing = Array.from({ length: MAX_WATCHLIST_SYMBOL_META }, (_, index) =>
    option(`STOCK:S${index}`)
  );
  assert.equal(upsertWatchlistSymbolMeta(overflowing, option('STOCK:NEW')).length, MAX_WATCHLIST_SYMBOL_META);
});

test('sanitizeWatchlistSymbolMeta survives whatever localStorage holds', () => {
  assert.deepEqual(sanitizeWatchlistSymbolMeta('not an array'), []);
  assert.deepEqual(sanitizeWatchlistSymbolMeta([null, 7, {}, { symbol: '' }]), []);

  const parsed = sanitizeWatchlistSymbolMeta([
    { symbol: 'STOCK:NVDA', name: 'NVIDIA', exchange: 'NASDAQ', tags: ['stocks', 3], categories: ['stocks'] },
    { symbol: 'STOCK:NVDA', name: 'duplicate' },
  ]);

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.name, 'NVIDIA');
  assert.deepEqual(parsed[0]!.tags, ['stocks'], 'non-string tags are dropped');
  assert.equal(parsed[0]!.base, 'STOCK:NVDA', 'missing fields fall back to the symbol');
  assert.equal(parsed[0]!.quote, '');
  assert.equal('iconUrl' in parsed[0]!, false, 'absent optionals stay absent');
});

test('an uploaded list reaches breadth rows only through their INDEX: symbol', () => {
  const row = (symbol: string, base: string): SymbolSearchOption => ({
    symbol,
    base,
    quote: '',
    name: base,
    exchange: '',
    tags: [],
    categories: [],
    color: '#fff',
  });
  // Breadth rows sit before remote stock rows in the live catalog, as they do in the workspace.
  const catalog = [
    row('STOCK:AAPL', 'AAPL'),
    row('INDEX:DCTH', 'DCTH'),
    row('INDEX:S5FI', 'S5FI'),
    row('STOCK:DCTH', 'DCTH'),
  ];

  // DCTH is Delcath Systems as well as the Dow Composite 200-day breadth code.
  assert.deepEqual(
    resolveWatchlistImportSymbols(
      ['DCTH', 'AAPL', 'S5FI', 'INDEX:S5FI', 'INDEX:DCTH', 'DCTH'],
      catalog,
    ),
    ['STOCK:DCTH', 'STOCK:AAPL', 'INDEX:S5FI', 'INDEX:DCTH'],
  );
  assert.deepEqual(resolveWatchlistImportSymbols(['DCTH'], catalog.slice(0, 3)), []);
});
