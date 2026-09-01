import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createSeriesRepairRegistry,
  type SeriesRepair,
} from '../features/chart/lib/series-repair-registry.ts';

const createRepair = (seriesKey: string, generation: number): SeriesRepair => ({
  seriesKey,
  generation,
  controller: new AbortController(),
});

test('generations are minted monotonically by the registry that tracks them', () => {
  const registry = createSeriesRepairRegistry();
  assert.equal(registry.nextGeneration(), 1);
  assert.equal(registry.nextGeneration(), 2);
  assert.equal(registry.nextGeneration(), 3);
});

test('a superseded repair stops being current so it cannot commit over newer state', () => {
  const registry = createSeriesRepairRegistry();
  const first = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(first);
  assert.equal(registry.isCurrent(first), true);

  // A restart for the same series replaces it. This is the guard that stops a
  // slow in-flight repair from rolling a pane backwards after it was superseded.
  const second = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(second);
  assert.equal(registry.isCurrent(first), false);
  assert.equal(registry.isCurrent(second), true);
  assert.equal(registry.size, 1);

  // A different series is unaffected.
  const other = createRepair('ETHUSDT|1d', registry.nextGeneration());
  registry.register(other);
  assert.equal(registry.isCurrent(second), true);
  assert.equal(registry.isCurrent(other), true);
  assert.equal(registry.size, 2);
});

test('aborting ends currency but leaves registration intact', () => {
  const registry = createSeriesRepairRegistry();
  const repair = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(repair);

  repair.controller.abort();
  // Mid-async work must stop, but the failure path still needs to recognize its
  // own repair in order to retire it.
  assert.equal(registry.isCurrent(repair), false);
  assert.equal(registry.isRegistered(repair), true);
  assert.equal(registry.retire(repair), true);
  assert.equal(registry.size, 0);
});

test('retiring is idempotent and never removes a successor', () => {
  const registry = createSeriesRepairRegistry();
  const first = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(first);
  assert.equal(registry.retire(first), true);
  assert.equal(registry.retire(first), false, 'a second retire is a no-op');

  const second = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(second);
  // The superseded repair must not evict the one that replaced it.
  assert.equal(registry.retire(first), false);
  assert.equal(registry.get('BTCUSDT|1d'), second);
});

test('a disposed owner invalidates every repair without touching the map', () => {
  let disposed = false;
  const registry = createSeriesRepairRegistry({ isDisposed: () => disposed });
  const repair = createRepair('AAPL|1d', registry.nextGeneration());
  registry.register(repair);
  assert.equal(registry.isCurrent(repair), true);

  disposed = true;
  assert.equal(registry.isCurrent(repair), false);
  assert.equal(registry.isRegistered(repair), false);
  assert.equal(registry.retire(repair), false, 'a torn-down owner commits nothing');
});

test('abortAll cancels every in-flight repair and empties the registry', () => {
  const registry = createSeriesRepairRegistry();
  const repairs = ['BTCUSDT|1d', 'ETHUSDT|1h', 'SOLUSDT|5m'].map((key) => {
    const repair = createRepair(key, registry.nextGeneration());
    registry.register(repair);
    return repair;
  });

  registry.abortAll();
  assert.equal(registry.size, 0);
  for (const repair of repairs) {
    assert.equal(repair.controller.signal.aborted, true);
    assert.equal(registry.isCurrent(repair), false);
  }
});

test('lookup helpers reflect registration', () => {
  const registry = createSeriesRepairRegistry();
  assert.equal(registry.has('BTCUSDT|1d'), false);
  assert.equal(registry.get('BTCUSDT|1d'), undefined);

  const repair = createRepair('BTCUSDT|1d', registry.nextGeneration());
  registry.register(repair);
  assert.equal(registry.has('BTCUSDT|1d'), true);
  assert.equal(registry.get('BTCUSDT|1d'), repair);
  assert.deepEqual([...registry.values()], [repair]);
});
