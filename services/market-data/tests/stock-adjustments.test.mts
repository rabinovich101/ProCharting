import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { createDb, upsertCandles } from '../src/db.ts';
import {
  ensureStockAdjustment,
  verifyFetchedStockAdjustment,
  type StockAdjustmentDependencies,
} from '../src/stock-adjustments.ts';
import { StockAdjustmentPendingError } from '../src/stock-adjustment-types.ts';
import { parseStockSplits, stockSplitSignature } from '../src/stock-splits.ts';
import { createServer } from '../src/server.ts';
import type { SourcedCandle } from '../src/types.ts';

const splitTime = Date.parse('2026-08-11T13:30:00Z');
const now = Date.parse('2026-09-08T12:00:00Z');
const split = { time: splitTime, numerator: 2, denominator: 1 };
const payload = (splits: unknown) => ({
  chart: {
    error: null,
    result: [{ meta: { symbol: 'MNST' }, indicators: { quote: [{}] }, events: { splits } }],
  },
});

test('split metadata uses effective dates, canonical ordering, and excludes future actions', () => {
  const parsed = parseStockSplits(
    payload({
      announcement: { date: splitTime / 1000, numerator: 2, denominator: 1 },
      future: { date: now / 1000 + 100, numerator: 1, denominator: 10 },
    }),
    now,
  );
  assert.deepEqual(parsed, [split]);
  assert.equal(stockSplitSignature(parsed), stockSplitSignature([split]));
  assert.notEqual(stockSplitSignature(parsed), stockSplitSignature([{ ...split, numerator: 3 }]));
});

test('empty actions are valid, malformed or ambiguous metadata is not an empty baseline', () => {
  assert.deepEqual(parseStockSplits(payload({}), now), []);
  for (const invalid of [
    null,
    {},
    { chart: { result: [] } },
    payload(null),
    payload({ bad: {} }),
    payload({ bad: { date: splitTime / 1000, numerator: 0, denominator: 1 } }),
    payload({
      a: { date: splitTime / 1000, numerator: 2, denominator: 1 },
      b: { date: splitTime / 1000, numerator: 3, denominator: 1 },
    }),
  ]) {
    assert.throws(() => parseStockSplits(invalid, now));
  }
});

const testDatabaseUrl = process.env.STOCK_ADJUSTMENT_TEST_DATABASE_URL;
test(
  'stock adjustment transactions and HTTP epoch contract',
  { skip: !testDatabaseUrl },
  async (t) => {
    const db = createDb(testDatabaseUrl!, 4);
    const existing = await db.query("select to_regclass('public.market_candles') as existing");
    assert.equal(existing.rows[0].existing, null, 'Use an empty, dedicated test database.');
    await db.query(`create table public.market_candles (
    venue text, symbol text, interval text, time bigint, open float8, high float8, low float8,
    close float8, volume float8, source_provider text, ingested_at timestamptz default now(),
    primary key (venue, symbol, interval, time))`);
    const migration = await readFile(
      new URL(
        '../../../infra/supabase/migrations/029_stock_adjustment_epochs.sql',
        import.meta.url,
      ),
      'utf8',
    );
    await db.query(migration);
    const canonical: SourcedCandle[] = [
      {
        time: Date.parse('2010-10-06T13:30:00Z'),
        open: 2,
        high: 2.2,
        low: 1.9,
        close: 2.1,
        volume: 200,
        sourceProvider: 'yahoo',
      },
      {
        time: Date.parse('2010-10-07T13:30:00Z'),
        open: 2.1,
        high: 2.3,
        low: 2,
        close: 2.2,
        volume: 300,
        sourceProvider: 'yahoo',
      },
      {
        time: Date.parse('2021-10-07T13:30:00Z'),
        open: 23,
        high: 24,
        low: 22,
        close: 23.5,
        volume: 500,
        sourceProvider: 'alpaca_sip',
      },
      {
        time: Date.parse('2026-09-04T13:30:00Z'),
        open: 43.78,
        high: 44.17,
        low: 43.65,
        close: 43.82,
        volume: 1000,
        sourceProvider: 'alpaca_sip',
      },
    ];
    let splitFetches = 0;
    let candleFetches = 0;
    const dependencies: StockAdjustmentDependencies = {
      now: () => now,
      fetchSplits: async () => {
        splitFetches += 1;
        return [split];
      },
      fetchCandles: async (_symbol, _interval, start, end) => {
        candleFetches += 1;
        return {
          candles: canonical.filter((row) => row.time >= start && row.time <= end),
          provider: 'alpaca',
          providers: ['yahoo', 'alpaca'],
          coverageStart: start,
          coverageEnd: end,
          degraded: false,
        };
      },
    };
    const seed = async () => {
      await db.query(
        'truncate public.market_candles, public.stock_adjustment_state, public.stock_adjustment_audit',
      );
      splitFetches = 0;
      candleFetches = 0;
      for (const [index, row] of canonical.entries()) {
        const stale = index === 0 || index === 2;
        await db.query(
          `insert into public.market_candles values
        ('stocks', 'MNST', '1d', $1, $2, $3, $4, $5, $6, $7, '2026-08-01')`,
          [
            row.time,
            row.open * (stale ? 2 : 1),
            row.high * (stale ? 2 : 1),
            row.low * (stale ? 2 : 1),
            row.close * (stale ? 2 : 1),
            row.volume / (stale ? 2 : 1),
            index === 0 ? 'legacy' : row.sourceProvider,
          ],
        );
      }
    };
    const stored = async () =>
      (
        await db.query(`select time, open, high, low, close, volume,
    source_provider as "sourceProvider" from public.market_candles order by time`)
      ).rows;
    try {
      await t.test(
        'initial mixed basis repairs complete provider tuples, caches checks, and rejects old pages',
        async () => {
          await seed();
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            1,
          );
          assert.deepEqual(await stored(), canonical);
          const fetched = candleFetches;
          assert.ok(fetched > 0);
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            1,
          );
          assert.equal(splitFetches, 2);
          assert.equal(candleFetches, fetched);
          await assert.rejects(
            upsertCandles(db, 'stocks', 'MNST', '1d', [{ ...canonical[0], close: 2 }], 0),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(await stored(), canonical);
          assert.equal(
            (await db.query('select replacements from public.stock_adjustment_audit')).rows[0]
              .replacements.length,
            2,
          );
        },
      );
      await t.test(
        'a dormant symbol detects a split beyond the eight-day tail correction',
        async () => {
          await seed();
          await db.query(
            `insert into public.stock_adjustment_state (symbol, signature, epoch, checked_at)
        values ('MNST', $1, 4, '2026-07-01')`,
            [stockSplitSignature([])],
          );
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            5,
          );
          assert.deepEqual(await stored(), canonical);
        },
      );
      await t.test(
        'an observed split bypasses a still-fresh check before any new row is accepted',
        async () => {
          await seed();
          await db.query(
            `insert into public.stock_adjustment_state (symbol, signature, epoch, checked_at)
        values ('MNST', $1, 0, to_timestamp($2 / 1000.0))`,
            [stockSplitSignature([]), now],
          );
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            0,
          );
          assert.equal(splitFetches, 0);
          await assert.rejects(
            verifyFetchedStockAdjustment(
              db,
              'stocks',
              'MNST',
              0,
              { splitEvents: [split] },
              undefined,
              dependencies,
            ),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(await stored(), canonical);
          const fetched = candleFetches;
          await verifyFetchedStockAdjustment(
            db,
            'stocks',
            'MNST',
            1,
            { splitEvents: [split], splitEventCoverage: { start: now - 60_000, end: now + 1000 } },
            undefined,
            dependencies,
          );
          assert.equal(splitFetches, 2);
          await verifyFetchedStockAdjustment(db, 'stocks', 'MNST', 1, {}, undefined, dependencies);
          assert.equal(splitFetches, 3, 'SIP-only pages check event metadata before writing');
          assert.equal(candleFetches, fetched, 'unchanged events never re-fetch old candles');
        },
      );
      for (const [name, end] of [
        ['historical Yahoo page', now - 86_400_000],
        ['slow response at the exclusive event boundary', now],
      ] as const) {
        await t.test(`${name} cannot use an empty event subset to skip a new split`, async () => {
          await seed();
          await db.query(
            `insert into public.stock_adjustment_state (symbol, signature, epoch, checked_at)
            values ('MNST', $1, 3, to_timestamp($2 / 1000.0))`,
            [stockSplitSignature([]), now - 60_000],
          );
          const observation = {
            splitEvents: [],
            splitEventCoverage: { start: now - 2 * 86_400_000, end },
          };
          await assert.rejects(
            verifyFetchedStockAdjustment(
              db,
              'stocks',
              'MNST',
              3,
              observation,
              undefined,
              dependencies,
            ),
            (error: unknown) =>
              error instanceof StockAdjustmentPendingError && error.adjustmentEpoch === 4,
          );
          assert.deepEqual(await stored(), canonical);
          assert.equal(splitFetches, 2);
          const fetched = candleFetches;
          await verifyFetchedStockAdjustment(
            db,
            'stocks',
            'MNST',
            4,
            observation,
            undefined,
            dependencies,
          );
          assert.equal(splitFetches, 3, 'historical coverage requires a fresh compact check');
          assert.equal(
            candleFetches,
            fetched,
            'known splits do not cause repeated historical repair',
          );
        });
      }
      await t.test(
        'a missing canonical row leaves all history untouched and pending for retry',
        async () => {
          await seed();
          const before = await stored();
          await assert.rejects(
            ensureStockAdjustment(db, 'stocks', 'MNST', undefined, {
              ...dependencies,
              fetchCandles: async (...args) => {
                const result = await dependencies.fetchCandles(...args);
                return {
                  ...result,
                  candles: result.candles.filter((row) => row.time !== canonical[2].time),
                };
              },
            }),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(await stored(), before);
          assert.deepEqual(
            (await db.query('select epoch, pending from public.stock_adjustment_state')).rows,
            [{ epoch: 0, pending: true }],
          );
          await assert.rejects(
            upsertCandles(db, 'stocks', 'MNST', '1d', [canonical[0]], 0),
            StockAdjustmentPendingError,
          );
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            1,
          );
        },
      );
      await t.test(
        'a second action arriving during staging prevents a mixed-basis commit',
        async () => {
          await seed();
          const before = await stored();
          let checks = 0;
          await assert.rejects(
            ensureStockAdjustment(db, 'stocks', 'MNST', undefined, {
              ...dependencies,
              fetchSplits: async () => (++checks === 1 ? [split] : [{ ...split, numerator: 3 }]),
            }),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(await stored(), before);
          assert.equal(
            (await db.query('select count(*)::int as count from stock_adjustment_audit')).rows[0]
              .count,
            0,
          );
        },
      );
      await t.test(
        'a pending event observed during a metadata check survives its stale publication',
        async () => {
          await seed();
          assert.equal(
            await ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            1,
          );
          await db.query('update public.stock_adjustment_state set checked_at = null');
          let release: () => void = () => {};
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let entered: () => void = () => {};
          const ready = new Promise<void>((resolve) => {
            entered = resolve;
          });
          const checking = ensureStockAdjustment(db, 'stocks', 'MNST', undefined, {
            ...dependencies,
            fetchSplits: async () => {
              entered();
              await gate;
              return [split];
            },
          });
          await ready;
          try {
            await assert.rejects(
              verifyFetchedStockAdjustment(
                db,
                'stocks',
                'MNST',
                1,
                { splitEvents: [{ ...split, time: now - 1000, numerator: 3 }] },
                undefined,
                dependencies,
              ),
              StockAdjustmentPendingError,
            );
          } finally {
            release();
          }
          await assert.rejects(checking, StockAdjustmentPendingError);
          assert.deepEqual(
            (
              await db.query(
                'select epoch, pending, lease_token from public.stock_adjustment_state',
              )
            ).rows,
            [{ epoch: 1, pending: true, lease_token: null }],
          );
          assert.deepEqual(await stored(), canonical);
        },
      );
      await t.test(
        'concurrent checks use one lease, and a repair continues after the chart disconnects',
        async () => {
          await seed();
          let release: () => void = () => {};
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          let started: () => void = () => {};
          const ready = new Promise<void>((resolve) => {
            started = resolve;
          });
          const controller = new AbortController();
          const repair = ensureStockAdjustment(db, 'stocks', 'MNST', controller.signal, {
            ...dependencies,
            fetchCandles: async (...args) => {
              started();
              await gate;
              return dependencies.fetchCandles(...args);
            },
          });
          await ready;
          await assert.rejects(
            ensureStockAdjustment(db, 'stocks', 'MNST', undefined, dependencies),
            StockAdjustmentPendingError,
          );
          controller.abort();
          release();
          assert.equal(await repair, 1);
          assert.deepEqual(await stored(), canonical);
        },
      );
      await t.test(
        'historical HTTP reads return the epoch; pending repairs return retryable 503',
        async () => {
          let externalSplitObserved = false;
          const server = createServer(db, {
            checkAdjustment: (pool, venue, symbol, signal) =>
              ensureStockAdjustment(pool, venue, symbol, signal, dependencies),
            verifyAdjustment: (pool, venue, symbol, epoch, observation, signal) =>
              verifyFetchedStockAdjustment(pool, venue, symbol, epoch, observation, signal, {
                ...dependencies,
                fetchSplits: async () => {
                  splitFetches += 1;
                  return externalSplitObserved ? [split, { ...split, time: now - 1 }] : [split];
                },
              }),
          });
          server.listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
            const address = server.address();
            assert.ok(address && typeof address === 'object');
            const url = `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=MNST&interval=1d&limit=4&endTime=${canonical[3].time}`;
            const response = await fetch(url);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-stock-adjustment-epoch'), '1');
            assert.equal((await response.json()).length, 4);
            const ingest = `http://127.0.0.1:${address.port}/ingest`;
            const body = {
              venue: 'stocks',
              symbol: 'MNST',
              interval: '1d',
              candles: [[now, 1, 2, 1, 2, 10]],
            };
            const missingEpoch = await fetch(ingest, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            });
            assert.equal(missingEpoch.status, 400);
            const staleEpoch = await fetch(ingest, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...body, adjustmentEpoch: 0 }),
            });
            assert.equal(staleEpoch.status, 409);
            assert.equal(staleEpoch.headers.get('x-stock-adjustment-epoch'), '1');
            assert.equal(
              (await stored()).length,
              4,
              'an obsolete producer cannot insert missing keys',
            );

            const checksBeforeIngest = splitFetches;
            const currentEpoch = await fetch(ingest, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...body, candles: [], adjustmentEpoch: 1 }),
            });
            assert.equal(currentEpoch.status, 200);
            assert.ok(
              splitFetches > checksBeforeIngest,
              'external data requires fresh event metadata',
            );
            await db.query(`update public.stock_adjustment_state set pending = true, lease_token = 'other',
          lease_expires_at = clock_timestamp() + interval '1 minute'`);
            const pending = await fetch(url);
            assert.equal(pending.status, 503);
            assert.equal(pending.headers.get('x-stock-adjustment-pending'), 'true');
            assert.equal(pending.headers.get('x-stock-adjustment-epoch'), '1');
            await db.query(`update public.stock_adjustment_state
        set pending = false, lease_token = null, lease_expires_at = null`);
            externalSplitObserved = true;
            const newSplit = await fetch(ingest, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...body, adjustmentEpoch: 1 }),
            });
            assert.equal(newSplit.status, 503);
            assert.equal(newSplit.headers.get('x-stock-adjustment-epoch'), '2');
            assert.equal(
              (await stored()).length,
              4,
              'a split during the metadata TTL rejects external rows',
            );
          } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
          }
        },
      );
    } finally {
      await db.query(
        'drop table public.stock_adjustment_audit, public.stock_adjustment_state, public.market_candles',
      );
      await db.end();
    }
  },
);
