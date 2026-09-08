import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CANDLE_SNAPSHOT_ADJUSTMENT,
  CANDLE_SNAPSHOT_CACHE_VERSION,
  CANDLE_SNAPSHOT_SCHEMA_GENERATION,
  CANDLE_SNAPSHOT_SESSION,
  candleSnapshotIdentityKey,
  createCandleSnapshotCache,
  createCandleSnapshotIdentity,
  parseCachedCandleSnapshot,
  selectSettledCandlePrefix,
} from '../features/chart/lib/candle-snapshot-cache.ts';
import { MAX_CANDLE_SERIES_LENGTH } from '../features/chart/lib/candle-series.ts';
import type { Candle } from '../features/chart/types/market.ts';

const candle = (time: number, close = time): Candle => ({
  time,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: time,
});

const identity = createCandleSnapshotIdentity({
  venue: 'stocks',
  symbol: ' stock:aapl ',
  interval: '1m',
});

test('settled prefix drops the forming tail so a cached paint never shows an in-progress bar', () => {
  const settled = [candle(1_000), candle(2_000), candle(3_000)];
  const forming = candle(4_000, 9_999);

  // The newest row of a live response is the forming bar. It is display state,
  // so it must not be persisted and repainted later as settled history.
  assert.deepEqual(selectSettledCandlePrefix([...settled, forming], 3_000), settled);

  // More than one unsettled row (a stock relay revising two open buckets) is
  // trimmed the same way.
  assert.deepEqual(
    selectSettledCandlePrefix([...settled, forming, candle(5_000)], 3_000),
    settled,
  );

  // A fully settled series is returned by reference: the common case allocates nothing.
  const closed = [candle(1_000), candle(2_000)];
  assert.equal(selectSettledCandlePrefix(closed, 2_000), closed);

  // Nothing is settled without an authority, and a horizon older than every row
  // yields an empty prefix rather than a partial paint.
  assert.deepEqual(selectSettledCandlePrefix(settled, null), []);
  assert.deepEqual(selectSettledCandlePrefix(settled, 500), []);
  assert.deepEqual(selectSettledCandlePrefix([], 3_000), []);
});

test('snapshot identity normalizes the public symbol and keys every data-contract generation', () => {
  assert.deepEqual(identity, {
    venue: 'stocks',
    normalizedSymbol: 'AAPL',
    interval: '1m',
    session: CANDLE_SNAPSHOT_SESSION,
    adjustment: CANDLE_SNAPSHOT_ADJUSTMENT,
    schemaGeneration: CANDLE_SNAPSHOT_SCHEMA_GENERATION,
    adjustmentEpoch: 0,
  });

  const baseKey = candleSnapshotIdentityKey(identity);
  const variants = [
    createCandleSnapshotIdentity({
      venue: 'stocks',
      symbol: 'AAPL',
      interval: '1m',
      adjustmentEpoch: 1,
    }),
    createCandleSnapshotIdentity({ venue: 'indices', symbol: 'AAPL', interval: '1m' }),
    createCandleSnapshotIdentity({ venue: 'stocks', symbol: 'MSFT', interval: '1m' }),
    createCandleSnapshotIdentity({ venue: 'stocks', symbol: 'AAPL', interval: '5m' }),
    createCandleSnapshotIdentity({
      venue: 'stocks',
      symbol: 'AAPL',
      interval: '1m',
      session: 'extended',
    }),
    createCandleSnapshotIdentity({
      venue: 'stocks',
      symbol: 'AAPL',
      interval: '1m',
      adjustment: 'unadjusted',
    }),
    createCandleSnapshotIdentity({
      venue: 'stocks',
      symbol: 'AAPL',
      interval: '1m',
      schemaGeneration: CANDLE_SNAPSHOT_SCHEMA_GENERATION + 1,
    }),
  ];
  assert.equal(new Set(variants.map(candleSnapshotIdentityKey)).has(baseKey), false);
});

test('current identities reject valid HON snapshots from the old split-only policy', async () => {
  const now = Date.UTC(2026, 8, 5);
  const time = Date.UTC(2021, 5, 2, 13, 30);
  const currentIdentity = createCandleSnapshotIdentity({
    venue: 'stocks',
    symbol: 'HON',
    interval: '1d',
  });
  const legacyIdentity = createCandleSnapshotIdentity({
    ...currentIdentity,
    symbol: 'HON',
    schemaGeneration: 1,
  });
  const legacyWrite = {
    candles: [candle(time, 461.48)],
    confirmedAt: now,
    confirmedThrough: time,
  };
  const legacyRecord = {
    ...legacyWrite,
    cacheVersion: CANDLE_SNAPSHOT_CACHE_VERSION,
    key: candleSnapshotIdentityKey(legacyIdentity),
    authority: 'display-only',
    confirmed: false,
    identity: legacyIdentity,
    savedAt: now,
  };

  assert.ok(parseCachedCandleSnapshot(legacyRecord, legacyIdentity, now));
  assert.equal(parseCachedCandleSnapshot(legacyRecord, currentIdentity, now), null);

  const cache = createCandleSnapshotCache({ indexedDB: null, now: () => now });
  assert.equal(await cache.put(legacyIdentity, legacyWrite), true);
  assert.equal(cache.peek(currentIdentity), null);
  assert.equal(await cache.get(currentIdentity), null);

  const corrected = [candle(time, 227.88)];
  assert.equal(await cache.put(currentIdentity, { ...legacyWrite, candles: corrected }), true);
  assert.deepEqual(cache.peek(currentIdentity)?.candles, corrected);
  assert.deepEqual((await cache.get(currentIdentity))?.candles, corrected);
});

test('memory L1 returns defensive display-only snapshots with historical confirmation metadata', async () => {
  let now = 100_000;
  const cache = createCandleSnapshotCache({ indexedDB: null, now: () => now });
  assert.equal(
    await cache.put(identity, {
      candles: [candle(1_000), candle(2_000)],
      confirmedAt: 90_000,
      confirmedThrough: 2_000,
    }),
    true,
  );

  const first = await cache.get(identity);
  assert.ok(first);
  assert.equal(first.authority, 'display-only');
  assert.equal(first.confirmed, false);
  assert.equal(first.confirmedAt, 90_000);
  assert.equal(first.confirmedThrough, 2_000);
  first.candles[0]!.close = 999;
  first.identity.normalizedSymbol = 'MUTATED';

  const second = await cache.get(identity);
  assert.equal(second?.candles[0]?.close, 1_000);
  assert.equal(second?.identity.normalizedSymbol, 'AAPL');

  now += 1;
  assert.equal((await cache.get(identity))?.savedAt, 100_000);
});

test('bounded L1 evicts the oldest identity and expires stale entries without throwing', async () => {
  let now = 10_000;
  const cache = createCandleSnapshotCache({
    indexedDB: null,
    maxEntries: 1,
    maxAgeMs: 100,
    now: () => now,
  });
  const other = createCandleSnapshotIdentity({ venue: 'stocks', symbol: 'MSFT', interval: '1m' });
  const write = {
    candles: [candle(1_000), candle(2_000)],
    confirmedAt: 9_000,
    confirmedThrough: 2_000,
  };
  await cache.put(identity, write);
  now += 1;
  await cache.put(other, { ...write, confirmedAt: 10_000 });

  assert.equal(await cache.get(identity), null);
  assert.equal((await cache.get(other))?.identity.normalizedSymbol, 'MSFT');
  now += 101;
  assert.equal(await cache.get(other), null);
});

test('put validates canonical ordering and trims oversized snapshots to the latest hard cap', async () => {
  const now = 1_000_000;
  const cache = createCandleSnapshotCache({ indexedDB: null, now: () => now });
  assert.equal(
    await cache.put(identity, {
      candles: [candle(2_000), candle(1_000)],
      confirmedAt: now,
      confirmedThrough: 2_000,
    }),
    false,
  );

  const oversized = Array.from({ length: MAX_CANDLE_SERIES_LENGTH + 2 }, (_, index) =>
    candle(index + 1_000),
  );
  assert.equal(
    await cache.put(identity, {
      candles: oversized,
      confirmedAt: now,
      confirmedThrough: oversized.at(-1)!.time,
    }),
    true,
  );
  const cached = await cache.get(identity);
  assert.equal(cached?.candles.length, MAX_CANDLE_SERIES_LENGTH);
  assert.equal(cached?.candles[0]?.time, 1_002);
  assert.equal(cached?.candles.at(-1)?.time, MAX_CANDLE_SERIES_LENGTH + 1_001);
});

test('strict parser rejects authority escalation, identity mismatch, and malformed candle rows', () => {
  const record = {
    cacheVersion: CANDLE_SNAPSHOT_CACHE_VERSION,
    key: candleSnapshotIdentityKey(identity),
    authority: 'display-only',
    confirmed: false,
    identity,
    candles: [candle(1_000), candle(2_000)],
    savedAt: 100_000,
    confirmedAt: 90_000,
    confirmedThrough: 2_000,
  };
  assert.equal(parseCachedCandleSnapshot(record, identity, 100_000)?.confirmed, false);
  assert.equal(parseCachedCandleSnapshot({ ...record, confirmed: true }, identity, 100_000), null);
  assert.equal(
    parseCachedCandleSnapshot(
      { ...record, identity: { ...identity, interval: '5m' } },
      identity,
      100_000,
    ),
    null,
  );
  assert.equal(
    parseCachedCandleSnapshot(
      { ...record, candles: [candle(2_000), candle(1_000)] },
      identity,
      100_000,
    ),
    null,
  );
  assert.equal(
    parseCachedCandleSnapshot(
      { ...record, candles: [{ ...candle(1_000), high: 0 }] },
      identity,
      100_000,
    ),
    null,
  );
  assert.equal(
    parseCachedCandleSnapshot(
      {
        ...record,
        savedAt: 100_000 + 5 * 60 * 1_000 + 1,
        confirmedAt: 100_000,
      },
      identity,
      100_000,
    ),
    null,
  );
  assert.equal(parseCachedCandleSnapshot(record, identity, Number.NaN), null);
});

test('synchronous IndexedDB failures degrade to the bounded memory cache', async () => {
  const throwingFactory = {
    open() {
      throw new Error('private browsing blocked IndexedDB');
    },
  } as unknown as IDBFactory;
  const cache = createCandleSnapshotCache({ indexedDB: throwingFactory, now: () => 100_000 });

  await assert.doesNotReject(() =>
    cache.put(identity, {
      candles: [candle(1_000), candle(2_000)],
      confirmedAt: 90_000,
      confirmedThrough: 2_000,
    }),
  );
  assert.equal((await cache.get(identity))?.authority, 'display-only');
  await assert.doesNotReject(() => cache.delete(identity));
  assert.equal(await cache.get(identity), null);
});

test('peek answers the memory tier synchronously so a pane switch never commits empty', async () => {
  let now = 100_000;
  const cache = createCandleSnapshotCache({ indexedDB: null, maxAgeMs: 1_000, now: () => now });

  // Nothing cached yet: a switch to a symbol this session has not read still
  // commits empty and falls through to the loading skeleton.
  assert.equal(cache.peek(identity), null);

  await cache.put(identity, {
    candles: [candle(1_000), candle(2_000)],
    confirmedAt: 90_000,
    confirmedThrough: 2_000,
  });

  // `put` populates L1, so the very next switch back paints in the same frame --
  // no await, which is the whole point: `get` resolves a microtask too late,
  // after React has already painted the emptied pane.
  const peeked = cache.peek(identity);
  assert.ok(peeked);
  assert.equal(peeked.authority, 'display-only');
  assert.equal(peeked.confirmed, false);
  assert.deepEqual(
    peeked.candles.map((row) => row.time),
    [1_000, 2_000],
  );

  // Defensive copy, exactly like `get`: a pane holding these rows cannot edit the cache.
  peeked.candles[0]!.close = 999;
  assert.equal(cache.peek(identity)?.candles[0]?.close, 1_000);

  // An identity never written is a miss rather than a wrong-series paint.
  assert.equal(
    cache.peek(createCandleSnapshotIdentity({ venue: 'stocks', symbol: 'MSFT', interval: '1m' })),
    null,
  );
  assert.equal(
    cache.peek(createCandleSnapshotIdentity({ venue: 'stocks', symbol: 'AAPL', interval: '1d' })),
    null,
  );

  // Expiry is enforced here too, and the dead entry is evicted on the way out.
  now += 1_001;
  assert.equal(cache.peek(identity), null);
  now += 1;
  assert.equal(await cache.get(identity), null);
});
