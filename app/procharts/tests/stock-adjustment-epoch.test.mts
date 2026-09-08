import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createStockAdjustmentEpochTracker,
  parseStockAdjustmentEpoch,
} from '../features/chart/lib/stock-adjustment-epoch.ts';
import {
  createCandleSnapshotCache,
  createCandleSnapshotIdentity,
} from '../features/chart/lib/candle-snapshot-cache.ts';
import { createCandleSeriesAuthorityTracker } from '../features/chart/lib/candle-series.ts';

test('epoch changes hide the entire retained snapshot and disqualify older asynchronous work', async () => {
  const epochs = createStockAdjustmentEpochTracker();
  const authority = createCandleSeriesAuthorityTracker();
  const cache = createCandleSnapshotCache({ indexedDB: null, now: () => 10_000_000 });
  const identity = (interval = '1d') =>
    createCandleSnapshotIdentity({
      venue: 'stocks',
      symbol: 'MNST',
      interval,
      adjustmentEpoch: epochs.get('MNST'),
    });
  const obsolete = Array.from({ length: 1_500 }, (_, index) => ({
    time: (index + 1) * 1_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1,
  }));
  for (const interval of ['1d', '1h']) {
    await cache.put(identity(interval), {
      candles: obsolete,
      confirmedAt: 10_000_000,
      confirmedThrough: 1_500_000,
    });
  }
  const oldRequest = authority.capture('MNST');
  const oldIdentity = identity();
  epochs.subscribe(({ symbol }) => authority.advance(symbol));
  assert.equal(epochs.observe('STOCK:MNST', '1').changed, true);
  assert.equal(authority.isCurrent('MNST', oldRequest), false);
  assert.equal(cache.peek(identity()), null);
  assert.equal(await cache.get(identity('1h')), null);

  // Even a delayed IndexedDB write cannot make its 500-bar obsolete prefix
  // visible through the new identity after the server refreshed 1,000 bars.
  await cache.put(oldIdentity, {
    candles: obsolete,
    confirmedAt: 10_000_000,
    confirmedThrough: 1_500_000,
  });
  const corrected = obsolete
    .slice(-1_000)
    .map((bar) => ({ ...bar, open: 50, high: 51, low: 49, close: 50 }));
  await cache.put(identity(), {
    candles: corrected,
    confirmedAt: 10_000_000,
    confirmedThrough: 1_500_000,
  });
  assert.deepEqual((await cache.get(identity()))?.candles, corrected);
  assert.deepEqual(epochs.observe('MNST', 0), { epoch: 1, changed: false, stale: true });
});

test('pending adjustment invalidates once, recovery invalidates again and epochs survive a page reload', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const epochs = createStockAdjustmentEpochTracker(() => storage);
  const changes: boolean[] = [];
  epochs.subscribe(({ pending }) => changes.push(pending));
  assert.equal(epochs.observe('MNST', undefined).changed, false);
  epochs.markPending('MNST');
  epochs.markPending('STOCK:MNST');
  assert.deepEqual(changes, [true]);
  assert.equal(epochs.isPending('MNST'), true);
  epochs.observe('MNST', 7);
  assert.deepEqual(changes, [true, false]);
  assert.equal(epochs.isPending('MNST'), false);
  assert.equal(epochs.get('AAPL'), 0);
  const reloaded = createStockAdjustmentEpochTracker(() => storage);
  assert.equal(reloaded.get('MNST'), 7);
  assert.equal(reloaded.observe('MNST', 6).stale, true);
  assert.equal(reloaded.observe('MNST', 7).changed, false);
});

test('epoch headers accept only nonnegative safe integers and fail back to baseline', () => {
  for (const input of [
    undefined,
    null,
    '',
    '-1',
    '1.5',
    'Infinity',
    NaN,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.equal(parseStockAdjustmentEpoch(input), 0);
  }
  assert.equal(parseStockAdjustmentEpoch('12'), 12);
});

test('a newer pending epoch advances identity without publishing recovery and rejects older errors', () => {
  const epochs = createStockAdjustmentEpochTracker();
  epochs.observe('MNST', 1);
  const changes: Array<{ epoch: number; pending: boolean }> = [];
  epochs.subscribe(({ epoch, pending }) => changes.push({ epoch, pending }));
  epochs.markPending('MNST', 2);
  assert.equal(epochs.get('MNST'), 2);
  assert.equal(epochs.isPending('MNST'), true);
  assert.deepEqual(changes, [{ epoch: 2, pending: true }]);
  epochs.markPending('MNST', 1);
  assert.equal(epochs.get('MNST'), 2);
  assert.equal(epochs.isPending('MNST'), true);
  assert.equal(epochs.observe('MNST', 1).stale, true);
  assert.equal(epochs.isPending('MNST'), true);
});
