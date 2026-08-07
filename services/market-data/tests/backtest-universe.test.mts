import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadBacktestUniverse, parseBacktestUniverse } from '../src/universe.ts';

test('bundled backtest universe is complete, versioned, searchable, and paginated', () => {
  const universe = loadBacktestUniverse();

  assert.equal(universe.symbols.length, 12_690);
  assert.match(universe.hash, /^[0-9a-f]{64}$/);
  assert.equal(universe.version, `us-${universe.hash.slice(0, 16)}`);

  const page = universe.search('brk-', 0, 2);
  assert.equal(page.version, universe.version);
  assert.equal(page.total, 12_690);
  assert.ok(page.filteredTotal >= 2);
  assert.equal(page.symbols.length, 2);
  assert.ok(page.symbols.every((entry) => entry.symbol.includes('BRK-')));
  assert.deepEqual(page.symbols[0], {
    symbol: page.symbols[0]!.symbol,
    name: page.symbols[0]!.symbol,
    exchange: 'US',
  });
  assert.equal(page.nextOffset, null);
});

test('universe parsing fails closed on count drift or malformed symbols', () => {
  assert.throws(
    () => parseBacktestUniverse('# US-listed symbols (Yahoo-normalized), 2 total\nAAPL\n'),
    /declared 2 symbols but contains 1/,
  );
  assert.throws(
    () => parseBacktestUniverse('# US-listed symbols (Yahoo-normalized), 1 total\nBAD/SYMBOL\n'),
    /invalid symbol/,
  );
});
